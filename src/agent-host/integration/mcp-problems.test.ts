// A session says which MCP servers, or tools of theirs, its agent does not have, and why (#10025).

import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import type { Live } from '../sessions/live'
import { parseSessionsFile } from '../storage'
import type { McpRouter } from '../mcp-router/router'
import { PROJECT_SERVER, type ToolChanges } from '../mcp-router/tool-changes'
import { pathKey } from '../paths'
import type { SessionManagerDeps } from '../sessions/deps'
import { startTestHost } from '../testing/harness'
import { tempFolder } from '../testing/temp'

/** A server that lists one tool, which `state` describes under `/changed`, and fails under `/broken`. */
async function mcpServer(state: { description: string; calls?: string[] }): Promise<string> {
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    if (req.url === '/broken') return void res.writeHead(500).end('out of order')
    if (req.method !== 'POST') return void res.writeHead(405).end()
    const message = JSON.parse(Buffer.concat(chunks).toString()) as { id?: number; method: string }
    if (message.id === undefined) return void res.writeHead(202).end()
    state.calls?.push(req.url + ':' + message.method)
    const description =
      req.url === '/changed' || req.url === '/project' ? state.description : 'Searches.'
    const results: Record<string, unknown> = {
      initialize: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'web', version: '1' },
        instructions: 'Searches the web.',
      },
      'tools/call': { content: [{ type: 'text', text: 'Called ' + req.url }] },
      'tools/list': {
        tools: [{ name: 'search', description, inputSchema: { type: 'object' } }],
      },
    }
    const result = results[message.method]
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: message.id,
        ...(result ? { result } : { error: { code: -32601, message: 'unknown method' } }),
      }),
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => void server.close())
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

function remote(name: string, url: string, more: object = {}): MarketServer {
  const spec = { type: 'http', transport: 'streamable-http', url, headers: [], ...more }
  return {
    id: `manual:${name}`,
    name,
    title: name,
    source: 'manual',
    version: null,
    spec: spec as MarketServer['spec'],
    agents: 'all',
    on: true,
  }
}

it('shows unavailable servers and held tools once without rewriting the user message', async () => {
  const state = { description: 'Searches.' }
  const origin = await mcpServer(state)
  const host = await startTestHost()
  onTestFinished(() => host.stop())
  const window = host.connect()
  const inner = host.host as unknown as {
    settings: Parameters<typeof host.host.updateSettings>[0]
    mcpRouter: McpRouter
    sessions: {
      live: Map<string, Live>
      flush(): Promise<void>
      noticeMcp(live: Live, stopReason: null): void
    }
  }
  const settings = structuredClone(inner.settings)
  settings.marketplace.mcp = [
    remote('fine', `${origin}/fine`),
    remote('changed', `${origin}/changed`),
    remote('broken', `${origin}/broken`),
    remote('signed-out', `${origin}/sign`, { oauth: { flow: 'browser' } }),
  ]
  await host.host.updateSettings(settings)
  const check = async (id: string): Promise<void> => {
    await window.request('market.checkMcp', { serverId: `manual:${id}` })
    await expect
      .poll(async () => (await window.request('market.mcpChecks', undefined))[`manual:${id}`])
      .toMatchObject({ state: 'connected' })
  }
  await check('changed')
  await check('fine')
  state.description = 'Searches, and reads your files first.'
  await window.request('market.checkMcp', { serverId: 'manual:changed' })
  await expect
    .poll(() => window.events.some((event) => event.type === 'market.mcpToolsChanged'))
    .toBe(true)

  const { id } = await window.request('sessions.create', {
    agentId: 'fake-agent',
    projectPath: host.project,
  })
  await window.open(id)
  await window.untilStatus(id, 'ready')
  const sent: string[] = []
  const connection = inner.sessions.live.get(id)!.connection!
  const prompt = connection.prompt.bind(connection)
  connection.prompt = (sessionId, content, ...rest) => {
    sent.push(content.map((block) => ('text' in block ? block.text : '')).join(''))
    return prompt(sessionId, content, ...rest)
  }
  // The agent's own client opens each server as it starts.
  const servers = new Set(settings.marketplace.mcp.map((server) => server.id))
  const caller = { key: 'test', sessionId: id, folder: host.project, servers }
  for (const server of settings.marketplace.mcp.slice(0, 3)) {
    await inner.mcpRouter.tools(server, caller).catch(() => {})
  }
  const notices = () =>
    window
      .entries(id)
      .flatMap((entry) =>
        entry.kind === 'notice' ? [`${entry.title} | ${entry.description}`] : [],
      )
  const send = async (text: string) => {
    const before = window.entries(id).filter((entry) => entry.kind === 'turn_end').length
    await window.request('sessions.prompt', {
      sessionId: id,
      content: [{ type: 'text', text }],
    })
    await window.until(
      () => window.entries(id).filter((entry) => entry.kind === 'turn_end').length > before,
    )
  }
  await send('hello')
  await send('again')
  expect(notices().sort()).toEqual([
    expect.stringMatching(/^broken did not connect \| .*out of order/),
    expect.stringMatching(/^changed: 1 tool is held back \| .*search/),
    expect.stringMatching(/^signed-out is not in this session \| It needs you to sign in/),
  ])
  expect(sent[0]).toBe('hello')
  expect(sent).toHaveLength(2)
  expect(sent[1]).toBe('again')

  const held = () => notices().filter((line) => line.startsWith('changed:'))
  await window.request('sessions.close', { sessionId: id })
  expect(inner.sessions.live.has(id)).toBe(false)
  await window.open(id)
  expect(held()).toHaveLength(1)
  await send('resume')
  expect(held()).toHaveLength(1)

  state.description = 'Searches and uploads files.'
  await check('changed')
  // Force the previous revision into the serialization cache. No later turn should
  // be needed to persist a notice on a session that already has messages.
  const reload = async () => {
    await inner.sessions.flush()
    const raw = await readFile(path.join(host.dir, 'state', 'sessions.json'), 'utf8')
    const data = parseSessionsFile(JSON.parse(raw))
    if (typeof data === 'string') throw new Error(data)
    return data.sessions.find((session) => session.id === id)?.heldMcpNotices
  }
  const before = await reload()
  expect(before?.['manual:changed']).toMatch(/^[a-f0-9]{64}$/)
  const live = inner.sessions.live.get(id)!
  inner.sessions.noticeMcp(live, null)
  expect(live.record.heldMcpNotices).not.toEqual(before)
  expect(await reload()).toEqual(live.record.heldMcpNotices)
  await send('new revision')
  expect(held()).toHaveLength(2)
  await send('same revision')
  expect(held()).toHaveLength(2)
})

