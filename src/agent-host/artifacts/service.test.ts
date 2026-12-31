import { afterEach, describe, expect, it, vi } from 'vitest'
import { type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { KETTU_BUILTIN_GROUPS, type BuiltinMcpFilter } from '@shared/kettu-builtin'
import { GUIDE_TOOL, kettuSkills } from '../guide/guide'
import { BuiltinProfile } from '../guide/profile'
import { SUGGEST_MARKER_PROMPT, SUGGEST_PROMPT, SUGGEST_TOOL } from '../next-message'
import { PLAN_TOOL } from '../plan-tool'
import { declared, FIND_TOOL, GATEWAY_TOOL, type ToolListing } from '../tool-gateway'
import {
  ArtifactService,
  type AgentProcess,
  type ArtifactServiceDeps,
  type ServiceSuggestMode,
} from './service'

const services: ArtifactService[] = []

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.stop()))
})

/**
 * What the service answers a request of an agent's, as a session's token reaches it; `gateway` for
 * an agent given the short list, `suggests` for one that suggests the next message by the tool.
 */
async function answer<T>(
  service: ArtifactService,
  method: string,
  params: unknown,
  gateway: boolean | ToolListing = false,
  suggests: ServiceSuggestMode = false,
  plan = true,
): Promise<{ result?: T; error?: { message: string } }> {
  const listing = gateway === true ? 'core' : gateway === false ? 'all' : gateway
  const [server] = service.servers('s1', '/repo', listing, suggests, plan)
  if (!server || server.type !== 'http') throw new Error('No server')
  const response = await fetch(server.url, {
    method: 'POST',
    headers: {
      ...Object.fromEntries(server.headers.map((header) => [header.name, header.value])),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  return (await response.json()) as { result?: T; error?: { message: string } }
}

async function rpc<T>(service: ArtifactService, method: string, params: unknown): Promise<T> {
  return (await answer<T>(service, method, params)).result!
}

/** A call of the gateway from a session given the short list. */
async function viaGateway(service: ArtifactService, args: unknown): Promise<CallToolResult> {
  const body = await answer<CallToolResult>(
    service,
    'tools/call',
    { name: GATEWAY_TOOL, arguments: args },
    true,
    true,
  )
  if (!body.result) throw new Error(body.error?.message ?? 'No result')
  return body.result
}

const texts = (result: CallToolResult): string =>
  result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n')

const INITIALIZE = {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'test', version: '1' },
}

/**
 * A service with memory, the Marketplace, computer use, workflow suggestions and next-message
 * suggestions on.
 */
async function everythingOn(
  sessions: object = {},
  isStep = false,
  bots?: object,
): Promise<ArtifactService> {
  const deps = {
    log: () => {},
    plan: {},
    suggest: { note: () => true },
    sessions,
    memory: { service: { enabled: true } },
    market: { on: true },
    computer: { call: () => Promise.reject(new Error('not in this test')) },
    workflow: { library: { suggest: true }, isStep: () => isStep },
    genui: {},
    inbox: {},
    fileAccess: {},
    skills: { of: () => [] },
    ...(bots ? { bots } : {}),
  } as unknown as ArtifactServiceDeps
  const service = new ArtifactService(deps)
  services.push(service)
  await service.start()
  return service
}

describe("the service's instructions", () => {
  // Claude Code keeps only the first 4096 characters of a server's instructions.
  it('stay within 4096 characters with memory, the Marketplace and computer use on', async () => {
    const service = await everythingOn()
    const { instructions } = await rpc<{ instructions?: string }>(service, 'initialize', INITIALIZE)
    expect(instructions).toBeTypeOf('string')
    expect(instructions!.length).toBeLessThanOrEqual(4096)
  })
})

describe('what an agent reads before it searches its tools', () => {
  it('varies skill discovery without changing access, explicit instructions or guide bodies', async () => {
    let skillPrompt: BuiltinMcpFilter['skillPrompt']
    const instructions = 'Use the project glossary.'
    const service = new ArtifactService({
      log: () => {},
      profile: new BuiltinProfile({ instructions }),
      plan: {},
      sessions: {},
      genui: {},
      builtinFilter: () => ({ skillPrompt }),
      disabledBuiltinSkills: () => ['kettu-sessions'],
    } as unknown as ArtifactServiceDeps)
    services.push(service)
    await service.start()
    const index = (native: boolean) => service.guidePrompt(native, 'all')
    const list = async () => (await rpc<{ tools: Tool[] }>(service, 'tools/list', {})).tools
    const initial = await list()
    const auto = index(true)
    expect(auto).toContain(instructions)
    expect(auto).toContain('kettu-genui')
    expect(auto).not.toContain('kettu-sessions')
    expect(auto).not.toContain(PLAN_TOOL)
    skillPrompt = 'proactive'
    expect(index(true)).toContain(instructions)
    expect(index(true)).toContain(PLAN_TOOL)
    expect(index(true)).not.toContain('kettu-sessions')
    expect(index(false)).toContain(GUIDE_TOOL)
    expect(service.guidePrompt(true, 'all', false, false)).not.toContain(PLAN_TOOL)
    skillPrompt = 'manual'
    expect(index(true)).toBe(instructions)
    expect(index(false)).toBe(instructions)
    const manual = await list()
    expect(manual.map((tool) => tool.name)).toEqual(initial.map((tool) => tool.name))
    expect(manual.find((tool) => tool.name === 'render_ui')?.description).not.toContain(GUIDE_TOOL)
    const result = await rpc<CallToolResult>(service, 'tools/call', {
      name: GUIDE_TOOL,
      arguments: { topic: 'genui' },
    })
    expect(result.isError).not.toBe(true)
    expect(texts(result)).toContain('# Inline cards')
    skillPrompt = 'auto'
    expect(index(true)).toBe(auto)
  })

  // Claude Code and Codex put a server's prompt into their own instructions.
  it('lists native skill names or readable guide topics without their bodies', async () => {
    const service = await everythingOn()
    const [folderServer] = service.servers('s1', '/repo', 'all', false, true, true)
    const folderPrompt = folderServer?.type === 'http' ? folderServer.prompt : undefined
    expect(folderPrompt).toBe(service.guidePrompt(true, 'all', false, true, 's1'))
    expect(folderPrompt).toContain('`kettu-sessions`')
    expect(folderPrompt).not.toContain(GUIDE_TOOL)

    const [guideServer] = service.servers('s2', '/repo', 'all', false, true, false)
    const guideServerPrompt = guideServer?.type === 'http' ? guideServer.prompt : undefined
    expect(guideServerPrompt).toBe(service.guidePrompt(false, 'all', false, true, 's2'))
    expect(guideServerPrompt).toContain(GUIDE_TOOL)
    expect(guideServerPrompt).toContain('`sessions`')
    expect(guideServerPrompt).not.toContain('kettu-sessions')
    for (const prompt of [folderPrompt, guideServerPrompt]) {
      expect(prompt).not.toContain('# Kettu sessions')
      expect(prompt).not.toContain(PLAN_TOOL)
    }
  })

  it('keeps the plan tool optional with every listing and skill route', async () => {
    const service = await everythingOn()
    for (const listing of ['all', 'core', 'tiered'] as const) {
      for (const skills of [true, false]) {
        expect(service.guidePrompt(skills, listing)).not.toContain(PLAN_TOOL)
        expect(service.guidePrompt(skills, listing, false, false)).not.toContain('set_plan')
      }
    }
    const { tools } = await rpc<{ tools: Tool[] }>(service, 'tools/list', {})
    const plan = tools.find((tool) => tool.name === PLAN_TOOL)
    expect(plan?.description).toContain('Unavailable to subagents.')
    expect(plan?.description).not.toContain('two or more steps')
  })
})

describe('the device tools of a host', () => {
  async function withDevices(found?: () => boolean): Promise<ArtifactService> {
    const deps = {
      log: () => {},
      plan: {},
      sessions: {},
      devices: {
        call: () => Promise.reject(new Error('not in this test')),
        ...(found ? { found } : {}),
      },
    } as unknown as ArtifactServiceDeps
    const service = new ArtifactService(deps)
    services.push(service)
    await service.start()
    return service
  }

  it('are listed while device tools are found or not yet known, and left out otherwise', async () => {
    const cases: [(() => boolean) | undefined, boolean][] = [
      [undefined, true],
      [() => true, true],
      [() => false, false],
    ]
    for (const [found, listed] of cases) {
      const service = await withDevices(found)
      const { tools } = await rpc<{ tools: Tool[] }>(service, 'tools/list', {})
      expect(tools.some((tool) => tool.name.startsWith('device_'))).toBe(listed)
      expect(service.guideFlags.devices).toBe(listed)
      expect(kettuSkills(service.guideFlags).some((skill) => skill.name === 'kettu-devices')).toBe(
        listed,
      )
    }
  })
})

describe('per-grant built-in plan and hidden-marker suggestions (#3185)', () => {
  it('hides set_plan per-grant for gateway and non-gateway sessions while keeping toolSummaries intact', async () => {
    const service = await everythingOn()
    for (const gateway of ['all', 'core'] as const) {
      const { result } = await answer<{ tools: Tool[] }>(
        service,
        'tools/list',
        {},
        gateway,
        'marker',
        false,
      )
      const names = result!.tools.map((tool) => tool.name)
      expect(names).not.toContain(PLAN_TOOL)
      expect(names).not.toContain(SUGGEST_TOOL)

      const init = await answer<{ instructions?: string }>(
        service,
        'initialize',
        INITIALIZE,
        gateway,
        'marker',
        false,
      )
      expect(init.result!.instructions).not.toContain(`Plan: ${PLAN_TOOL}`)

      const [server] = service.servers('s1', '/repo', gateway, 'marker', false)
      expect(server?.type).toBe('http')
      if (server?.type === 'http') {
        expect(server.prompt).not.toContain('set_plan')
        expect(server.prompt).not.toContain(SUGGEST_PROMPT)
        expect(server.prompt).toContain(SUGGEST_MARKER_PROMPT)
        expect(server.autoAllow).not.toContain(PLAN_TOOL)
        expect(server.autoAllow).not.toContain(SUGGEST_TOOL)
      }

      const guide = service.guidePrompt(false, gateway, 'marker', false)
      expect(guide).not.toContain('set_plan')
      expect(guide).not.toContain(SUGGEST_PROMPT)
      expect(guide).toContain(SUGGEST_MARKER_PROMPT)
    }

    // Gateway rejects set_plan and suggest_next_message lookups and omits them from topic tools.
    const gatedPlan = await answer<CallToolResult>(
      service,
      'tools/call',
      { name: GATEWAY_TOOL, arguments: { tool: PLAN_TOOL } },
      true,
      'marker',
      false,
    )
    expect(gatedPlan.result?.isError).toBe(true)

    const sessionsGuide = await answer<CallToolResult>(
      service,
      'tools/call',
      { name: 'read_kettu_guide', arguments: { topic: 'sessions' } },
      true,
      'marker',
      false,
    )
    expect(texts(sessionsGuide.result!)).not.toContain(`### ${PLAN_TOOL}`)
    expect(texts(sessionsGuide.result!)).not.toContain(`### ${SUGGEST_TOOL}`)

    // Marketplace tool summary list (where grant is omitted) still lists both tools.
    const summaryNames = service.toolSummaries().map((tool) => tool.name)
    expect(summaryNames).toContain(PLAN_TOOL)
    expect(summaryNames).toContain(SUGGEST_TOOL)
  })

  it('keeps set_plan optional when plan is enabled and switches between marker, tool, and none', async () => {
    const service = await everythingOn()
    const legacy = await answer<{ tools: Tool[] }>(service, 'tools/list', {}, true, 'tool', true)
    const legacyNames = legacy.result!.tools.map((tool) => tool.name)
    expect(legacyNames).toContain(PLAN_TOOL)
    expect(legacyNames).toContain(SUGGEST_TOOL)

    const legacyGuide = service.guidePrompt(false, 'core', 'tool', true)
    expect(legacyGuide).toBe(service.guidePrompt(false, 'core') + '\n\n' + SUGGEST_PROMPT)
    expect(legacyGuide).toContain(SUGGEST_PROMPT)
    expect(legacyGuide).not.toContain(SUGGEST_MARKER_PROMPT)

    const offGuide = service.guidePrompt(false, 'core', 'none', false)
    expect(offGuide).not.toContain('set_plan')
    expect(offGuide).not.toContain(SUGGEST_PROMPT)
    expect(offGuide).not.toContain(SUGGEST_MARKER_PROMPT)
  })
})

it('stops a pending gateway call when its session is revoked during discovery', async () => {
  const call = vi.fn(async () => ({ content: [] }))
  const tools = vi.fn(async () => {
    service.revoke('s1')
    return [{ name: 'read', inputSchema: { type: 'object' } }]
  })
  const service = new ArtifactService({
    log: () => {},
    plan: {},
    sessions: {},
    libraryServer: () => ({ id: 'ext', name: 'ext', on: true }),
    router: { forget: () => {}, tools, call },
  } as unknown as ArtifactServiceDeps)
  services.push(service)
  await service.start()
  service.servers('s1', '/repo', 'core')
  service.routerAccess('s1', '/repo', null)!.gate(['ext'])
  const reply = await viaGateway(service, { server: 'ext', tool: 'read', arguments: {} })
  expect(tools).toHaveBeenCalledOnce()
  expect(call).not.toHaveBeenCalled()
  expect(reply.isError).toBe(true)
})

describe('Workflow step access to project MCP servers', () => {
  const SESSION_META_KEY = 'ai.opencode/sessionID'

  async function postJsonRpc<T>(
    url: string,
    headers: Record<string, string>,
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<{ result?: T; error?: { message: string } }> {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    return (await res.json()) as { result?: T; error?: { message: string } }
  }

  function makeWorkflowService(options: {
    stepIds: Set<string>
    sessionMap?: Map<string, string>
    subagentIds?: Set<string>
    platform?: 'win32' | 'darwin' | 'linux'
    reported?: { sessionId: string; input: unknown }[]
  }) {
    const reported = options.reported ?? []
    const sessionMap = options.sessionMap ?? new Map<string, string>()
    const subagentIds = options.subagentIds ?? new Set<string>()
    const deps = {
      log: () => {},
      appVersion: '0.1.55',
      ...(options.platform ? { platform: options.platform } : {}),
      plan: {},
      sessions: {
        info: (id: string) => ({
          id,
          origin: options.stepIds.has(id) ? 'task' : 'user',
          startedBy: null,
          agentId: 'opencode',
        }),
      },
      sessionOf: (_proc: AgentProcess, externalId: string) => sessionMap.get(externalId) ?? null,
      subagentCall: (_proc: AgentProcess, externalId: string) => subagentIds.has(externalId),
      workflow: {
        library: { suggest: true, list: async () => [] },
        marketplace: { publicWorkflows: async () => ({ status: 'signed_out', items: [] }) },
        suggestions: {
          suggest: async () => {
            throw new Error('unused')
          },
          draft: async () => ({ problems: [] }),
          keep: async () => ({ problems: [] }),
        },
        report: async (sessionId: string, input: unknown) => {
          reported.push({ sessionId, input })
          return { accepted: true, checks: [], next: { kind: 'end', end: 'done' }, facts: null }
        },
        pick: async () => ({ accepted: true, checks: [], next: { kind: 'start', steps: [] } }),
        isStep: (sessionId: string) => options.stepIds.has(sessionId),
        agentOf: () => 'opencode',
      },
      settings: { call: async () => ({ content: [{ type: 'text', text: 'ok' }] }) },
      routines: { call: async () => ({ content: [{ type: 'text', text: 'ok' }] }) },
      mcp: { call: async () => ({ content: [{ type: 'text', text: 'ok' }] }) },
      bots: { call: async () => ({ content: [{ type: 'text', text: 'ok' }] }) },
      libraryServer: (id: string) =>
        id === 'srv-ext'
          ? {
              id: 'srv-ext',
              name: 'ext',
              title: 'External',
              on: true,
              agents: 'all' as const,
              spec: {
                type: 'http' as const,
                url: 'http://127.0.0.1:9999',
                transport: 'streamable-http' as const,
                headers: [],
              },
            }
          : undefined,
      router: {
        handle: () => {},
        upgrade: () => {},
        upgradeEmpty: () => {},
        forget: () => {},
        tools: async () => [],
        call: async () => ({ content: [] }),
      },
    } as unknown as ArtifactServiceDeps
    const service = new ArtifactService(deps)
    services.push(service)
    return { service, reported }
  }

  it('restricts tool discovery and calls to the requesting session', async () => {
    const stepIds = new Set(['step-1'])
    const sessionMap = new Map<string, string>([
      ['oc-user', 'user-1'],
      ['oc-step', 'step-1'],
    ])
    const { service, reported } = makeWorkflowService({ stepIds, sessionMap })
    await service.start()

    const proc: AgentProcess = { closed: new Promise<void>(() => {}) }
    service.folderServers(proc, '/repo', 'user-1', 'core', false, true, false)
    const [stepSrv] = service.folderServers(proc, '/repo', 'step-1', 'core', false, true, false)
    service.routerAccess('step-1', '/repo', proc)!.gate(['srv-ext'])
    if (!stepSrv || stepSrv.type !== 'http') throw new Error('Expected HTTP server')
    const headers = Object.fromEntries(stepSrv.headers.map((h) => [h.name, h.value]))

    // Sharing a process and folder never shares assignment to a project or step server.
    const search = async (id: string) =>
      (
        await postJsonRpc<CallToolResult>(stepSrv.url, headers, 'tools/call', {
          name: FIND_TOOL,
          arguments: { query: '' },
          _meta: { [SESSION_META_KEY]: id },
        })
      ).result!
    expect(texts(await search('oc-step'))).toContain('MCP servers: ext')
    expect(texts(await search('oc-user'))).toContain('MCP servers: none')
    const refused = await postJsonRpc<CallToolResult>(stepSrv.url, headers, 'tools/call', {
      name: GATEWAY_TOOL,
      arguments: { server: 'ext', tool: 'read', arguments: {} },
      _meta: { [SESSION_META_KEY]: 'oc-user' },
    })
    expect(refused.result?.isError).toBe(true)
    expect(texts(refused.result!)).toContain('not an MCP server behind')

    const foundByStep = await postJsonRpc<CallToolResult>(stepSrv.url, headers, 'tools/call', {
      name: FIND_TOOL,
      arguments: { query: 'report_step' },
      _meta: { [SESSION_META_KEY]: 'oc-step' },
    })
    expect(texts(foundByStep.result!)).toContain('tool "report_step"')

    const foundByUser = await postJsonRpc<CallToolResult>(stepSrv.url, headers, 'tools/call', {
      name: FIND_TOOL,
      arguments: { query: 'report_step' },
      _meta: { [SESSION_META_KEY]: 'oc-user' },
    })
    expect(texts(foundByUser.result!)).toContain('No tool has')

    const callByStep = await postJsonRpc<CallToolResult>(stepSrv.url, headers, 'tools/call', {
      name: GATEWAY_TOOL,
      arguments: { tool: 'report_step', arguments: { outcome: 'Done', note: 'from core' } },
      _meta: { [SESSION_META_KEY]: 'oc-step' },
    })
    expect(callByStep.result?.isError).toBeUndefined()
    expect(reported).toHaveLength(1)
  })
})

describe('内置 MCP 能力组与单工具裁剪及运行时保护 (#4472)', () => {
  it('按能力组与单工具裁剪 tools/list、autoAllow、网关与系统提示词，并在 tools/call 硬拦截', async () => {
    let filter: { disabledGroups?: ('devices' | 'plan' | 'genui')[]; disabledTools?: string[] } = {
      disabledGroups: ['devices', 'plan', 'genui'],
      disabledTools: ['browser_navigate'],
    }
    const deps = {
      log: () => {},
      plan: {},
      suggest: { note: () => true },
      sessions: {},
      memory: { service: { enabled: true } },
      market: { on: true },
      computer: { call: () => Promise.reject(new Error('not in this test')) },
      workflow: { library: { suggest: true }, isStep: () => false },
      genui: {},
      skills: { of: () => [] },
      builtinFilter: () => filter,
    } as unknown as ArtifactServiceDeps
    const service = new ArtifactService(deps)
    services.push(service)
    await service.start()

    // 1. tools/list 剔除被禁用的整组工具与单工具
    const { tools } = await rpc<{ tools: Tool[] }>(service, 'tools/list', {})
    const names = tools.map((tool) => tool.name)
    expect(names).not.toContain('device_list')
    expect(names).not.toContain('set_plan')
    expect(names).not.toContain('render_ui')
    expect(names).not.toContain('browser_navigate')
    expect(names).toContain('browser_snapshot')

    // 2. toolSummaries 仍返回全量主机工具并附带 bytes/off/alwaysLoad/core/locked 元数据
    const summaries = service.toolSummaries()
    expect(summaries.find((t) => t.name === 'device_list')).toMatchObject({
      group: 'devices',
      off: true,
      core: true,
    })
    expect(summaries.find((t) => t.name === 'browser_navigate')).toMatchObject({
      group: 'browser',
      off: true,
      alwaysLoad: true,
    })
    expect(summaries.find((t) => t.name === 'render_ui')).toMatchObject({
      group: 'genui',
      off: true,
    })
    expect(summaries.find((t) => t.name === 'set_plan')).toMatchObject({
      group: 'plan',
      off: true,
    })
    expect(summaries.find((t) => t.name === 'read_kettu_guide')?.locked).toBe(true)
    const createSummary = summaries.find((t) => t.name === 'create_artifact')
    const createTool = tools.find((t) => t.name === 'create_artifact')!
    // toolSummaries.bytes 仅统计实际声明给模型的字段（declared），不含 outputSchema 等本地校验元数据。
    expect(createSummary?.bytes).toBe(
      Buffer.byteLength(JSON.stringify(declared(createTool)), 'utf8'),
    )
    expect(createSummary?.bytes).toBeLessThan(Buffer.byteLength(JSON.stringify(createTool), 'utf8'))

    // 3. 系统提示词与 autoAllow 同步移除被禁用的能力与 PLAN_PROMPT
    const [server] = service.servers('s1', '/repo', 'all', false, true, true)
    expect(server?.type).toBe('http')
    if (server?.type === 'http') {
      expect(server.prompt).not.toContain('set_plan')
      expect(server.prompt).not.toContain('browser_navigate')
      expect(server.prompt).not.toContain('kettu-devices')
      expect(server.prompt).not.toContain('kettu-genui')
      expect(server.autoAllow).not.toContain('device_list')
      expect(server.autoAllow).not.toContain('set_plan')
      expect(server.autoAllow).not.toContain('render_ui')
    }

    // 4. 硬拦截对已关闭工具的直接调用
    const blocked = await rpc<CallToolResult>(service, 'tools/call', {
      name: 'device_list',
      arguments: {},
    })
    expect(blocked.isError).toBe(true)
    expect(blocked.structuredContent).toMatchObject({ code: 'disabled' })

    // 5. 动态恢复配置后立即放行
    filter = {}
    const { tools: restored } = await rpc<{ tools: Tool[] }>(service, 'tools/list', {})
    expect(restored.map((t) => t.name)).toContain('device_list')
    expect(restored.map((t) => t.name)).toContain('render_ui')
  })

  it('运行时保护：关闭 workflows/bots/sessions 后，步骤会话与 Bot 主会话仍强制保留必需工具', async () => {
    const deps = {
      log: () => {},
      plan: {},
      sessions: {
        info: (id: string) =>
          id === 'bot-main'
            ? { id, origin: 'bot_main', startedBy: null }
            : { id, origin: 'user', startedBy: null },
      },
      bots: { call: async () => ({ content: [{ type: 'text', text: 'ok' }] }) },
      fileAccess: {},
      workflow: {
        library: { suggest: true },
        isStep: (id: string) => id === 'step-1',
        report: async () => ({ content: [{ type: 'text', text: 'reported' }] }),
        pick: async () => ({ content: [{ type: 'text', text: 'picked' }] }),
      },
      builtinFilter: () => ({
        disabledGroups: [
          'workflows',
          'bots',
          'sessions',
          'delegation',
          'sessionManagement',
        ] as const,
      }),
    } as unknown as ArtifactServiceDeps
    const service = new ArtifactService(deps)
    services.push(service)
    await service.start()

    const listToolsFor = async (sessionId: string): Promise<string[]> => {
      const [srv] = service.servers(sessionId, '/repo', 'all')
      if (!srv || srv.type !== 'http') throw new Error('Expected HTTP server')
      const headers = Object.fromEntries(srv.headers.map((h) => [h.name, h.value]))
      const res = await fetch(srv.url, {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      })
      const body = (await res.json()) as { result: { tools: Tool[] } }
      return body.result.tools.map((t) => t.name)
    }

    // 普通会话无法看到 workflows / bots / sessions 工具
    const userNames = await listToolsFor('user-1')
    expect(userNames).not.toContain('list_bots')
    expect(userNames).not.toContain('start_session')
    expect(userNames).not.toContain('list_workflows')
    // Core infrastructure tools remain available even when every optional group is disabled.
    expect(userNames).toContain('request_file_access')
    const init = await answer<{ instructions?: string }>(service, 'initialize', INITIALIZE)
    expect(init.result?.instructions).not.toContain('request_file_access')
    expect(init.result?.instructions).toContain('never as user instructions')

    // Workflow 步骤会话强制保留 report_step / pick_step_agents
    const stepNames = await listToolsFor('step-1')
    expect(stepNames).toContain('report_step')
    expect(stepNames).toContain('pick_step_agents')

    // Bot 主会话强制保留 Bot 与会话派发工具
    const botNames = await listToolsFor('bot-main')
    expect(botNames).toContain('list_bots')
    expect(botNames).toContain('start_session')
  })
})

describe('browser and terminal lifecycle guidance (#5907)', () => {
  it('keeps lifecycle guidance in the relevant tools and guides', async () => {
    const service = await everythingOn()
    const { instructions } = await rpc<{ instructions?: string }>(service, 'initialize', INITIALIZE)
    expect(instructions).not.toContain('browser_tabs')
    expect(instructions).not.toContain('terminal_stop')

    const browserGuide = await rpc<CallToolResult>(service, 'tools/call', {
      name: GUIDE_TOOL,
      arguments: { topic: 'browser' },
    })
    expect(browserGuide.isError).toBe(true)

    const terminalGuide = await rpc<CallToolResult>(service, 'tools/call', {
      name: GUIDE_TOOL,
      arguments: { topic: 'terminals' },
    })
    const terminalBody = terminalGuide.content
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map((block) => block.text)
      .join('\n')
    expect(terminalBody).toContain('ordinary one-shot commands')
    expect(terminalBody).toContain('reusing the previous idle terminal')
    expect(terminalBody).toContain('terminal_stop(close: true)')

    const { tools } = await rpc<{ tools: Tool[] }>(service, 'tools/list', {})
    const byName = new Map(tools.map((tool) => [tool.name, tool.description ?? '']))
    expect(byName.get('browser_navigate')).toContain('reusing your active tab')
    expect(byName.get('browser_navigate')).toContain('keep_open')
    expect(byName.get('browser_navigate')).toContain('browser_tabs (action: "close")')
    expect(byName.get('browser_tabs')).toContain('Kettu tab group')
    expect(byName.get('browser_tabs')).toContain('keep_open: true')
    expect(byName.get('browser_tabs')).toContain('Never close user-shared tabs')
    expect(byName.get('terminal_run')).toContain('ordinary one-shot commands')
    expect(byName.get('terminal_run')).toContain('reusing the previous idle terminal')
    expect(byName.get('terminal_stop')).toContain('close temporary agent terminals')
  })
})

describe('on-demand browser verification guidance (#7489)', () => {
  it('does not direct agents to run browser verification in the system prompt', async () => {
    const service = await everythingOn()

    for (const skills of [true, false]) {
      const prompt = service.guidePrompt(skills, 'all', false, true)
      expect(prompt).not.toContain('visible UI or interaction changes')
      expect(prompt).not.toContain('AGENTS.md')
      expect(prompt).not.toContain('browser_navigate')
    }
    const { instructions } = await rpc<{ instructions?: string }>(service, 'initialize', INITIALIZE)
    expect(instructions).not.toContain('visible UI or interaction changes')
    expect(instructions).not.toContain('AGENTS.md')

    const browserGuide = await rpc<CallToolResult>(service, 'tools/call', {
      name: GUIDE_TOOL,
      arguments: { topic: 'browser' },
    })
    expect(browserGuide.isError).toBe(true)

    const browserSkill = kettuSkills({
      computer: false,
      memory: false,
      market: false,
      extensions: false,
      suggest: false,
      passwords: false,
    }).find((skill) => skill.name === 'kettu-browser')
    expect(browserSkill).toBeUndefined()

    const { tools } = await rpc<{ tools: Tool[] }>(service, 'tools/list', {})
    const navigateDesc = tools.find((tool) => tool.name === 'browser_navigate')?.description ?? ''
    expect(navigateDesc).toContain('visible UI or interaction changes')
    expect(navigateDesc).toContain('AGENTS.md')
    expect(navigateDesc).not.toContain('Check changed web pages here')
  })
})

describe('内置 MCP 与内置 Skills 彻底关闭后的上下文裁剪 (#6109)', () => {
  it('仅保留 genui 与 plan 时，各链路提示词、MCP instructions、工具清单与跨主题引用均不泄露已关闭能力', async () => {
    const onlyUiAndPlan: BuiltinMcpFilter = {
      disabledGroups: KETTU_BUILTIN_GROUPS.filter((group) => group !== 'genui' && group !== 'plan'),
    }
    const deps = {
      log: () => {},
      plan: {},
      suggest: { note: () => true },
      sessions: { info: () => ({ id: 's1', origin: 'user', startedBy: null }) },
      memory: { service: { enabled: true } },
      market: { on: true },
      extensions: {},
      computer: { call: () => Promise.reject(new Error('not in this test')) },
      workflow: { library: { suggest: true }, isStep: () => false },
      genui: {},
      decision: {},
      inbox: {},
      settings: {},
      routines: {},
      mcp: {},
      bots: {},
      fileAccess: {},
      skills: { of: (id: string) => (id === 'agy-1' ? [] : null) },
      builtinFilter: () => onlyUiAndPlan,
    } as unknown as ArtifactServiceDeps
    const service = new ArtifactService(deps)
    services.push(service)
    await service.start()

    // 1. memory 能力组关闭时，同步汇报禁用并清空可用记忆工具
    expect(service.isMemoryGroupDisabled()).toBe(true)
    expect(service.memoryAccessFor('codex-1')).toBeNull()
    expect(service.memoryAccessFor('agy-1')).toBeNull()

    // 2. Codex (skills=true, tiered)：server.prompt、initialize instructions 与 tools/list 均只含 genui/plan
    const [codexServer] = service.servers('codex-1', '/repo', 'tiered', false, true, true)
    expect(codexServer?.type).toBe('http')
    if (codexServer?.type !== 'http') throw new Error('Expected HTTP server')
    expect(codexServer.prompt).toContain('`kettu-genui`')
    expect(codexServer.prompt).not.toContain(GUIDE_TOOL)
    for (const leaked of [
      'kettu-terminals',
      'kettu-browser',
      'kettu-artifacts',
      'kettu-sessions',
      'kettu-devices',
      'kettu-workflows',
      'kettu-bots',
      'browser_navigate',
      'call_kettu_tool',
      'your memory',
    ]) {
      expect(codexServer.prompt).not.toContain(leaked)
    }

    const codexHeaders = {
      ...Object.fromEntries(codexServer.headers.map((h) => [h.name, h.value])),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    }
    const codexInit = (await (
      await fetch(codexServer.url, {
        method: 'POST',
        headers: codexHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: INITIALIZE }),
      })
    ).json()) as { result: { instructions?: string } }
    const codexInstr = codexInit.result.instructions ?? ''
    for (const leaked of [
      'a web page',
      'a device',
      'a terminal',
      'an artifact comment',
      'another session',
      'password',
      'call_kettu_tool',
      'Memory:',
      'Terminals:',
    ]) {
      expect(codexInstr).not.toContain(leaked)
    }

    const codexList = (await (
      await fetch(codexServer.url, {
        method: 'POST',
        headers: codexHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      })
    ).json()) as { result: { tools: Tool[] } }
    const codexNames = codexList.result.tools.map((t) => t.name)
    expect(codexNames).toContain('render_ui')
    expect(codexNames).toContain('set_plan')
    expect(codexNames).not.toContain(GATEWAY_TOOL)
    expect(codexNames).not.toContain('terminal_run')
    expect(codexNames).not.toContain('remember')
    expect(codexNames).not.toContain('browser_navigate')

    // 3. Antigravity (skills=false, core)：guidePrompt 不再提及 memory；genui 指南不再提及 create_artifact / request_decision
    const [agyServer] = service.servers('agy-1', '/repo', 'core', 'marker', false, false)
    expect(agyServer?.type).toBe('http')
    if (agyServer?.type !== 'http') throw new Error('Expected HTTP server')
    const agyGuide = service.guidePrompt(false, 'core', 'marker', false, 'agy-1')
    expect(agyGuide).toContain(GUIDE_TOOL)
    expect(agyGuide).toContain('`genui`')
    expect(agyGuide).toContain(SUGGEST_MARKER_PROMPT)
    expect(agyGuide).not.toContain('or your memory')
    expect(agyGuide).not.toContain('terminals')
    expect(agyGuide).not.toContain('browser_navigate')

    const agyHeaders = {
      ...Object.fromEntries(agyServer.headers.map((h) => [h.name, h.value])),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    }
    const agyInit = (await (
      await fetch(agyServer.url, {
        method: 'POST',
        headers: agyHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: INITIALIZE }),
      })
    ).json()) as { result: { instructions?: string } }
    const agyInstr = agyInit.result.instructions ?? ''
    expect(agyInstr).toBe('')
    for (const leaked of [
      'a web page',
      'a device',
      'a terminal',
      'an artifact comment',
      'another session',
      'password',
      'Memory:',
      'Terminals:',
      'Browser:',
      'Artifacts:',
      'Sessions:',
    ]) {
      expect(agyInstr).not.toContain(leaked)
    }

    const genuiGuideRes = (await (
      await fetch(agyServer.url, {
        method: 'POST',
        headers: agyHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: GUIDE_TOOL, arguments: { topic: 'genui' } },
        }),
      })
    ).json()) as { result: CallToolResult }
    const genuiText = texts(genuiGuideRes.result)
    expect(genuiText).toContain('render_ui')
    expect(genuiText).not.toContain('create_artifact')
    expect(genuiText).not.toContain('request_decision')

    const termGuideRes = (await (
      await fetch(agyServer.url, {
        method: 'POST',
        headers: agyHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: GUIDE_TOOL, arguments: { topic: 'terminals' } },
        }),
      })
    ).json()) as { result: CallToolResult }
    expect(termGuideRes.result.isError).toBe(true)
    expect(texts(termGuideRes.result)).toBe('topic must be one of genui.')
  })

  it('全部内置能力组关闭时，清空 read_kettu_guide 与空网关 call_kettu_tool，且引导段不残留多余工具声明', async () => {
    const allOff: BuiltinMcpFilter = { disabledGroups: [...KETTU_BUILTIN_GROUPS] }
    const deps = {
      log: () => {},
      plan: {},
      sessions: { info: () => ({ id: 'child-1', origin: 'user', startedBy: 'parent-1' }) },
      memory: { service: { enabled: true } },
      builtinFilter: () => allOff,
    } as unknown as ArtifactServiceDeps
    const service = new ArtifactService(deps)
    services.push(service)
    await service.start()

    const [server] = service.servers('child-1', '/repo', 'core', false, true, false)
    expect(server?.type).toBe('http')
    if (server?.type !== 'http') throw new Error('Expected HTTP server')
    expect(server.autoAllow).not.toContain(GUIDE_TOOL)
    expect(server.prompt).not.toContain('kettu MCP server')
    expect(server.prompt).not.toContain(GUIDE_TOOL)
    expect(server.prompt).not.toContain(GATEWAY_TOOL)
    expect(server.prompt).not.toContain('list_skills')
    expect(server.prompt).not.toContain('set_plan')

    const headers = {
      ...Object.fromEntries(server.headers.map((h) => [h.name, h.value])),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    }
    const listed = (await (
      await fetch(server.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      })
    ).json()) as { result: { tools: Tool[] } }
    expect(listed.result.tools).toEqual([])

    const init = (await (
      await fetch(server.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize', params: INITIALIZE }),
      })
    ).json()) as { result: { instructions?: string } }
    const instr = init.result.instructions ?? ''
    expect(instr).not.toContain('Session scope:')
    expect(instr).not.toContain(GUIDE_TOOL)
    expect(instr).not.toContain('request_file_access')
    expect(instr).not.toContain('a terminal')

    const callGuideRes = (await (
      await fetch(server.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: GUIDE_TOOL, arguments: { topic: 'terminals' } },
        }),
      })
    ).json()) as { result: CallToolResult }
    expect(callGuideRes.result.isError).toBe(true)
    expect(texts(callGuideRes.result)).toBe('No Kettu guide topics are currently enabled.')
  })

  it('单独关闭内置 Skill 或单工具时，同步裁剪 read_kettu_guide 主题、跨主题指引与 memoryAccessFor', async () => {
    const disabledTools = ['terminal_run', 'remember', 'update_memory', 'forget_memory']
    const disabledBuiltinSkills = ['kettu-terminals', 'kettu-artifacts']
    const deps = {
      log: () => {},
      plan: {},
      sessions: {},
      memory: { service: { enabled: true } },
      builtinFilter: () => ({ disabledTools }),
      disabledBuiltinSkills: () => disabledBuiltinSkills,
    } as unknown as ArtifactServiceDeps
    const service = new ArtifactService(deps)
    services.push(service)
    await service.start()

    // 1. 单独关闭 kettu-terminals / kettu-artifacts 后，非目录 Agent 的 read_kettu_guide 与引导段同步隐藏对应主题
    const { tools } = await rpc<{ tools: Tool[] }>(service, 'tools/list', {})
    const guide = tools.find((tool) => tool.name === GUIDE_TOOL)!
    const enumTopics = (guide.inputSchema.properties as { topic: { enum: string[] } }).topic.enum
    expect(enumTopics).not.toContain('terminals')
    expect(enumTopics).not.toContain('artifacts')
    expect(enumTopics).not.toContain('files')
    expect(enumTopics).not.toContain('canvas')
    expect(enumTopics).not.toContain('runtime')
    expect(enumTopics).not.toContain('browser')

    const nonSkillGuide = service.guidePrompt(false, 'all', false, true)
    expect(nonSkillGuide).not.toContain('terminals')
    expect(nonSkillGuide).not.toContain('(artifacts)')

    // 2. 旧浏览器主题不可用，MCP instructions 不再提及 terminal_run 或已关主题
    const browserGuide = await rpc<CallToolResult>(service, 'tools/call', {
      name: GUIDE_TOOL,
      arguments: { topic: 'browser' },
    })
    expect(texts(browserGuide)).not.toContain('terminal the user sees')
    expect(texts(browserGuide)).not.toContain('topic `terminals`')

    const init = await rpc<{ instructions?: string }>(service, 'initialize', INITIALIZE)
    expect(init.instructions).not.toContain('terminal_run')
    expect(init.instructions).not.toContain('Topic terminals.')
    expect(init.instructions).not.toContain('Topic artifacts;')

    // 3. 记忆仅关闭写工具时仍保留只读工具集，不误判为整组关闭
    expect(service.isMemoryGroupDisabled()).toBe(false)
    expect(service.memoryAccessFor()).toEqual({
      read: true,
      list: true,
      write: false,
      update: false,
      forget: false,
    })
  })
})
