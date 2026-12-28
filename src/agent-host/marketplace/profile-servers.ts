// Optional, host-local servers. Their configuration and keys never enter the synced Marketplace.
import { isAbsolute } from 'node:path'
import { isAgentId } from '@shared/agents'
import { MARKET_NAME, type MarketServer } from '@shared/marketplace'
import { MAX_MCP_PROJECTS, MAX_TOOLS_OFF } from '@shared/mcp-insight'
import { LITE_SERVER_PREFIX } from '@shared/lite'
import { mcpFingerprint } from '@shared/mcp-fingerprint'
import { SERVICE_NAME } from '../service-name'
import { configuredMcp, object } from './mcp-config'
import { endpointOf, type MarketKeys } from './servers'

const fields = new Set([
  'command',
  'args',
  'env',
  'url',
  'headers',
  'type',
  'transport',
  'enabled',
  'disabled',
  'agents',
  'projects',
  'toolsOff',
])

function fail(): never {
  throw new Error('Invalid local MCP server configuration')
}

function strings(value: unknown, max: number): string[] {
  if (
    !Array.isArray(value) ||
    value.length > max ||
    !value.every((item) => typeof item === 'string' && item.trim() && !item.includes('\0'))
  )
    fail()
  return value
}

export interface ProfileServers {
  servers: MarketServer[]
  keys: MarketKeys
}

export function parseProfileServers(text: string): ProfileServers {
  const config = object(JSON.parse(text))
  const entries = object(config?.mcpServers)
  if (!config || !entries || Object.keys(config).length !== 1 || Object.keys(entries).length > 1000)
    fail()
  const servers: MarketServer[] = []
  const keys = new Map<string, Map<string, string>>()
  for (const [name, raw] of Object.entries(entries)) {
    const item = object(raw)
    if (
      !item ||
      !MARKET_NAME.test(name) ||
      name === SERVICE_NAME ||
      Object.keys(item).some((key) => !fields.has(key))
    )
      fail()
    for (const key of ['enabled', 'disabled']) {
      if (item[key] !== undefined && typeof item[key] !== 'boolean') fail()
    }
    if (item.disabled === true || item.enabled === false) continue
    const stdio = typeof item.command === 'string'
    if (
      stdio === (typeof item.url === 'string') ||
      (stdio
        ? 'url' in item || 'headers' in item
        : 'command' in item || 'args' in item || 'env' in item)
    )
      fail()
    for (const type of [item.type, item.transport]) {
      if (
        type !== undefined &&
        (stdio
          ? type !== 'stdio'
          : typeof type !== 'string' || !['http', 'sse', 'streamable-http'].includes(type))
      )
        fail()
    }
    const parsed = configuredMcp(name, item, { path: 'mcp.json' })
    if (!parsed) fail()
    const agents = item.agents === undefined ? 'all' : item.agents
    if (agents !== 'all' && !(Array.isArray(agents) && agents.every(isAgentId))) fail()
    const paths = item.projects === undefined ? undefined : strings(item.projects, MAX_MCP_PROJECTS)
    if (paths && !paths.every(isAbsolute)) fail()
    const toolsOff = item.toolsOff === undefined ? undefined : strings(item.toolsOff, MAX_TOOLS_OFF)
    const id = LITE_SERVER_PREFIX + name
    servers.push({
      id,
      name,
      title: name,
      source: 'manual',
      version: null,
      spec: parsed.spec,
      agents,
      on: true,
      terminal: false,
      ...(paths && { projects: { mode: 'only', paths } }),
      ...(toolsOff && { toolsOff }),
    })
    if (Object.keys(parsed.secrets).length) keys.set(id, new Map(Object.entries(parsed.secrets)))
  }
  return { servers, keys }
}

/** Keep the user's Marketplace rules, including switches on a duplicate under another name. */
export function withProfileServers(
  library: MarketServer[],
  extra: readonly MarketServer[],
): MarketServer[] {
  if (!extra.length) return library
  const names = new Set(library.map((server) => server.name))
  const endpoints = new Set(library.map((server) => mcpFingerprint(endpointOf(server.spec))))
  return [
    ...library,
    ...extra.filter(
      (server) =>
        !names.has(server.name) && !endpoints.has(mcpFingerprint(endpointOf(server.spec))),
    ),
  ]
}
