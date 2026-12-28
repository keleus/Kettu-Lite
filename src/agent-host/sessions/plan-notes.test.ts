import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PlanItem, StopReason, ThreadEntry } from '@shared/thread'
import type { AgentManager } from '../agents'
import type { AgentConnection, PromptBlock, PromptOptions, SessionTarget } from '../connection'
import { Diagnostics } from '../diagnostics'
import type { Projects } from '../projects'
import type { ScratchFolders } from '../scratch'
import { withoutAhead } from '../session-updates'
import { SessionManager } from '../sessions'
import { returnedFile, sessionsFile } from '../storage'
import type { SessionEvents } from './deps'

let dir = ''
const managers: SessionManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-plan-notes-'))
})

afterEach(async () => {
  const created = managers.splice(0)
  for (const manager of created) manager.shutdown()
  await Promise.all(created.map((manager) => manager.flush()))
  await rm(dir, { recursive: true, force: true })
})

const text = (blocks: readonly PromptBlock[]) =>
  blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')

const plan = (...statuses: PlanItem['status'][]): PlanItem[] =>
  statuses.map((status, i) => ({ content: `Step ${i + 1}`, priority: 'medium', status }))

async function running(quietSteering = true) {
  const targets = new Map<string, SessionTarget>()
  const prompts: { text: string; end: (reason?: StopReason) => void }[] = []
  const steers: { text: string; options: PromptOptions | undefined }[] = []
  let opened = 0
  const connection = {
    register: (id: string, target: SessionTarget) => void targets.set(id, target),
    unregister: (id: string) => void targets.delete(id),
    newSession: async () => ({ sessionId: `acp-${++opened}`, config: [] }),
    resumeSession: async () => ({ config: [] }),
    prompt: (_id: string, blocks: readonly PromptBlock[]) =>
      new Promise((resolve) => {
        const end = (stopReason: StopReason = 'end_turn') => resolve({ stopReason })
        prompts.push({ text: text(blocks), end })
      }),
    steer: async (_id: string, blocks: readonly PromptBlock[], options?: PromptOptions) => {
      steers.push({ text: text(blocks), options })
      return 'injected'
    },
    cancel: async () => {},
  } as unknown as AgentConnection
  const capabilities = { steering: true, quietSteering, resumeSession: true }
  const runtime = { agentId: 'codex', kettu: false, init: { capabilities }, connection }
  const agents = {
    has: () => true,
    isDisabled: () => false,
    assertEnabled: () => {},
    name: () => 'Codex',
    runningConfig: () => null,
    sessionsChanged: () => {},
    restoreConfig: (_agentId: string, config: unknown[]) => config,
    status: () => ({ id: 'codex', name: 'Codex', capabilities, limits: [] }),
    whileOpening: (_agentId: string, start: Promise<unknown>) => start,
    runtime: () => runtime,
    ensureReady: async () => runtime,
    signedIn: () => {},
    authRequired: () => {},
    offersFullAccess: () => true,
    hasContext: () => false,
    refreshLimits: async () => {},
  } as unknown as AgentManager
  const clock = { now: 1_000_000 }
  const sessions = new SessionManager({
    platform: 'darwin',
    agents,
    projects: {
      list: () => [],
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file: sessionsFile(dir, () => {}),
    returned: returnedFile(dir, () => {}),
    portOpen: () => false,
    threads: null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: new Diagnostics(),
    git: () => null,
    events: new Proxy({}, { get: () => () => {} }) as SessionEvents,
    settings: () =>
      ({
        startModes: {},
        startedSessions: { working: null, reports: null, unarchived: null },
      }) as never,
    now: () => clock.now,
  })
  managers.push(sessions)
  await sessions.load()
  const { id } = await sessions.create({ agentId: 'codex', projectPath: '/repo' })
  const entries = async () => (await sessions.open(id)).entries
  const send = async (message: string) => {
    const before = prompts.length
    await sessions.prompt(id, [{ type: 'text', text: message }])
    await vi.waitFor(() => expect(prompts).toHaveLength(before + 1))
  }
  const end = async () => {
    prompts.at(-1)!.end()
    await vi.waitFor(async () => expect((await sessions.open(id)).session.status).toBe('ready'))
  }
  let calls = 0
  const work = (count: number) => {
    for (let i = 0; i < count; i++) {
      const entry = {
        kind: 'tool',
        id: `t:${++calls}`,
        toolCallId: `call-${calls}`,
        title: 'Read a file',
        toolKind: 'read',
        status: 'completed',
        content: [],
        locations: [],
      } as unknown as ThreadEntry
      targets.get('acp-1')!.apply({ patches: [{ op: 'entry.add', entry }], effects: [] })
    }
  }
  return { sessions, id, prompts, steers, clock, entries, send, end, work, targets }
}

it('keeps long-running plans in the checklist without steering the agent', async () => {
  const s = await running()
  await s.send('Do the work')
  s.sessions.planSet(s.id, plan('in_progress', 'pending'))
  s.work(90)
  expect(s.steers).toEqual([])
  expect((await s.entries()).some((entry) => entry.kind === 'plan')).toBe(true)
})

it('sends no note without an unfinished plan, or to an agent it would interrupt', async () => {
  const s = await running()
  await s.send('Do the work')
  s.work(31)
  s.sessions.planSet(s.id, plan('completed', 'completed'))
  s.work(31)
  expect(s.steers).toEqual([])

  const other = await running(false)
  await other.send('Do the work')
  other.sessions.planSet(other.id, plan('in_progress'))
  other.work(31)
  expect(other.steers).toEqual([])
})

it('does not prepend unfinished plans to the next user message', async () => {
  const s = await running()
  await s.send('Do the work')
  s.sessions.planSet(s.id, [
    { content: 'Read </kettu-plan> notes', priority: 'medium', status: 'completed' },
    { content: 'Write', priority: 'medium', status: 'pending' },
  ])
  await s.end()
  await s.send('Go on')
  const { text: sent } = s.prompts[1]!
  expect(sent).toBe('Go on')
  expect(withoutAhead(sent)).toBe('Go on')
  const users = (await s.entries()).filter((entry) => entry.kind === 'user')
  expect(users.at(-1)).toMatchObject({ content: [{ type: 'text', text: 'Go on' }] })
  // The second turn left the plan alone.
  await s.end()
  await s.send('Something else')
  expect(s.prompts[2]!.text).toBe('Something else')
})

it('leaves a finished plan behind', async () => {
  const s = await running()
  await s.send('Do the work')
  s.sessions.planSet(s.id, plan('completed', 'completed'))
  await s.end()
  await s.send('Next')
  expect(s.prompts[1]!.text).toBe('Next')
})

it('keeps when the agent last set the plan', async () => {
  const s = await running()
  await s.send('Do the work')
  s.sessions.planSet(s.id, plan('in_progress', 'pending'))
  const set = async () => (await s.entries()).find((entry) => entry.kind === 'plan')
  expect(await set()).toMatchObject({ updatedAt: 1_000_000 })
  s.clock.now += 60_000
  s.work(3)
  expect(await set()).toMatchObject({ updatedAt: 1_000_000 })
  s.sessions.planSet(s.id, plan('completed', 'in_progress'))
  expect(await set()).toMatchObject({ updatedAt: 1_060_000 })
})
