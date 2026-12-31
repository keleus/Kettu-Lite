import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseSessionsFile, parseProjectsFile, projectsFile, type SessionRecord } from './storage'
import { Projects } from './projects'

let dir: string
let logs: string[]
const log = (level: string, message: string): void => {
  logs.push(`${level}: ${message}`)
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-storage-'))
  logs = []
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('the host files', () => {
  const session: SessionRecord = {
    id: 's1',
    agentId: 'claude-code',
    acpSessionId: 'acp-1',
    projectPath: '/repo',
    title: null,
    createdAt: 1,
    updatedAt: 2,
    lastViewedAt: null,
    parentId: null,
    origin: 'user',
    description: null,
    branch: 'main',
  }

  it('validates held MCP notice fingerprints independently', () => {
    const batch = 'a'.repeat(64)
    const parse = (heldMcpNotices: unknown) =>
      parseSessionsFile({ sessions: [{ ...session, heldMcpNotices }] })
    const mixed = { valid: batch, empty: '', invalid: 'x'.repeat(64), bad: 7 }
    expect(parse(mixed)).toEqual({
      version: 1,
      sessions: [{ ...session, heldMcpNotices: { valid: batch } }],
    })
    for (const invalid of [{}, null, [batch], { bad: 'short' }]) {
      expect(parse(invalid)).toEqual({ version: 1, sessions: [session] })
    }
  })

  it('keeps the last agent with its owning project across reloads', async () => {
    const project = { path: '/one', name: 'one', addedAt: 1, lastOpenedAt: 2, folders: ['/shared'] }
    const file = projectsFile(dir, log)
    file.save({ version: 1, projects: [project, { ...project, path: '/two' }] })
    await file.flush()
    const load = async () => {
      const projects = new Projects({
        file: projectsFile(dir, log),
        platform: 'linux',
        isDirectory: async () => false,
      })
      await projects.load()
      return projects
    }
    const first = await load()
    const history = [
      { ...session, projectPath: '/shared', projectOwner: '/two', createdAt: 2 },
      { ...session, projectPath: '/two', agentId: 'pi' as const, createdAt: 1 },
      { ...session, projectPath: '/one', id: 'child', parentId: 's1' },
    ]
    first.restoreLastAgents(history, (id) => id !== 'child')
    expect(first.findPrimary('/one')?.lastUsedAgent).toBeUndefined()
    expect(first.findPrimary('/two')?.lastUsedAgent).toBe('claude-code')
    first.noteAgentUsed('/one', 'pi')
    first.noteAgentUsed('/shared', 'codex~work', '/two')
    await first.flush()
    const second = await load()
    second.restoreLastAgents(history, () => true)
    const restored = second.list()
    expect(restored.find((p) => p.path === '/one')?.lastUsedAgent).toBe('pi')
    expect(restored.find((p) => p.path === '/two')?.lastUsedAgent).toBe('codex~work')
    expect(parseProjectsFile({ projects: [{ ...project, lastUsedAgent: 'bad id' }] })).toEqual({
      version: 1,
      projects: [project],
    })
  })
})
