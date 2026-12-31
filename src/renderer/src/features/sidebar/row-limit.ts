import { useLayoutEffect, useMemo, useState } from 'react'
import { sessionBackgroundWorkState, type SessionSummary } from '@shared/agent-host'
import { isQuotaLimitLastTurn } from '@shared/at-limit'
import { isProjectPinned } from '@shared/session-pin'
import { limitSidebarRows, rowInSight } from '@shared/sidebar-drafts'
import { SIDEBAR_ROWS_SHOWN } from '@shared/sidebar-reveal'
import { sessionNodeStatusFlags, sidebarRowStatusFlags } from '@shared/sidebar-view'
import { allTaskStepSessionIds } from '@shared/workflow-step-rows'
import { clockTime, useClock } from '@renderer/lib/use-now'
import { rowUpdatedAt, type SessionNode, type SidebarRow } from '@renderer/stores/sessions'
import type { SessionState, StatusGroup } from '@renderer/stores/sidebar-display'
import { showAllRows, useViewStore } from '@renderer/stores/view'
import { setAllGroupsCollapsed } from './sidebar-group-actions'

const DAY = 86_400_000

function background(summary: SessionSummary, states: Set<SessionState>, warm: ReadonlySet<string>) {
  if (summary.archivedAt != null) return
  if (warm.has(summary.id)) states.add('warm')
  const work = sessionBackgroundWorkState(summary)
  if (work === 'running' || summary.workPending) states.add('running')
  if (work === 'scheduled') states.add('scheduled')
  const turn = summary.lastTurn
  if (
    (summary.status === 'ready' || summary.status === 'closed') &&
    isQuotaLimitLastTurn(turn) &&
    typeof turn.continuesAt === 'number' &&
    Number.isFinite(turn.continuesAt)
  )
    states.add('quota')
}

function nodeBackground(node: SessionNode, states: Set<SessionState>, warm: ReadonlySet<string>) {
  background(node.summary, states, warm)
  for (const agent of node.subagents) background(agent, states, warm)
  for (const side of node.sides ?? []) background(side, states, warm)
  for (const child of node.children) nodeBackground(child, states, warm)
}

function rowStates(row: SidebarRow, warm: ReadonlySet<string>): Set<SessionState> {
  const states = new Set<SessionState>()
  const flags = sidebarRowStatusFlags(row)
  if (flags.waiting) states.add('waiting')
  if (flags.running || flags.starting) states.add('running')
  if (flags.unread) states.add('unread')
  if (row.kind === 'session') nodeBackground(row.node, states, warm)
  else if (row.kind === 'task') {
    if (row.task.status === 'running' && !flags.waiting) states.add('running')
    if (row.origin) nodeBackground(row.origin, states, warm)
  } else {
    for (const node of row.nodes) {
      if (sessionNodeStatusFlags(node).unread) states.add('unread')
      nodeBackground(node, states, warm)
    }
  }
  return states
}

/** A row with several signals belongs to its first matching group. Idle is the fallback only. */
export function rowGroup(
  row: SidebarRow,
  groups: readonly StatusGroup[],
  warm: ReadonlySet<string>,
): StatusGroup {
  const states = rowStates(row, warm)
  if (!states.size) states.add('other')
  return groups.find((group) => group.states.some((state) => states.has(state)))!
}

export function containsSession(row: SidebarRow, id: string): boolean {
  const matches = (node: SessionNode) =>
    node.summary.id === id || node.children.some((child) => child.summary.id === id)
  if (row.kind === 'session') return matches(row.node)
  if (row.kind === 'bot-work') return row.nodes.some(matches)
  return (
    row.id === id ||
    !!(row.origin && matches(row.origin)) ||
    allTaskStepSessionIds(row.task).includes(id)
  )
}

export const FLAT_STATUS_SCOPE = 'flat'

export function statusSectionKey(scope: string, status: StatusGroup): string {
  return `status:${status.id}:${scope}`
}

