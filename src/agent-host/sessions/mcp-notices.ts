// Surface connection failures in the thread without changing the next agent prompt.

import { harnessOf } from '@shared/agents'
import type { StopReason } from '@shared/thread'
import type { McpProblem } from '../host/mcp-problems'
import { t } from '../i18n'
import type { SessionManagerDeps } from './deps'
import type { Live } from './live'

export interface McpNotice {
  severity: 'warning'
  title: string
  description: string
}

const NAMES_SHOWN = 8

function problemNotice(problem: McpProblem, agent: string): McpNotice {
  const { server, why } = problem
  switch (why) {
    case 'held': {
      const { tools } = problem
      const more = tools.length > NAMES_SHOWN ? ', …' : ''
      const names = tools.slice(0, NAMES_SHOWN).join(', ') + more
      return {
        severity: 'warning',
        title: t('notice.mcp.held.title', { server, count: tools.length }),
        description: t('notice.mcp.held.description', { names }),
      }
    }
    case 'copy':
      return {
        severity: 'warning',
        title: t('notice.mcp.copy.title', { agent, server }),
        description: t('notice.mcp.copy.description', {
          agent,
          server,
          names: problem.names.join(', '),
        }),
      }
    case 'failed':
      return {
        severity: 'warning',
        title: t('notice.mcp.failed', { server }),
        description: problem.reason,
      }
    case 'key':
    case 'sign-in':
      return {
        severity: 'warning',
        title: t('notice.mcp.missing', { server }),
        description: t(why === 'key' ? 'notice.mcp.key' : 'notice.mcp.signIn'),
      }
  }
}

const problemKey = (problem: McpProblem): string =>
  JSON.stringify([
    problem.server,
    problem.why,
    problem.why === 'held' ? [...problem.tools].sort() : null,
    problem.why === 'copy' ? [...problem.names].sort() : null,
  ])

/** The notices the thread lacks as a turn starts, with `stopReason` null, or ends. */
export function mcpNotices(
  live: Live,
  stopReason: StopReason | null,
  deps: Pick<SessionManagerDeps, 'mcp' | 'agents' | 'diagnostics'>,
  options?: { fellBackToStdio?: boolean },
): McpNotice[] {
  const out: McpNotice[] = []
  // Pi says itself which servers it did not reach.
  const saysFailed = harnessOf(live.record.agentId) === 'pi'
  for (const problem of deps.mcp?.problems?.(live.id) ?? []) {
    if (problem.why === 'failed' && saysFailed) continue
    if (problem.why === 'held') {
      const { serverId, batch } = problem
      const seen = live.record.heldMcpNotices
      if (seen && Object.hasOwn(seen, serverId) && seen[serverId] === batch) continue
      live.record.heldMcpNotices = { ...seen, [serverId]: batch }
    } else {
      const key = problemKey(problem)
      if (live.mcpNoticed.has(key)) continue
      live.mcpNoticed.add(key)
    }
    out.push(problemNotice(problem, deps.agents.name(live.record.agentId)))
  }
  const workflowFallback = workflowFallbackNotice(live, stopReason, deps, options?.fellBackToStdio)
  if (workflowFallback) return [...out, workflowFallback]
  const blocked = agyBlockedNotice(live, stopReason, deps)
  return blocked ? [...out, blocked] : out
}

const WORKFLOW_MCP_FALLBACK_KEY = 'kettu-workflow-mcp-fallback'

/**
 * Surfaces a clear notice when a workflow step session completed a turn without connecting to
 * Kettu HTTP MCP and triggered the stdio bridge fallback for future opens.
 */
function workflowFallbackNotice(
  live: Live,
  stopReason: StopReason | null,
  deps: Pick<SessionManagerDeps, 'agents'>,
  fellBackToStdio: boolean | undefined,
): McpNotice | null {
  if (!fellBackToStdio) return null
  if (stopReason !== 'end_turn' && stopReason !== 'max_tokens') return null
  if (live.record.origin !== 'task' || live.stepStructuredReport) return null
  if (live.mcpNoticed.has(WORKFLOW_MCP_FALLBACK_KEY)) return null
  live.mcpNoticed.add(WORKFLOW_MCP_FALLBACK_KEY)
  const agent = deps.agents.name(live.record.agentId)
  return {
    severity: 'warning',
    title: t('notice.mcp.workflowFallback.title', { agent }),
    description: t('notice.mcp.workflowFallback.description', { agent }),
  }
}

/**
 * A one-time warning when Google Antigravity completes a turn without ever connecting to the local
 * Kettu HTTP MCP server it was handed (e.g. when Google Workspace Admin Controls silently disable
 * MCP servers for the signed-in account).
 */
function agyBlockedNotice(
  live: Live,
  stopReason: StopReason | null,
  deps: Pick<SessionManagerDeps, 'mcp' | 'agents' | 'diagnostics'>,
): McpNotice | null {
  if (stopReason !== 'end_turn' && stopReason !== 'max_tokens') return null
  const { agentId } = live.record
  if (harnessOf(agentId) !== 'antigravity') return null
  if (live.agyMcpNoticeAgentId === agentId) return null
  if (deps.mcp?.hasConnected?.(live.id) !== false) return null
  live.agyMcpNoticeAgentId = agentId
  const agent = deps.agents.name(agentId)
  deps.diagnostics.log(
    'warn',
    `Session ${live.id} (${agentId}): Antigravity completed a turn without connecting to Kettu HTTP MCP`,
  )
  return {
    severity: 'warning',
    title: t('antigravity.mcpBlocked.title', { agent }),
    description: t('antigravity.mcpBlocked.description', { agent }),
  }
}