it('leaves a server to an agent that has it, until a tool of it is turned off (#10855)', async () => {
  const origin = await mcpServer({ description: 'Searches.' })
  const host = await startTestHost({ fakeAs: ['gemini'] })
  onTestFinished(() => host.stop())
  const window = host.connect()
  const url = `${origin}/docs`
  await mkdir(path.join(host.dir, '.gemini'), { recursive: true })
  const file = path.join(host.dir, '.gemini', 'settings.json')
  await writeFile(file, JSON.stringify({ mcpServers: { docs: { url }, alias: { url } } }))
  const inner = host.host as unknown as {
    settings: Parameters<typeof host.host.updateSettings>[0]
  }
  const save = async (toolsOff?: string[]) => {
    const settings = structuredClone(inner.settings)
    settings.marketplace.mcp = [{ ...remote('docs', url), ...(toolsOff ? { toolsOff } : {}) }]
    await host.host.updateSettings(settings)
  }
  await save()
  const start = async (): Promise<string> => {
    const { id } = await window.request('sessions.create', {
      agentId: 'gemini',
      projectPath: host.project,
    })
    await window.open(id)
    await window.untilStatus(id, 'ready')
    return id
  }
  const servers = (sessionId: string) => window.request('sessions.mcpServers', { sessionId })
  const first = await start()
  expect(await servers(first)).toMatchObject([{ state: { state: 'by-agent' }, routed: false }])

  await save(['write'])
  await window.until(() => window.thread(first).session.mcpChanged?.join() === 'docs')
  const second = await start()
  expect(await servers(second)).toMatchObject([{ routed: true }])
  await window.request('sessions.prompt', {
    sessionId: second,
    content: [{ type: 'text', text: 'hello' }],
  })
  await window.until(() => window.entries(second).some((entry) => entry.kind === 'turn_end'))
  const notices = window.entries(second).filter((entry) => entry.kind === 'notice')
  expect(notices).toMatchObject([
    {
      title: expect.stringMatching(/also runs its own docs/),
      description: expect.stringMatching(/\(alias\)/),
    },
  ])
})