/** Only the rendered groups know which status contains a task, child, or folded Bot row. */
export function useRevealSection(key: string, rows: readonly SidebarRow[], enabled = true) {
  const reveal = useViewStore((s) => (enabled ? s.sidebarReveal : null))
  const request = useMemo(
    () => (reveal && rows.some((row) => containsSession(row, reveal.id)) ? reveal : null),
    [reveal, rows],
  )
  useLayoutEffect(() => {
    if (request) setAllGroupsCollapsed([key], false)
  }, [request, key])
}

export function useRowLimit(
  scope: string,
  rows: readonly SidebarRow[],
  drafted: ReadonlySet<string>,
  open: boolean,
  bypass: boolean,
  warm: ReadonlySet<string>,
) {
  const days = useViewStore((s) => s.sidebarFoldDays)
  const all = useViewStore((s) => !!s.allRowsShown[scope])
  // A custom group label never changes which sessions are protected from folding.
  const candidates = useMemo(() => {
    if (bypass) return []
    return rows.filter(
      (row) =>
        !(row.kind === 'task' && isProjectPinned(row.task)) &&
        !rowInSight(row, null, drafted) &&
        !rowStates(row, warm).size,
    )
  }, [rows, drafted, bypass, warm])
  const recentCount = useClock((now) => {
    if (!days) return 0
    const cutoff = now - days * DAY
    let count = 0
    for (const row of candidates) if (rowUpdatedAt(row) > cutoff) count++
    return count
  })
  const folded = useMemo(() => {
    if (!candidates.length) return []
    const eligible = new Set(candidates)
    const limited = limitSidebarRows(rows, false, (row) => !eligible.has(row))
    const first = limited.hidden ? new Set(limited.rows) : null
    const cutoff = days && recentCount < candidates.length ? clockTime() - days * DAY : null
    return candidates.filter(
      (row) => (first && !first.has(row)) || (cutoff !== null && rowUpdatedAt(row) <= cutoff),
    )
  }, [rows, candidates, days, recentCount])
  const shownId = useViewStore((s) => {
    const id =
      s.main.kind === 'session' ? s.main.sessionId : s.main.kind === 'task' ? s.main.taskId : null
    return open && id && folded.some((row) => containsSession(row, id)) ? id : null
  })
  const reveal = useViewStore((s) =>
    shownId && s.sidebarReveal?.id === shownId ? s.sidebarReveal : null,
  )
  const [page, setPage] = useState({ days, count: 0, hiddenId: null as string | null, reveal })
  if (page.days !== days || ((bypass || !open) && (page.count || page.hiddenId))) {
    setPage({ days, count: 0, hiddenId: null, reveal })
  } else if (page.hiddenId && (page.hiddenId !== shownId || (reveal && page.reveal !== reveal))) {
    setPage({ ...page, hiddenId: null })
  }
  const count = all ? folded.length : page.count
  const front = useMemo(
    () =>
      shownId && page.hiddenId !== shownId
        ? folded.findIndex((row) => containsSession(row, shownId))
        : -1,
    [folded, shownId, page.hiddenId],
  )
  const { visible, pastLimit, hidden } = useMemo(() => {
    if (count >= folded.length) return { visible: rows, pastLimit: undefined, hidden: 0 }
    // Both arrays follow the chosen sort. Skip old rows without disturbing protected rows
    // interleaved with them, or allocating a second collection for the entire history.
    const visible: SidebarRow[] = []
    const pastLimit = new Set<SidebarRow>()
    let index = 0
    let hidden = 0
    for (const row of rows) {
      if (row === folded[index]) {
        const at = index++
        if (at >= count && at !== front) {
          hidden++
          continue
        }
      }
      visible.push(row)
      if (hidden) pastLimit.add(row)
    }
    return { visible, pastLimit, hidden }
  }, [rows, folded, count, front])
  const next =
    count + SIDEBAR_ROWS_SHOWN + (front >= count && front < count + SIDEBAR_ROWS_SHOWN ? 1 : 0)
  return {
    visible,
    pastLimit,
    hidden,
    expanded: count > 0 && folded.length > 0,
    more: () => setPage({ ...page, count: next }),
    collapse: () => {
      if (all) showAllRows(scope, false)
      setPage({ days, count: 0, hiddenId: shownId, reveal })
    },
  }
}
