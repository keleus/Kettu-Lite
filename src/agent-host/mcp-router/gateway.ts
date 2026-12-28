// The transport may be shared by a folder. Discovery and calls belong to one session.
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import { mapLimit } from '../map-limit'
import type { MarketServer } from '@shared/marketplace'
import {
  described,
  findTools,
  GATEWAY_TOOL,
  withArguments,
  withTextFallback,
} from '../tool-gateway'
import type { McpRouter, RouterCaller } from './router'

interface Dependencies {
  libraryServer?(id: string): MarketServer | null
  router?: Pick<McpRouter, 'tools' | 'call'>
  log(level: 'warn', message: string): void
}

interface Assignment {
  names: Map<string, string | undefined>
  allowed?: (server: MarketServer) => boolean
}

interface Route {
  name: string
  server: MarketServer
}

const message = (text: string, failed = false): CallToolResult => ({
  content: [{ type: 'text', text }],
  ...(failed ? { isError: true } : {}),
})

/** Every attach replaces the servers granted to just that session. */
export class GatewayRoutes {
  private readonly bySession = new Map<string, Assignment>()

  private readonly refreshers = new Map<string, () => void>()

  watch(id: string, refresh: () => void): void {
    this.refreshers.set(id, refresh)
  }

  refresh(): void {
    for (const [id, refresh] of this.refreshers) {
      // Invalidate even in-flight lookups before resolving the new list.
      this.bySession.delete(id)
      refresh()
    }
  }

  get active(): boolean {
    return this.bySession.size > 0
  }

  reset(): void {
    this.refreshers.clear()
    this.bySession.clear()
  }

  clear(sessionId: string): boolean {
    this.refreshers.delete(sessionId)
    return this.bySession.delete(sessionId)
  }

  add(
    sessionId: string,
    ids: readonly string[],
    aliases?: ReadonlyMap<string, string>,
    allowed?: (server: MarketServer) => boolean,
  ): void {
    if (!ids.length) return
    const routes = this.bySession.get(sessionId) ?? { names: new Map(), allowed }
    for (const id of ids) routes.names.set(id, aliases?.get(id))
    this.bySession.set(sessionId, routes)
  }

  forCaller(deps: Dependencies, caller: RouterCaller, sessionId: string): SessionGateway {
    const routes = this.bySession.get(sessionId)
    const resolve = (id: string): MarketServer | null => {
      if (!routes || routes !== this.bySession.get(sessionId) || !routes.names.has(id)) return null
      const server = deps.libraryServer?.(id)
      return server && server.on !== false && routes.allowed?.(server) !== false ? server : null
    }
    const current = (): Route[] => {
      if (!routes || routes !== this.bySession.get(sessionId)) return []
      const result: Route[] = []
      for (const [id, name] of routes.names) {
        const server = resolve(id)
        if (server) {
          result.push({ name: name ?? server.name, server })
        }
      }
      return result
    }
    return new SessionGateway(
      deps,
      {
        key: caller.sessionId === null ? caller.key + ':' + sessionId : caller.key,
        sessionId,
        folder: caller.folder,
        servers: new Set(routes?.names.keys()),
      },
      current,
      resolve,
    )
  }
}

class SessionGateway {
  constructor(
    private readonly deps: Dependencies,
    private readonly caller: RouterCaller,
    private readonly current: () => Route[],
    private readonly resolve: (id: string) => MarketServer | null,
  ) {}

  private missing(name: string): CallToolResult {
    return message(
      name +
        ' is not an MCP server behind ' +
        GATEWAY_TOOL +
        '. Its servers: ' +
        this.current()
          .map((item) => item.name)
          .join(', ') +
        '.',
      true,
    )
  }

  private async tools(route: Route): Promise<Tool[]> {
    const server = this.resolve(route.server.id)
    if (!server) return []
    const tools = (await this.deps.router?.tools(server, this.caller)) ?? []
    // The server may have been turned off or the session detached during discovery.
    const live = this.resolve(server.id)
    if (!live) return []
    return tools.filter((tool) => !live.toolsOff?.includes(tool.name))
  }

  async find(input: unknown, builtins: readonly Tool[]): Promise<CallToolResult> {
    const { query, server } = (input ?? {}) as { query?: unknown; server?: unknown }
    if (typeof query !== 'string' || (server !== undefined && typeof server !== 'string')) {
      return message('Use a string query and an optional server name.', true)
    }
    const routes = this.current().filter((item) => server === undefined || item.name === server)
    if (server !== undefined && !routes.length) return this.missing(server)
    if (!query.trim() && server === undefined) {
      // Listing names must not start servers or contact their endpoints.
      return message(
        'MCP servers: ' +
          (routes.map((item) => item.name).join(', ') || 'none') +
          '.\nKettu tools: ' +
          (builtins.map((tool) => tool.name).join(', ') || 'none') +
          '.',
      )
    }
    // A broad search must not launch every unknown command at once.
    const lists = await mapLimit(routes, 6, async (route) => {
      try {
        return (await this.tools(route)).map((tool) => ({ server: route.name, tool }))
      } catch {
        this.deps.log('warn', 'Could not list MCP tools for ' + route.name)
        return []
      }
    })
    if (!query.trim()) {
      return message(
        String(server) +
          ': ' +
          (lists
            .flat()
            .map(({ tool }) => tool.name)
            .join(', ') || 'no tools'),
      )
    }
    return findTools(query, [
      ...(server === undefined ? builtins.map((tool) => ({ server: null, tool })) : []),
      ...lists.flat(),
    ])
  }

  async call(call: {
    server: string
    tool: string
    arguments?: Record<string, unknown>
  }): Promise<CallToolResult> {
    const router = this.deps.router
    const route = this.current().find((item) => item.name === call.server)
    if (!router || !route) return this.missing(call.server)
    let tools: Tool[]
    try {
      tools = await this.tools(route)
    } catch {
      return message(route.name + ' could not list its tools.', true)
    }
    const tool = tools.find((item) => item.name === call.tool)
    if (!tool)
      return message(
        route.name +
          ' has no tool ' +
          call.tool +
          '. Its tools: ' +
          tools.map((item) => item.name).join(', ') +
          '.',
        true,
      )
    const server = this.resolve(route.server.id)
    if (!server || server.toolsOff?.includes(call.tool)) return this.missing(call.server)
    if (call.arguments === undefined) return described(tool, route.name)
    try {
      const result = withTextFallback(
        await router.call(server, this.caller, tool.name, call.arguments),
      )
      return result.isError ? withArguments(result, tool) : result
    } catch (error) {
      return withArguments(message((error as Error).message, true), tool)
    }
  }
}
