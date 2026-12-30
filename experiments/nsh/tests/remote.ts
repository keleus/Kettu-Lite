// Only the demo agent in a new profile is reachable by paired fixture keys.
// Neither the test server nor its transports are linked into the application.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { HostParams, SessionSummary } from '@shared/agent-host'
import type { ToPort } from '@shared/port-rpc'
import type { SessionSnapshot, ThreadEntry, ToolEntry } from '@shared/thread'
import { startDeviceChannel } from '@shared/remote/device-channel'
import { keepaliveMessage } from '@shared/remote/keepalive'
import { generateKeyPair, type KeyPair } from '@shared/remote/noise'
import {
  parseWelcome,
  PROTOCOL_VERSION,
  type ResumeRequest,
  type Welcome,
} from '@shared/remote/protocol'
import { ActivityLog } from '../../../src/remote-host/activity'
import { DeviceStore } from '../../../src/remote-host/devices'
import { testNetwork, type Kind } from './pairing'
import { RemoteServer } from '../../../src/remote-host/server'
import { memoryPorts } from '../../../src/remote-host/testing/memory'

const tcp = process.argv.includes('--loopback')
const secondary: Kind = process.argv.includes('--desktops') ? 'desktop' : 'ios'
async function checkpoint(stage: string) {
  if (!process.argv.includes('--measure')) return
  assert(!workerActive)
  console.log('MEASURE_REMOTE ' + stage)
  await wait(950)
}
const dir = await mkdtemp(join(tmpdir(), 'nsh-transport-'))
const child = spawn(fileURLToPath(new URL('../worker/kettu-nsh-core', import.meta.url)), [], {
  stdio: ['pipe', 'pipe', 'ignore'],
  env: {
    HOME: dir,
    PATH: '/usr/bin:/bin',
    KETTU_NSH_NODE: process.execPath,
    KETTU_CODEX_BIN: '/missing',
    KETTU_NSH_PI_BIN: '/missing',
  },
})
const exit = once(child, 'exit')
const stream = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]()
const send = (v: object) => child.stdin.write(JSON.stringify(v) + '\n')
const next = async () => {
  const line = await stream.next()
  if (line.done) throw new Error('Core stopped')
  return JSON.parse(line.value)
}
type Row = { id: string; title: string; cwd: string; updated: number }
let job = 0
let dispatches = 0
let workerActive = false
let waiting: { req: number; sessionId: string; token: string; view: SessionSnapshot } | null = null
let decisions = 0
async function list() {
  const index = await next()
  assert.deepEqual(index.providers, ['demo'])
  const rows: Row[] = []
  for (;;) {
    const m = await next()
    if (m.type === 'ready') return rows
    assert.equal(m.type, 'rows')
    rows.push(...m.rows)
  }
}
async function prompt(prior?: Row): Promise<Row> {
  const previous = prior ? await snapshot(prior) : null
  const id = prior?.id
  let reply = ''
  const req = ++job
  dispatches++
  send({ type: 'send', req, id, provider: 'demo', text: '/permission' })
  for (;;) {
    const e = await next()
    assert.equal(e.req, req)
    if (e.type === 'running') {
      assert.equal(e.bridge, true)
      workerActive = true
    }
    if (e.type === 'message') reply = (e.replace ? '' : reply) + e.text
    if (e.type === 'approval') {
      assert.equal(e.command, 'pnpm test --filter login')
      if (!previous || !id) {
        // Only the initial local seed has no remote peer.
        send({ type: 'choose', req, token: e.token, allow: false })
        continue
      }
      assert.equal(waiting, null)
      const tool: ToolEntry = {
        id: 'tool-' + req,
        kind: 'tool',
        toolKind: 'execute',
        status: 'pending',
        title: e.command,
        rawInput: e.command,
        description: e.reason,
        content: [],
        locations: [],
        permissionResult: null,
        permission: {
          requestId: e.token,
          options: [{ id: 'reject-once', kind: 'reject_once', name: 'Reject' }],
        },
      }
      const view: SessionSnapshot = {
        ...previous,
        seq: previous.seq + 3,
        session: { ...previous.session, status: 'awaiting_permission' },
        entries: [
          ...previous.entries,
          { kind: 'user', id: 'ask-' + req, content: [{ type: 'text', text: '/permission' }] },
          { kind: 'agent', id: 'reply-' + req, markdown: reply, streaming: true, attachments: [] },
          tool,
        ],
      }
      waiting = { req, sessionId: id, token: e.token, view }
    }
    if (e.type === 'done') {
      assert.equal(e.error, null)
      assert.equal(e.row.mode, id ? 'resume' : 'new')
      workerActive = false
      return e.row
    }
  }
}
function summary(row: Row) {
  return {
    id: row.id,
    agentId: 'fake-agent',
    projectPath: row.cwd,
    scratch: true,
    title: row.title,
    status: 'ready',
    attention: 'none',
    permissionCount: 0,
    createdAt: row.updated,
    updatedAt: row.updated,
    parentId: null,
    origin: 'user',
    routine: null,
    description: null,
    missing: false,
    branch: null,
    pr: null,
    cache: null,
    model: null,
    pinnedAt: null,
    archivedAt: null,
    acpSessionId: null,
  } satisfies SessionSummary
}
async function snapshot(row: Row): Promise<SessionSnapshot> {
  const entries: ThreadEntry[] = []
  send({ type: 'page', id: row.id, req: ++job })
  for (;;) {
    const m = await next()
    assert.equal(m.req, job)
    if (m.type === 'page') {
      assert(!m.error)
      break
    }
    assert.equal(m.type, 'entry')
    const id = 'e' + entries.length
    const { role, text } = m.item
    if (role === 'agent')
      entries.push({ kind: 'agent', id, markdown: text, streaming: false, attachments: [] })
    else if (role === 'user') entries.push({ kind: 'user', id, content: [{ type: 'text', text }] })
    else if (role === 'tool') {
      const tool = m.item.tool
      assert.equal(tool.kind, 'execute')
      assert.equal(tool.failed, true)
      entries.push({
        id,
        kind: 'tool',
        toolKind: 'execute',
        status: 'failed',
        title: tool.label || 'Command',
        content: [],
        locations: [],
        permission: null,
        permissionResult: null,
      })
    } else throw new Error('Unexpected fixture entry')
  }
  const session = {
    ...summary(row),
    config: [],
    commands: [],
    usage: null,
    error: null,
    turnStartedAt: null,
    turnStartUsed: null,
    subagent: null,
    queue: [],
    queuePaused: false,
  }
  return { session, entries, seq: entries.length, older: null, plan: null }
}
async function channel(
  network: ReturnType<typeof testNetwork>,
  hostKey: Uint8Array,
  key: KeyPair,
  kind: 'ios' | 'desktop',
  resume?: ResumeRequest,
) {
  const transport = await network.dial()
  const { opened } = await startDeviceChannel({
    transport,
    hostKey,
    key,
    hello: {
      type: 'hello',
      protocol: { min: 1, max: PROTOCOL_VERSION },
      client: { kind, version: '0.1.0', platform: kind === 'ios' ? 'ios' : 'macOS' },
      resume,
    },
  })
  const peer = await opened
  const answer = new Map<number, unknown>()
  let welcome: Welcome | null = null
  let received = resume?.received ?? 0
  let pongs = 0
  peer.onMessage((value) => {
    const k = keepaliveMessage(value)
    if (k === 'ping') {
      void peer.send({ type: 'pong' })
      return
    }
    if (k === 'pong') {
      pongs++
      return
    }
    if (!welcome) {
      welcome = parseWelcome(value)
      assert(welcome)
      return
    }
    const m = value as { type: string; id: number; result: unknown }
    if (m.type === 'closing') return
    received++
    void peer.send({ type: 'ack', received })
    if (m.type === 'response') {
      assert(!answer.has(m.id))
      answer.set(m.id, m.result)
    }
    if (m.type === 'error') throw new Error('Remote request refused')
  })
  await until(() => !!welcome)
  const info: Welcome = welcome!
  assert.equal(info.protocol, PROTOCOL_VERSION)
  assert(info.resume)
  return {
    peer,
    info,
    answer,
    resume: () => ({ token: info.resume!, received }),
    async ping() {
      const n = pongs
      await peer.send({ type: 'ping' })
      await until(() => pongs > n)
    },
    async call<M extends 'sessions.list' | 'sessions.snapshot' | 'permissions.respond'>(
      id: number,
      method: M,
      params: HostParams<M>,
    ) {
      await peer.send({ type: 'request', id, method, params })
      await until(() => answer.has(id))
      return answer.get(id)
    },
  }
}
async function until(condition: () => boolean) {
  const end = Date.now() + 5000
  while (!condition()) {
    assert(Date.now() < end, 'Device response timeout')
    await wait(5)
  }
}
async function run() {
  assert.deepEqual(await list(), [])
  let row = await prompt()
  const log = () => {}
  const devices = await DeviceStore.load(dir, log)
  const host = await generateKeyPair()
  const keys = { other: await generateKeyPair(), desktop: await generateKeyPair() }
  const network = testNetwork(host.publicKey, tcp)
  const server = new RemoteServer({
    staticKey: host,
    devices,
    log,
    activity: await ActivityLog.load(dir, log),
    changed() {},
    pairing: network.pairing,
    host: { name: 'NSH test', platform: process.platform, version: '0.1.0' },
    uploads: join(dir, 'remote', 'uploads'),
    openAgentPort: async () => {
      const [remote, port] = memoryPorts()
      port.onMessage((message) => {
        const m = message as ToPort
        if (m.type !== 'request') return
        const params = m.params as Partial<HostParams<'sessions.send'>>
        const respond = (result: unknown) => port.send({ type: 'response', id: m.id, result })
        void (async () => {
          if (m.method === 'sessions.list') {
            send({ type: 'list' })
            return respond((await list()).map(summary))
          }
          if (params?.sessionId === row.id) {
            if (m.method === 'sessions.snapshot')
              return respond(waiting?.view ?? (await snapshot(row)))
            if (m.method === 'permissions.respond') {
              const choice = m.params as HostParams<'permissions.respond'>
              assert(waiting)
              assert.equal(choice.sessionId, waiting.sessionId)
              assert.equal(choice.requestId, waiting.token)
              assert.equal(choice.optionId, 'reject-once')
              send({ type: 'choose', req: waiting.req, token: waiting.token, allow: false })
              waiting = null
              decisions++
              return respond(null)
            }
            if (
              m.method === 'sessions.send' &&
              params.content?.length === 1 &&
              params.content[0]?.type === 'text' &&
              params.content[0].text === '/permission' &&
              !workerActive
            ) {
              row = await prompt(row)
              return respond({ itemId: null })
            }
          }
          throw new Error('Unexpected request')
        })().catch((e) => {
          throw e
        })
      })
      return remote
    },
  })
  try {
    await network.start(server)
    await checkpoint('listening')
    await network.enroll(keys.desktop, 'desktop', 1)
    await network.enroll(keys.other, secondary, 2)
    assert(devices.withKey(keys.desktop.publicKey) && devices.withKey(keys.other.publicKey))
    const desktop = await channel(network, host.publicKey, keys.desktop, 'desktop')
    const other = await channel(network, host.publicKey, keys.other, secondary)
    async function reject(c: typeof desktop, id: number, expected: number) {
      await until(() => !!waiting)
      await c.ping()
      const view = (await c.call(id, 'sessions.snapshot', { sessionId: row.id })) as SessionSnapshot
      assert.equal(view.session.status, 'awaiting_permission')
      assert.equal(view.entries.filter((e) => e.kind === 'tool' && e.permission).length, 1)
      assert.equal(view.entries.filter((e) => e.kind === 'user').length, expected)
      const entry = view.entries.at(-1)
      assert(entry?.kind === 'tool' && entry.permission)
      assert.equal(entry.rawInput, 'pnpm test --filter login')
      const option = entry.permission.options.find((item) => item.kind === 'reject_once')
      assert(option)
      await c.call(id + 1, 'permissions.respond', {
        sessionId: row.id,
        requestId: entry.permission.requestId,
        optionId: option.id,
      })
    }
    for (const c of [desktop, other]) {
      assert(!workerActive)
      await c.ping()
      const rows = (await c.call(1, 'sessions.list', { excludeArchived: true })) as SessionSummary[]
      assert.deepEqual(
        rows.map((v) => v.id),
        [row.id],
      )
    }
    await checkpoint('connected')
    // Drop the connection after dispatch and before the turn completes.
    const params: HostParams<'sessions.send'> = {
      sessionId: row.id,
      content: [{ type: 'text', text: '/permission' }],
    }
    await other.peer.send({ type: 'request', id: 2, method: 'sessions.send', params })
    await until(() => workerActive)
    const resume = other.resume()
    other.peer.close()
    await other.peer.closed
    await reject(desktop, 2, 2)
    await until(() => !workerActive)
    const back = await channel(network, host.publicKey, keys.other, secondary, resume)
    assert.equal(back.info.resumed?.request, 2)
    await until(() => back.answer.has(2))
    assert.deepEqual(back.answer.get(2), { itemId: null })
    assert.equal(dispatches, 2)
    // Reverse roles on the same two connections. The second peer now
    // answers a live request from the desktop after its own reconnect.
    await desktop.peer.send({ type: 'request', id: 4, method: 'sessions.send', params })
    await reject(back, 3, 3)
    await until(() => desktop.answer.has(4) && !workerActive)
    assert.deepEqual(desktop.answer.get(4), { itemId: null })
    assert.equal(dispatches, 3)
    assert.equal(decisions, 2)
    await checkpoint('reconnected')
    for (const c of [desktop, back]) {
      await c.ping()
      const v = (await c.call(5, 'sessions.snapshot', { sessionId: row.id })) as SessionSnapshot
      assert.equal(v.entries.filter((e) => e.kind === 'tool' && e.permission).length, 0)
      assert.equal(v.entries.filter((e) => e.kind === 'tool' && e.status === 'failed').length, 3)
      assert.equal(v.entries.filter((x) => x.kind === 'user').length, 3)
      assert.equal(
        v.entries.filter((x) => x.kind === 'agent' && x.markdown.includes('reject-once')).length,
        3,
      )
      c.peer.close()
    }
    console.log(
      JSON.stringify({
        protocol: PROTOCOL_VERSION,
        transport: tcp ? 'loopback-tcp' : 'in-memory',
        verifiedPairings: 2,
        devices: ['desktop', secondary === 'desktop' ? 'desktop' : 'ios-hello'],
        resumed: back.info.resumed?.request,
        dispatches,
        remoteDecisions: decisions,
        users: 3,
        closedTools: 3,
        rejections: 3,
      }),
    )
  } finally {
    server.stop('stopping')
    await network.stop()
  }
}
const watchdog = setTimeout(() => {
  child.kill()
  process.exitCode = 1
}, 15000)
try {
  await run()
} finally {
  clearTimeout(watchdog)
  child.stdin.end()
  await exit
  await rm(dir, { recursive: true, force: true })
}