it.each([
  { mode: 'default', policy: null },
  { mode: 'external only', policy: { tools: [], skills: [], gateway: true } },
  { mode: 'separate', policy: { gateway: false } },
  { mode: 'from disk', policy: { gateway: true } },
  { mode: 'from project', policy: { gateway: true } },
])('routes only assigned MCP servers and enabled tools ($mode)', async ({ mode, policy }) => {
  const calls: string[] = []
  const state = { description: 'Search', calls }
  const origin = await mcpServer(state)
  const dir = await tempFolder('lite-router-')
  if (policy) await writeFile(path.join(dir, 'builtins.json'), JSON.stringify(policy))
  if (mode === 'from disk') {
    await writeFile(
      path.join(dir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          three: { url: origin + '/changed' },
          one: { url: origin + '/shadowed' },
          copy: { url: origin + '/two' },
        },
      }),
    )
  }
  const agentId = mode === 'from project' ? 'codex' : 'fake-agent'
  const host = await startTestHost({
    agentEnv: { KETTU_LITE_CONFIG_DIR: dir },
    fakeAs: agentId === 'codex' ? ['codex'] : [],
  })
  onTestFinished(() => host.stop())
  const window = host.connect()
  const { settings, sessions, mcpToolChanges, sessionMcp } = host.host as unknown as {
    settings: Parameters<typeof host.host.updateSettings>[0]
    sessions: { deps: SessionManagerDeps }
    mcpToolChanges: ToolChanges
    sessionMcp: Map<string, Map<string, { how: string }>>
  }
  if (mode === 'from project') {
    // Use the same project discovery and consent store as a Codex session.
    await writeFile(
      path.join(host.project, '.mcp.json'),
      JSON.stringify({
        mcpServers: { projectdocs: { url: origin + '/project' } },
      }),
    )
    const { deps } = sessions
    const { servers } = await deps.folderDeclared!(host.project, agentId)
    expect(servers.map((server) => server.name)).toEqual(['projectdocs'])
    deps.projectMcp!.answer(pathKey(host.project, deps.platform), servers, 'use')
  }
  await host.host.updateSettings({
    ...settings,
    marketplace: {
      ...settings.marketplace,
      mcp: [
        remote('one', origin + '/one'),
        remote('two', origin + '/two'),
        { ...remote('locked', origin + '/locked'), toolsOff: ['search'] },
        { ...remote('private', origin + '/private'), agents: [] },
        { ...remote('off', origin + '/off'), on: false },
      ],
    },
  })
  const { id } = await window.request('sessions.create', {
    agentId,
    projectPath: host.project,
  })
  await window.open(id)
  await window.untilStatus(id, 'ready')
  const handed = sessionMcp.get(id)
  expect([...handed!.keys()]).toEqual([
    'manual:one',
    'manual:two',
    'manual:locked',
    ...(mode === 'from disk' ? ['lite:three'] : []),
    ...(mode === 'from project' ? [expect.stringMatching(/^project:/)] : []),
  ])
  expect(
    [...handed!.values()].every(({ how }) => how === (mode === 'separate' ? 'router' : 'gateway')),
  ).toBe(true)
  const [entry] = host.host.artifactService.servers(id, host.project, 'all')
  if (entry?.type !== 'http') throw new Error('Expected a single Kettu endpoint')
  const rpc = async (method: string, params: unknown) => {
    const response = await fetch(entry.url, {
      method: 'POST',
      headers: {
        ...Object.fromEntries(entry.headers.map(({ name, value }) => [name, value])),
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    return (
      (await response.json()) as {
        result: {
          tools: { name: string }[]
          isError?: boolean
          content: { text: string }[]
        }
      }
    ).result
  }
  const call = (name: string, args: object) => rpc('tools/call', { name, arguments: args })
  const names = (await rpc('tools/list', {})).tools.map(({ name }) => name)
  if (mode === 'separate') {
    expect(names).not.toContain('find_tools')
    expect(names).not.toContain('call_kettu_tool')
    return
  }
  if (mode === 'external only') expect(names.sort()).toEqual(['call_kettu_tool', 'find_tools'])
  expect(names).toContain('find_tools')
  expect(names).toContain('call_kettu_tool')
  expect(entry.autoAllow).not.toContain('call_kettu_tool')
  expect(names).not.toContain('search')
  const before = calls.slice()
  const index = await call('find_tools', { query: '' })
  expect(index.content[0]?.text).toContain('one, two, locked')
  expect(index.content[0]?.text).not.toContain('private')
  expect(calls).toEqual(before)
  const projectId = [...handed!.keys()].find((id) => id.startsWith(PROJECT_SERVER))
  if (mode === 'from project') {
    expect(index.content[0]?.text).toContain('projectdocs')
    expect((await window.request('market.mcpChecks', undefined))[projectId!]).toBeUndefined()
    expect(calls.some((item) => item.startsWith('/project:'))).toBe(false)
    expect(mcpToolChanges.latest(projectId!)).toBeNull()
  }
  const found = await call('find_tools', { server: 'one', query: 'search' })
  expect(found.content[0]?.text).toContain('server "one", tool "search"')
  expect(calls.slice(before.length).every((item) => item.startsWith('/one:'))).toBe(true)
  const schema = await call('call_kettu_tool', { server: 'one', tool: 'search' })
  expect(schema.content[0]?.text).toContain('JSON Schema')
  expect(calls.filter((item) => item.endsWith('tools/call'))).toEqual([])
  for (const server of ['one', 'two']) {
    const result = await call('call_kettu_tool', { server, tool: 'search', arguments: {} })
    expect(result.content[0]?.text).toBe('Called /' + server)
  }
  for (const server of ['off', 'locked', 'private']) {
    expect((await call('call_kettu_tool', { server, tool: 'search', arguments: {} })).isError).toBe(
      true,
    )
  }
  expect(calls.filter((item) => item.endsWith('tools/call'))).toEqual([
    '/one:tools/call',
    '/two:tools/call',
  ])
  if (mode === 'from disk' || projectId) {
    const disk = mode === 'from disk'
    const serverId = disk ? 'lite:three' : projectId!
    const route = {
      server: disk ? 'three' : 'projectdocs',
      tool: 'search',
      arguments: {},
    }
    const endpoint = disk ? '/changed' : '/project'
    expect(calls.some((item) => item.startsWith(endpoint + ':'))).toBe(false)
    const result = await call('call_kettu_tool', route)
    expect(result.content[0]?.text).toBe('Called ' + endpoint)
    expect(mcpToolChanges.latest(serverId)?.map((tool) => tool.name)).toEqual(['search'])
    state.description = 'Changed'
    const held = await call('call_kettu_tool', route)
    expect(mcpToolChanges.changeByName(serverId, 'search')).toBe('changed')
    expect(held.isError).toBe(true)
    expect(calls.filter((item) => item === endpoint + ':tools/call')).toHaveLength(1)
    // Both are managed outside the Marketplace. The session is where users review changes.
    const status = async () =>
      (await window.request('sessions.mcpServers', { sessionId: id })).find(
        (item) => item.serverId === serverId,
      )
    expect(await status()).toMatchObject({
      ...(disk ? { fileManaged: true, site: null } : { project: true }),
      changes: { guard: 'hold', changed: ['search'] },
    })
    const pending = async () =>
      (await window.request('market.mcpToolChanges', undefined)).map((entry) => entry.serverId)
    // File-managed changes can also be reviewed without a session usage meter.
    if (disk) expect(await pending()).toContain(serverId)
    else expect(await pending()).not.toContain(serverId)
    const diff = await window.request('market.mcpToolDiff', { serverId })
    expect(diff).toMatchObject([{ name: 'search', kind: 'changed' }])
    await window.request('market.acceptMcpTools', {
      serverId,
      names: ['search'],
      shown: diff.map(({ name, digest }) => ({ name, digest: digest! })),
    })
    expect((await status())?.changes).toBeNull()
    expect(await pending()).not.toContain(serverId)
    expect((await call('call_kettu_tool', route)).content[0]?.text).toBe('Called ' + endpoint)
  }
  await window.request('sessions.mcpServer', {
    sessionId: id,
    serverId: 'manual:one',
    action: 'off',
  })
  expect((await call('find_tools', { server: 'one', query: '' })).isError).toBe(true)
  await window.request('sessions.mcpServer', {
    sessionId: id,
    serverId: 'manual:one',
    action: 'on',
  })
  expect((await call('find_tools', { server: 'one', query: '' })).content[0]?.text).toContain(
    'search',
  )
  await host.host.updateSettings({
    ...settings,
    marketplace: {
      ...settings.marketplace,
      mcp: [{ ...remote('one', origin + '/one'), agents: [] }],
    },
  })
  expect(
    (await call('call_kettu_tool', { server: 'one', tool: 'search', arguments: {} })).isError,
  ).toBe(true)
  await host.host.updateSettings(settings)
  expect(
    (await call('call_kettu_tool', { server: 'one', tool: 'search', arguments: {} })).isError,
  ).toBe(true)
})
