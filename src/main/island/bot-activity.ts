import type { SessionSummary } from '@shared/agent-host'
import {
  activeSubagentCount,
  isGroupRunning,
  listed,
  needsYou,
  waitsForBackground,
} from '@shared/session-groups'

/** Older hosts lack botDescendant. Resolve their parent links within the same host only. */
export function isBotSession(
  summary: SessionSummary,
  sessions: ReadonlyMap<string, SessionSummary>,
): boolean {
  let current: SessionSummary | undefined = summary
  let seen: Set<string> | undefined
  while (current) {
    if (
      current.origin === 'bot_main' ||
      current.origin === 'bot_work' ||
      current.bot ||
      current.botDescendant
    )
      return true
    if (!current.parentId) break
    seen ??= new Set()
    if (seen.has(current.id)) break
    seen.add(current.id)
    current = sessions.get(current.parentId)
  }
  return false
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
