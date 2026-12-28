// Running work should not grant browser access to local or paired desktops.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PortDevice } from '@shared/remote/device'
import type { RoutineClock } from '../routines/scheduler'
import { startTestHost, type TestHost, type TestPort } from '../testing/harness'

vi.setConfig({ testTimeout: 60_000 })

const WAIT = { timeout: 20_000 }
const WEEK = 7 * 24 * 3_600_000
const MAC: PortDevice = { id: 'dev-mac', name: 'MacBook Pro', browser: true }
const LINUX: PortDevice = { id: 'dev-linux', name: 'Linux Desktop', browser: true }
const PHONE: PortDevice = { id: 'dev-phone', name: 'iPhone' }

const WORKFLOW = `format: 1
name: Fix a bug
steps:
  - id: fix
    name: Fix
    prompt: Fix it.
    outcomes:
      - name: Fixed
        to: check
  - id: check
    name: Check
    prompt: Check it.
    outcomes:
      - name: Good
        end: done
`

const FIXED = { outcome: 'Fixed', note: 'Fixed it', artifactId: null }

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

/** The system's time, which `forward` sets on, waking what waits for it. */
function movableClock() {
  const waiting = new Map<number, () => void>()
  let skew = 0
  let next = 0
  const clock: RoutineClock = {
    now: () => Date.now() + skew,
    setTimeout: (callback) => {
      waiting.set(++next, callback)
      return next
    },
    clearTimeout: (handle) => void waiting.delete(handle as number),
  }
  const forward = (ms: number) => {
    skew += ms
    const due = [...waiting.values()]
    waiting.clear()
    for (const callback of due) callback()
  }
  return { clock, forward }
}

async function start(hasMainBrowser = false) {
  const { clock, forward } = movableClock()
  const host = await startTestHost({
    hasMainBrowser,
    routineClock: clock,
    fakeAs: ['claude-code'],
    // The modes a Bot's and a Routine's levels name.
    agentEnv: { FAKE_AGENT_EXTRA_MODES: 'default,acceptEdits,bypassPermissions' },
  })
  hosts.push(host)
  const setup = host.connect()
  await setup.request('projects.add', { path: host.project })
  return { host, setup, forward, mac: host.connect(MAC) }
}
type Started = Awaited<ReturnType<typeof start>>

async function checkWork(host: TestHost, sessionId: string, port: TestPort): Promise<void> {
  expect(host.host.artifactService.offersTool(sessionId, 'browser_navigate')).toBe(false)
  await expect(port.request('browser.tabs', { sessionId })).rejects.toMatchObject({
    code: 'unavailable',
  })
  expect(port.events.some((event) => event.type === 'browser.call')).toBe(false)
  expect(host.sent.some((item) => item.type === 'host:browser-call')).toBe(false)
}

async function ownSession({ host }: Started, port: TestPort): Promise<string> {
  const { id } = await port.request('sessions.create', {
    agentId: 'claude-code',
    projectPath: host.project,
    prompt: [{ type: 'text', text: 'Start here' }],
  })
  await port.untilStatus(id, 'ready')
  return id
}

async function stepAt({ setup }: Started, taskId: string, stepId = 'fix'): Promise<string> {
  return vi.waitFor(async () => {
    const { rounds } = await setup.request('tasks.get', { taskId })
    const sessionId = rounds.find((round) => round.stepId === stepId)?.sessionId
    if (!sessionId) throw new Error(`${stepId} has no session yet`)
    return sessionId
  }, WAIT)
}

async function startTask(h: Started, port: TestPort): Promise<string> {
  const { entry } = await h.setup.request('workflows.save', { text: WORKFLOW, approve: true })
  const task = await port.request('tasks.start', {
    projectPath: h.host.project,
    workflowId: entry.id,
    text: 'Fix the login bug',
    agentId: 'claude-code',
    options: {},
    worktree: false,
  })
  return task.id
}

/** The task a session's agent suggests and the user starts on its card in the app at `port`. */
async function startCard(h: Started, sessionId: string, port: TestPort): Promise<string> {
  const cards = h.host.host.workflowSuggestions
  const draft = await cards.draft(sessionId, WORKFLOW)
  if (!('draftId' in draft)) throw new Error('The workflow did not read')
  const card = await cards.suggest(sessionId, {
    workflowId: draft.draftId,
    task: 'Fix the login bug',
    title: 'Login bug',
    pace: 'balanced',
    paceReason: null,
  })
  await port.request('workflows.answerSuggestion', {
    id: card.id,
    answer: 'start',
    worktree: false,
  })
  return vi.waitFor(async () => {
    const [task] = await h.setup.request('tasks.list', undefined)
    if (!task) throw new Error('No task yet')
    return task.id
  }, WAIT)
}

