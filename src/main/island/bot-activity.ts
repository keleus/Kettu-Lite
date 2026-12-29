import type { SessionSummary } from '@shared/agent-host'
import {
  activeSubagentCount,
  isGroupRunning,
  listed,
  needsYou,
  waitsForBackground,
} from '@shared/session-groups'

export function isBotSession(summary: SessionSummary): boolean {
  return summary.origin === 'bot_main' || summary.origin === 'bot_work'
}

/** Match the island's running and background groups without exposing a Bot session. */
export function botIsRunning(
  summary: SessionSummary,
  subagentCounts: ReadonlyMap<string, number>,
): boolean {
  if (!listed(summary) || needsYou(summary)) return false
  const count = activeSubagentCount(summary, subagentCounts.get(summary.id) ?? 0)
  return (
    summary.status === 'starting' ||
    isGroupRunning(summary, count) ||
    waitsForBackground(summary, count)
  )
}
