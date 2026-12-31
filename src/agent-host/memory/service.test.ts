import { lstat, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentId } from '@shared/agents'
import { MEMORY_BODY_CHARS, type MemoryScope } from '@shared/memory'
import { MemoryError, MemoryService, projectDirName } from './service'

let dir: string
let root: string
let project: string
let claudeDir: string
let now: number
let projects: { path: string; name: string }[]

const AGENT = 'claude-code' as AgentId
const BY = { agentId: AGENT, sessionId: 's1' }
const USER = { agentId: null, sessionId: null }
const GLOBAL: MemoryScope = { layer: 'global' }

function scopeOf(projectPath = project): MemoryScope {
  return { layer: 'project', project: projectPath }
}

function service(): MemoryService {
  return new MemoryService({
    root,
    log: () => {},
    projects: () => projects,
    claudeAgents: () => [{ agentId: AGENT, name: 'Claude Code', configDir: claudeDir }],
    now: () => now,
  })
}

function draft(title: string, body = `About ${title}.`) {
  return { title, description: `The ${title} line.`, body }
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    if (error instanceof MemoryError) return error.code
    throw error
  }
  return 'ok'
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-memory-'))
  root = path.join(dir, 'memory')
  project = path.join(dir, 'work', 'shop')
  claudeDir = path.join(dir, 'claude')
  projects = [{ path: project, name: 'Shop' }]
  now = Date.parse('2026-11-13T10:00:00.000Z')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('MemoryService store', () => {
  it('removes only the new copy if a move cannot write the global index', async () => {
    const memory = service()
    const { entry: existing } = await memory.save(GLOBAL, null, draft('Tabs'), USER)
    const { entry } = await memory.save(scopeOf(), null, draft('Tabs', 'Project copy.'), BY)
    const index = path.join(root, 'global', 'MEMORY.md')
    await rm(index)
    await mkdir(index)

    await expect(memory.moveToGlobal(project, entry.id)).rejects.toHaveProperty('syscall', 'rename')
    expect(await memory.list(scopeOf())).toEqual([entry])
    expect(await memory.list(GLOBAL)).toEqual([existing])

    await rm(index, { recursive: true })
    const moved = await memory.moveToGlobal(project, entry.id)
    expect(moved).toEqual({ ...entry, id: 'tabs-2' })
    expect(await memory.list(scopeOf())).toEqual([])
    expect((await memory.list(GLOBAL)).map((item) => item.id).sort()).toEqual(['tabs', 'tabs-2'])
    expect(await readFile(index, 'utf8')).toContain('(tabs-2.md)')
  })

  it.each([
    ['ok', 'Build2026ReleaseCandidate42\nAuthorization schemes include Basic and Bearer'],
    ['secret', `sk-ant-api03-${'aB3'.repeat(10)}`],
    ['secret', `---\n# sk-ant-api03-${'aB3'.repeat(10)}\n---\nClean.`],
    ['secret', `---\nextra: sk-ant-api03-${'aB3'.repeat(10)}\n---\nClean.`],
    ['invalid', 'x'.repeat(MEMORY_BODY_CHARS + 1)],
    ['invalid', `---\ntitle: ${'x'.repeat(81)}\n---\nClean.`],
    ['invalid', `---\ndescription: ${'x'.repeat(201)}\n---\nClean.`],
  ])('validates hand-edited undo content (%s, %#)', async (expected, edited) => {
    const memory = service()
    const { entry } = await memory.save(scopeOf(), null, draft('Notes'), BY)
    const file = path.join(root, 'projects', projectDirName(project), `${entry.id}.md`)
    for (const operation of ['update', 'delete']) {
      await writeFile(file, edited)
      const { undo } =
        operation === 'update'
          ? await memory.save(scopeOf(), entry.id, draft('Notes'), BY)
          : await memory.remove(scopeOf(), entry.id, BY)
      const after = await readFile(file, 'utf8').catch(() => null)
      const indexFile = path.join(path.dirname(file), 'MEMORY.md')
      const index = await readFile(indexFile, 'utf8')
      const undoFile = path.join(root, 'undo', `${undo}.json`)
      const record = await readFile(undoFile, 'utf8')
      let changes = 0
      const unsubscribe = memory.onChange(() => changes++)
      expect(await code(memory.undo(undo))).toBe(expected)
      expect(await readFile(file, 'utf8').catch(() => null)).toBe(
        expected === 'ok' ? edited : after,
      )
      if (expected !== 'ok') {
        expect(await readFile(indexFile, 'utf8')).toBe(index)
        expect(await readFile(undoFile, 'utf8')).toBe(record)
      }
      expect(changes).toBe(expected === 'ok' ? 1 : 0)
      unsubscribe()
    }
  })

  it.each([
    ['empty', ''],
    [
      'hand-edited',
      '\uFEFF---\r\n# Keep\r\ntitle: Old\r\ncreated: 2026-01-01\r\n---\r\nCafé  \r\n',
    ],
  ])('rolls back an update if the index cannot be written (%s)', async (_, raw) => {
    const memory = service()
    const file = path.join(root, 'global', 'note.md')
    const index = path.join(root, 'global', 'MEMORY.md')
    await mkdir(index, { recursive: true })
    await writeFile(file, raw)
    await utimes(file, new Date(now), new Date(now))
    const entry = await memory.get(GLOBAL, 'note')
    const changed = vi.fn()
    memory.onChange(changed)

    const update = memory.save(GLOBAL, 'note', draft('Release'), BY)
    await expect(update).rejects.toMatchObject({ syscall: 'rename', dest: index })
    expect.soft(await readFile(file, 'utf8')).toBe(raw)
    expect.soft(await memory.list(GLOBAL)).toEqual([entry])
    expect.soft(await memory.get(GLOBAL, 'note')).toEqual(entry)
    await expect(lstat(path.join(root, 'undo'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(changed).not.toHaveBeenCalled()
  })

  it('removes a new entry if its index cannot be written', async () => {
    const memory = service()
    const index = path.join(root, 'global', 'MEMORY.md')
    await mkdir(index, { recursive: true })
    await expect(memory.save(GLOBAL, null, draft('Note'), BY)).rejects.toMatchObject({
      dest: index,
    })
    expect(await memory.list(GLOBAL)).toEqual([])
  })
})