const makeBot = ({ host, setup }: Started, handle = 'ops') =>
  setup.request('bots.create', {
    name: handle,
    handle,
    agentId: 'claude-code',
    grants: [{ kind: 'project', hostId: null, path: host.project, level: 'full' }],
  })

/** The session of work `botId` is asked for in `from`. */
async function workFrom(
  { host }: Started,
  botId: string,
  from: string,
  kind: 'main' | 'channel' = 'main',
): Promise<string> {
  const request = await host.host.bots.dispatch({
    botId,
    targetHostId: null,
    projectPath: host.project,
    title: 'Check the page',
    prompt: 'Read the title of the page',
    source: { kind, sessionId: from, hostId: null },
  })
  expect(request.error).toBeNull()
  return request.sessionId!
}

async function botWork(h: Started, port: TestPort): Promise<string> {
  const { id: botId } = await makeBot(h)
  const { sessionId } = await port.request('bots.sendMain', { botId, text: 'Check the page' })
  return workFrom(h, botId, sessionId)
}

const makeRoutine = ({ host, setup }: Started) =>
  setup.request('routines.create', {
    name: 'Morning check',
    prompt: 'What is due?',
    agentId: 'claude-code',
    projectPath: host.project,
    options: [],
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    scope: { level: 'read', web: false },
    timeLimitMinutes: 60,
    keptRunSessions: 10,
  })

const runSession = ({ setup }: Started, routineId: string): Promise<string> =>
  vi.waitFor(async () => {
    const { runs } = await setup.request('routines.runs', { routineId })
    if (!runs[0]?.sessionId) throw new Error('The run has no session yet')
    return runs[0].sessionId
  }, WAIT)

async function runNow(h: Started, port: TestPort): Promise<string> {
  const { id } = await makeRoutine(h)
  await port.request('routines.runNow', { routineId: id })
  return runSession(h, id)
}

/** Each kind of work, set off by the user in the app at a port. */
const WORK: [string, (h: Started, port: TestPort) => Promise<string>][] = [
  ["a workflow's step", async (h, port) => stepAt(h, await startTask(h, port))],
  [
    "a suggested workflow's step",
    async (h, port) => stepAt(h, await startCard(h, await ownSession(h, port), port)),
  ],
  ["a Bot's work", botWork],
  ["a Routine's run", runNow],
]

describe.each(WORK)('the browser of %s', (_name, begin) => {
  it.each([false, true])(
    'does not enable browsing with hasMainBrowser=%s',
    async (hasMainBrowser) => {
      const h = await start(hasMainBrowser)
      const sessionId = await begin(h, h.mac)
      await checkWork(h.host, sessionId, h.mac)
      await checkWork(h.host, sessionId, h.host.connect(PHONE))
    },
  )
})

it('keeps to the app that started the task in its later steps, until the user writes', async () => {
  const h = await start()
  const linux = h.host.connect(LINUX)
  const taskId = await startTask(h, h.mac)
  await h.host.host.tasks.report(await stepAt(h, taskId), FIXED)
  const step = await stepAt(h, taskId, 'check')
  // Nothing was bound to the step yet, so what the user writes from another app moves it there.
  const content = [{ type: 'text' as const, text: 'Look at the page again' }]
  // Refused while a turn runs.
  await vi.waitFor(() => linux.request('sessions.prompt', { sessionId: step, content }), WAIT)
  await vi.waitFor(
    () => expect(h.host.host.sessions.browserSender(step)?.device).toEqual(LINUX),
    WAIT,
  )
  await checkWork(h.host, step, linux)

  const other = await startTask(h, h.mac)
  await h.host.host.tasks.report(await stepAt(h, other), FIXED)
  await checkWork(h.host, await stepAt(h, other, 'check'), h.mac)
})

it("follows the session a hand-off came from, into the Bot's work", async () => {
  const h = await start()
  const sessionId = await ownSession(h, h.mac)
  const { id: botId } = await makeBot(h)
  const { requestId } = await h.host.host.bots.handoff({ botId, sessionId, text: 'Check the page' })
  const { requests } = await h.setup.request('bots.requests', { botId })
  await checkWork(h.host, requests.find(({ id }) => id === requestId)!.sessionId!, h.mac)
})

it('has no browser for a run on its schedule', async () => {
  const h = await start()
  const { id } = await makeRoutine(h)
  h.forward(WEEK + 60_000)
  await checkWork(h.host, await runSession(h, id), h.mac)
})

it('has no browser for work from a channel, whoever wrote in the chat before', async () => {
  const h = await start()
  const { id: botId } = await makeBot(h)
  const chat = await h.mac.request('bots.sendMain', { botId, text: 'Hello' })
  await checkWork(h.host, await workFrom(h, botId, chat.sessionId, 'channel'), h.mac)
})
