import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentInboxItem } from '@shared/agent-inbox'
import { showsFailure, type SessionSummary } from '@shared/agent-host'
import type { BotView } from '@shared/bots'
import { getProjectOwnershipIndex } from '@shared/project-ownership'
import { formatCjkBoundaries } from '@shared/format-cjk'
import { FAILED_RUN_STATUSES, isActiveRun, type RoutineView } from '@shared/routines'
import type { AgentId } from '@shared/thread'
import type { TaskSummary } from '@shared/workflow'
import type { InboxRequestItem } from '@renderer/features/inbox/requests-model'
import {
  useInboxBadge,
  useInboxSenders,
  type InboxSenderRow,
} from '@renderer/features/inbox/senders-model'
import {
  optimisticallyClearedSessions,
  useInboxRequestsStore,
} from '@renderer/features/inbox/use-requests'
import { useShownRoutines } from '@renderer/features/routines/window-routines'
import { projectNameHints } from '@renderer/features/session/project-names'
import {
  type ActivityItem,
  type ActivitySession,
  type ActivityTask,
} from '@renderer/features/sidebar/activity-sessions'
import {
  useActivityCounts,
  useActivitySessions,
} from '@renderer/features/sidebar/use-activity-sessions'
import { routineHost, routineKey } from '@renderer/lib/host'
import { hostOfPath, hostPath } from '@renderer/lib/host-paths'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { useBotsStore } from '@renderer/stores/bots'
import { isAway, shownHosts, useOtherHosts } from '@renderer/stores/hosts'
import { isProjectArchived, useProjectsStore } from '@renderer/stores/projects'
import {
  activeOverviewTree,
  hostOfSession,
  sessionTitle,
  useSessionsStore,
  type SessionNode,
} from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import { useTasksStore } from '@renderer/stores/tasks'
import { useViewStore } from '@renderer/stores/view'
import { rowStatus } from '@renderer/features/sidebar/row-status'

export type OverviewWorkKind = 'flow' | 'chat' | 'bot' | 'time'
export type OverviewWorkState = 'wait' | 'cut' | 'run' | 'done'

export const NO_PROJECT_GROUP_KEY = '__no_project__'

const STATE_RANK: Record<OverviewWorkState, number> = {
  wait: 0,
  cut: 1,
  run: 2,
  done: 3,
}

export interface OverviewSubsession {
  id: string
  title: string
  agentId: AgentId
  hostId: string | null
  state: OverviewWorkState
  updatedAt: number
  summary: SessionSummary
}

export interface OverviewWorkItem {
  key: string
  id: string
  kind: OverviewWorkKind
  state: OverviewWorkState
  unread: boolean
  title: string
  projectKey: string
  projectName: string | null
  hostId: string | null
  updatedAt: number
  agentId: AgentId | null
  bot: BotView | null
  botName: string | null
  /** Plan step progress (sessions) or completed/total steps (workflows). */
  stepProgress: { done: number; total: number } | null
  /** Non-archived child subsessions attached to a top-level session row. */
  subsessions: OverviewSubsession[]
  /** Whether this item can be stopped right now (running/waiting session or running workflow). */
  canStop: boolean
  /** Whether this item can be archived right now (ended workflow or non-running session). */
  canArchive: boolean
  /** Backing source records (only one family populated). */
  activityTask?: ActivityTask
  activitySession?: ActivitySession
  routine?: RoutineView
  failedInboxItem?: AgentInboxItem | null
  /** Related Inbox sender row when this item also has an open Inbox thread. */
  inboxSender?: InboxSenderRow | null
}

export interface OverviewAwaySummaryItem {
  id: string
  messageId: string
  title: string
  detail: string
  unread: boolean
  senderKey: string
  createdAt: number
}

export interface OverviewAwayCardModel {
  since: number
  waitingCount: number
  waitingKey: string | undefined
  waitingPreview: string
  done: number
  failed: number
  summaries: OverviewAwaySummaryItem[]
  batchIds: string[]
}

export interface OverviewModel {
  /** All active (non-idle) work items across visible hosts. */
  activeItems: OverviewWorkItem[]
  /** True when more than one host is visible so computer names appear on wide rows. */
  showHost: boolean
  /** Total active items waiting for user input/decision. */
  waitingItems: OverviewWorkItem[]
}

function pathLeaf(path: string | null | undefined): string | null {
  if (!path) return null
  const clean = hostPath(path).replace(/[\\/]+$/, '')
  if (!clean) return null
  const slash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  return slash >= 0 ? clean.slice(slash + 1) || null : clean
}

function classifySubsessionState(summary: SessionSummary): OverviewWorkState {
  if (
    summary.status === 'awaiting_permission' ||
    summary.attention === 'permission' ||
    summary.permissionCount > 0 ||
    summary.folderAsk
  ) {
    return 'wait'
  }
  if (summary.interrupted != null || showsFailure(summary)) return 'cut'
  if (summary.status === 'running' || summary.status === 'starting') return 'run'
  return 'done'
}

function collectSubsessions(node: SessionNode): OverviewSubsession[] {
  const out: OverviewSubsession[] = []
  for (const child of node.children) {
    if (child.summary.archivedAt != null) continue
    out.push({
      id: child.summary.id,
      title: sessionTitle(child.summary),
      agentId: child.summary.agentId,
      hostId: hostOfSession(child.summary),
      state: classifySubsessionState(child.summary),
      updatedAt: child.summary.updatedAt,
      summary: child.summary,
    })
  }
  return out
}

function mapTaskToWorkItem(
  item: ActivityTask,
  projectKey: string,
  projectName: string | null,
  inboxSender: InboxSenderRow | null,
): OverviewWorkItem {
  const { task } = item
  const cancelled = task.status === 'cancelled'
  const hasInboxWait = Boolean(inboxSender?.hasHandOff && !inboxSender.isMuted)
  let state: OverviewWorkState
  if (cancelled) {
    state = 'cut'
  } else if (item.bucket === 'waiting' || hasInboxWait) {
    state = 'wait'
  } else if (item.bucket === 'interrupted') {
    state = 'cut'
  } else if (item.bucket === 'running' || item.bucket === 'background') {
    state = 'run'
  } else {
    state = 'done'
  }

  const doneSteps = task.steps.filter((s) => s.state === 'done').length
  const totalSteps = task.steps.length
  const live = task.status === 'running'

  return {
    key: `task:${task.id}`,
    id: task.id,
    kind: 'flow',
    state,
    unread: task.unread && state === 'done',
    title: task.title,
    projectKey,
    projectName,
    hostId: item.hostId,
    updatedAt: item.updatedAt,
    agentId: task.agents[0] ?? null,
    bot: null,
    botName: null,
    stepProgress: totalSteps > 0 ? { done: doneSteps, total: totalSteps } : null,
    subsessions: [],
    canStop: live,
    canArchive: !live && task.archivedAt === null,
    activityTask: item,
    inboxSender,
  }
}

function mapSessionToWorkItem(
  item: ActivitySession,
  projectKey: string,
  projectName: string | null,
  bot: BotView | null,
  inboxSender: InboxSenderRow | null,
  clearedSessionIds?: ReadonlySet<string>,
): OverviewWorkItem {
  const { node } = item
  const { summary } = node
  const subsessions = collectSubsessions(node).map((sub) =>
    sub.state === 'wait' && clearedSessionIds?.has(sub.id)
      ? { ...sub, state: 'run' as const }
      : sub,
  )
  const subWaiting = subsessions.some((sub) => sub.state === 'wait')
  const hasInboxWait = Boolean(inboxSender?.hasHandOff && !inboxSender.isMuted)
  const ownWaiting = item.bucket === 'waiting' && !clearedSessionIds?.has(summary.id)

  let state: OverviewWorkState
  if (ownWaiting || subWaiting || hasInboxWait) {
    state = 'wait'
  } else if (item.bucket === 'interrupted' || showsFailure(summary)) {
    state = 'cut'
  } else if (
    item.bucket === 'running' ||
    item.bucket === 'background' ||
    item.bucket === 'waiting'
  ) {
    state = 'run'
  } else {
    state = 'done'
  }

  const isBot = item.botRole !== null
  const plan = summary.plan
  const stepProgress = plan && plan.total > 0 ? { done: plan.done, total: plan.total } : null
  const isLive = state === 'run' || state === 'wait'
  const isReadOnlyBotWork = summary.origin === 'bot_work'

  return {
    key: `session:${summary.id}`,
    id: summary.id,
    kind: isBot ? 'bot' : 'chat',
    state,
    unread:
      state === 'done' &&
      (summary.attention === 'unread' ||
        Boolean(inboxSender?.isUnread) ||
        subsessions.some((sub) => sub.summary.attention === 'unread')),
    title: sessionTitle(summary),
    projectKey,
    projectName,
    hostId: item.hostId,
    updatedAt: item.updatedAt,
    agentId: summary.agentId,
    bot,
    botName: item.botName ?? bot?.name ?? null,
    stepProgress,
    subsessions,
    canStop:
      isLive &&
      !isReadOnlyBotWork &&
      (item.status.running || item.status.starting || state === 'wait'),
    canArchive: !isLive && summary.origin !== 'bot_main',
    activitySession: item,
    inboxSender,
  }
}

function mapRoutineToWorkItem(
  routine: RoutineView,
  hostId: string | null,
  projectKey: string,
  projectName: string | null,
  bot: BotView | null,
  failedInboxItem: AgentInboxItem | null,
  inboxSender: InboxSenderRow | null,
): OverviewWorkItem | null {
  const active = routine.activeRun
  const last = routine.lastRun
  const hasOpenFail = failedInboxItem !== null && failedInboxItem.status === 'open'
  const lastFailed = last !== null && FAILED_RUN_STATUSES.includes(last.status)
  const hasUnseenFailure = routine.unseen.failed > 0 || (lastFailed && !last.seen) || hasOpenFail
  const hasUnseenEnded = routine.unseen.ended > 0

  const hasInboxWait = Boolean(inboxSender?.hasHandOff && !inboxSender.isMuted)

  let state: OverviewWorkState | null = null
  if (active?.status === 'waiting' || hasOpenFail || hasInboxWait) {
    state = 'wait'
  } else if (hasUnseenFailure) {
    state = 'cut'
  } else if (active && isActiveRun(active.status)) {
    state = 'run'
  } else if (last?.status === 'interrupted' && !last.seen) {
    state = 'cut'
  } else if (hasUnseenEnded || (inboxSender && inboxSender.isUnread)) {
    state = 'done'
  }
  if (state === null) return null

  const updatedAt = Math.max(
    active?.startedAt ?? 0,
    last?.endedAt ?? last?.startedAt ?? 0,
    failedInboxItem?.updatedAt ?? 0,
    routine.updatedAt,
  )

  return {
    key: `routine:${routine.id}`,
    id: routine.id,
    kind: 'time',
    state,
    unread: state === 'done' && (hasUnseenEnded || Boolean(inboxSender?.isUnread)),
    title: routine.name,
    projectKey,
    projectName,
    hostId,
    updatedAt,
    agentId: routine.agentId,
    bot,
    botName: bot?.name ?? null,
    stepProgress: null,
    subsessions: [],
    canStop: false,
    canArchive: false,
    routine,
    failedInboxItem,
    inboxSender,
  }
}

export function rootSessionIdOf(
  sessionId: string,
  sessionsById: Readonly<Record<string, SessionSummary>>,
): string {
  let cur = sessionId
  const seen = new Set<string>()
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    const parentId = sessionsById[cur]?.parentId
    if (!parentId || !sessionsById[parentId]) break
    cur = parentId
  }
  return cur
}

export function buildTaskStepSessionMap(
  tasksById: Readonly<Record<string, TaskSummary>>,
): Map<string, string> {
  const map = new Map<string, string>()
  for (const task of Object.values(tasksById)) {
    if (task.archivedAt !== null) continue
    for (const step of task.steps) {
      if (step.sessionId) map.set(step.sessionId, task.id)
      for (const ref of step.roundSessions ?? []) {
        map.set(ref.sessionId, task.id)
      }
    }
  }
  return map
}

/**
 * Resolves the canonical Overview/Inbox deduplication key for an `InboxSenderRow`
 * (`task:<id>`, `routine:<id>`, `session:<rootId>`, or `inbox:<senderKey>`).
 */
export function canonicalWaitingKeyForSender(
  sender: InboxSenderRow,
  sessionsById: Readonly<Record<string, SessionSummary>>,
  taskIdByStepSession: ReadonlyMap<string, string>,
): string {
  if (sender.sender.kind === 'task') {
    return `task:${sender.task?.id ?? sender.sender.id}`
  }
  if (sender.sessionId) {
    const owningTaskId = taskIdByStepSession.get(sender.sessionId)
    if (owningTaskId) return `task:${owningTaskId}`
  }
  if (sender.sender.kind === 'routine') {
    return `routine:${sender.routine?.id ?? routineKey(sender.hostId, sender.sender.id)}`
  }
  if (sender.sender.kind === 'bot') {
    const mainSessionId = sender.bot?.mainSessionId ?? sender.sessionId
    if (mainSessionId && sessionsById[mainSessionId]) {
      return `session:${rootSessionIdOf(mainSessionId, sessionsById)}`
    }
    return `inbox:${sender.key}`
  }
  if (sender.sessionId && sessionsById[sender.sessionId]) {
    return `session:${rootSessionIdOf(sender.sessionId, sessionsById)}`
  }
  return `inbox:${sender.key}`
}

/**
 * Resolves the canonical Overview/Inbox deduplication key for a blocking `InboxRequestItem`.
 */
export function canonicalWaitingKeyForRequest(
  req: InboxRequestItem,
  sessionsById: Readonly<Record<string, SessionSummary>>,
  taskIdByStepSession: ReadonlyMap<string, string>,
): string {
  if (req.source === 'task') return `task:${req.task.id}`
  const owningTaskId = taskIdByStepSession.get(req.sessionId)
  if (owningTaskId) return `task:${owningTaskId}`
  const routineId = req.summary.routine?.routineId
  if (routineId) return `routine:${routineKey(req.hostId, routineId)}`
  return `session:${rootSessionIdOf(req.sessionId, sessionsById)}`
}

function indexSendersAndFailures(
  inboxSenders: readonly InboxSenderRow[],
  inboxById: Readonly<Record<string, AgentInboxItem>>,
  sessionsById: Readonly<Record<string, SessionSummary>>,
  taskIdByStepSession: ReadonlyMap<string, string>,
) {
  const senderBySession = new Map<string, InboxSenderRow>()
  const senderByTask = new Map<string, InboxSenderRow>()
  const senderByRoutine = new Map<string, InboxSenderRow>()
  const senderByBot = new Map<string, InboxSenderRow>()
  const putIfStronger = (map: Map<string, InboxSenderRow>, key: string, next: InboxSenderRow) => {
    const prev = map.get(key)
    if (!prev) {
      map.set(key, next)
      return
    }
    const prevWait = prev.hasHandOff && !prev.isMuted
    const nextWait = next.hasHandOff && !next.isMuted
    if (nextWait && !prevWait) {
      map.set(key, next)
    }
  }
  for (const sender of inboxSenders) {
    if (sender.task) {
      putIfStronger(senderByTask, sender.task.id, sender)
      continue
    }
    if (sender.routine) {
      putIfStronger(senderByRoutine, sender.routine.id, sender)
      continue
    }
    if (sender.sessionId) {
      const owningTaskId = taskIdByStepSession.get(sender.sessionId)
      if (owningTaskId) {
        putIfStronger(senderByTask, owningTaskId, sender)
      } else {
        const rootId = rootSessionIdOf(sender.sessionId, sessionsById)
        putIfStronger(senderBySession, rootId, sender)
      }
    }
    if (sender.sender.kind === 'bot' && sender.bot)
      putIfStronger(senderByBot, sender.bot.id, sender)
  }

  const failedInboxByRoutine = new Map<string, AgentInboxItem>()
  for (const msg of Object.values(inboxById)) {
    if (msg.kind !== 'failed' || !msg.routineId || msg.status !== 'open') continue
    const prev = failedInboxByRoutine.get(msg.routineId)
    if (!prev || msg.createdAt > prev.createdAt) failedInboxByRoutine.set(msg.routineId, msg)
  }

  return { senderBySession, senderByTask, senderByRoutine, senderByBot, failedInboxByRoutine }
}

export function useOverviewWaitingTargets() {
  const { waitingItems } = useOverviewModel(true)
  return useMemo(
    () =>
      waitingItems.map((item) => ({
        key: item.key,
        kind: item.kind,
        title: item.title,
        agentId: item.agentId,
        botId: item.bot?.id ?? item.activitySession?.botId ?? null,
        hostId: item.hostId,
        senderKey: item.inboxSender?.key ?? null,
      })),
    [waitingItems],
  )
}

/**
 * Lightweight sidebar badge hook for the fixed Overview entry.
 * Deduplicates waiting items by canonical target (session / workflow / routine) so the sidebar
 * badge, the "While you were away" count, and the Overview list waiting rows always match.
 */
export function useOverviewNavBadge(): {
  waiting: number
  unread: number
} {
  const activity = useActivityCounts()
  const inbox = useInboxBadge()
  const waiting = useOverviewModel(true).waitingItems.length
  const unread = inbox.unread + activity.unreadCompleted
  return {
    waiting,
    unread,
  }
}

/** Full Overview projection for the main Overview page. */
export function useOverviewModel(waitingOnly = false): OverviewModel {
  const { items: activityList, showHost } = useActivitySessions()
  const routines = useShownRoutines()
  const { senders: inboxSenders } = useInboxSenders()
  const inboxById = useAgentInboxStore((s) => s.byId)
  const sessionsById = useSessionsStore((s) => s.byId)
  const projects = useProjectsStore((s) => s.projects)
  const botsById = useBotsStore((s) => s.byId)
  const tasksById = useTasksStore((s) => s.summaries)
  const answeredOptimistic = useInboxRequestsStore((s) => s.answeredOptimistic)
  const requestBuckets = useInboxRequestsStore((s) => s.bySession)
  const others = useOtherHosts()
  const hostFilter = useViewStore((s) => s.hostFilter)
  const hostOrder = useViewStore((s) => s.hostOrder)
  const hostWorkspaces = useSettingsStore((s) => s.settings.hostWorkspaces)

  const hosts = useMemo(
    () => (others.length > 0 ? shownHosts(others, hostFilter, hostOrder, hostWorkspaces) : null),
    [others, hostFilter, hostOrder, hostWorkspaces],
  )
  const awayHosts = useMemo(
    () => new Set(others.filter((h) => isAway(h.connection)).map((h) => h.id)),
    [others],
  )
  const clearedSessionIds = useMemo(
    () => optimisticallyClearedSessions(answeredOptimistic, sessionsById, requestBuckets),
    [answeredOptimistic, sessionsById, requestBuckets],
  )

  return useMemo(() => {
    const ownership = getProjectOwnershipIndex(projects)
    const visibleProjects = projects.filter((p) => {
      if (isProjectArchived(p)) return false
      const h = hostOfPath(p.path)
      if (hosts ? !hosts.includes(h) : h !== null) return false
      if (h !== null && awayHosts.has(h)) return false
      return true
    })
    const hints = projectNameHints(waitingOnly ? [] : visibleProjects)

    const resolveProject = (
      projectPath: string | null | undefined,
      scratch?: boolean,
      projectOwner?: string,
    ): { key: string; name: string | null } => {
      if (waitingOnly || scratch || !projectPath) return { key: NO_PROJECT_GROUP_KEY, name: null }
      const owner = projectOwner
        ? ownership.ownerForSession({ projectPath, projectOwner, scratch: false })
        : ownership.ownerForPath(projectPath)
      if (!owner) {
        const leaf = pathLeaf(projectPath)
        return leaf
          ? { key: `path:${projectPath}`, name: leaf }
          : { key: NO_PROJECT_GROUP_KEY, name: null }
      }
      const hint = hints.get(owner.path)
      return {
        key: owner.path,
        name: hint ? `${owner.name} · ${hint}` : owner.name,
      }
    }

    const taskIdByStepSession = buildTaskStepSessionMap(tasksById)
    const { senderBySession, senderByTask, senderByRoutine, senderByBot, failedInboxByRoutine } =
      indexSendersAndFailures(inboxSenders, inboxById, sessionsById, taskIdByStepSession)

    const activeItems: OverviewWorkItem[] = []

    const pushActivityItem = (entry: ActivityItem) => {
      if (entry.kind === 'task') {
        const sender = senderByTask.get(entry.task.id) ?? null
        if (waitingOnly && entry.bucket !== 'waiting' && !sender?.hasHandOff) return
        const proj = resolveProject(entry.task.projectPath, false)
        const mapped = mapTaskToWorkItem(entry, proj.key, proj.name, sender)
        if (sender?.hasHandOff && !sender.isMuted && mapped.state !== 'wait') {
          activeItems.push({ ...mapped, state: 'wait' })
        } else {
          activeItems.push(mapped)
        }
        return
      }
      const { summary } = entry.node
      const isBotMain = summary.origin === 'bot_main'
      const proj = isBotMain
        ? { key: NO_PROJECT_GROUP_KEY, name: null }
        : resolveProject(summary.projectPath, summary.scratch, summary.projectOwner)
      const bot = entry.botId ? (botsById[entry.botId] ?? null) : null
      const sender =
        senderBySession.get(summary.id) ??
        (isBotMain && bot ? (senderByBot.get(bot.id) ?? null) : null)
      if (
        waitingOnly &&
        entry.bucket !== 'waiting' &&
        !sender?.hasHandOff &&
        !entry.node.children.some((child) => classifySubsessionState(child.summary) === 'wait')
      )
        return
      activeItems.push(
        mapSessionToWorkItem(entry, proj.key, proj.name, bot, sender, clearedSessionIds),
      )
    }

    const included = new Set<string>()
    for (const entry of activityList) {
      if (entry.kind === 'session') included.add(entry.id)
      pushActivityItem(entry)
    }

    // Activity omits failed sessions without a completed turn. Keep them visible here.
    if (!waitingOnly) {
      for (const node of activeOverviewTree(sessionsById)) {
        const s = node.summary
        if (
          s.origin !== 'user' ||
          s.prepared ||
          !showsFailure(s) ||
          included.has(s.id) ||
          taskIdByStepSession.has(s.id)
        )
          continue
        const hostId = hostOfSession(s)
        if (hosts ? !hosts.includes(hostId) : hostId !== null) continue
        if (hostId !== null && awayHosts.has(hostId)) continue
        const owner = ownership.ownerForSession(s)
        if (owner && isProjectArchived(owner)) continue
        pushActivityItem({
          kind: 'session',
          id: s.id,
          node,
          bucket: 'interrupted',
          status: rowStatus(node, true),
          hostId,
          projectName: null,
          botId: null,
          botRole: null,
          botName: null,
          updatedAt: s.updatedAt,
        })
      }
    }

    // Add active/failed/unseen routines.
    for (const routine of routines) {
      const hostId = routineHost(routine.id)
      if (hostId !== null && awayHosts.has(hostId)) continue
      const owner = routine.projectPath ? ownership.ownerForPath(routine.projectPath) : undefined
      if (owner && isProjectArchived(owner)) continue
      const proj = resolveProject(routine.projectPath, !routine.projectPath)
      const bot = routine.botId ? (botsById[routine.botId] ?? null) : null
      const failedInbox = failedInboxByRoutine.get(routine.id) ?? null
      const sender = senderByRoutine.get(routine.id) ?? null
      const mapped = mapRoutineToWorkItem(
        routine,
        hostId,
        proj.key,
        proj.name,
        bot,
        failedInbox,
        sender,
      )
      if (mapped) activeItems.push(mapped)
    }

    // Include any remaining unmuted open Inbox todo senders so Overview waiting rows,
    // Away card counts, sidebar badge, and Inbox Waiting group stay strictly identical.
    const seenActiveKeys = new Set(activeItems.map((item) => item.key))
    for (const sender of inboxSenders) {
      if (!sender.hasHandOff || sender.isMuted) continue
      if (hosts ? !hosts.includes(sender.hostId) : sender.hostId !== null) continue
      if (sender.hostId !== null && awayHosts.has(sender.hostId)) continue
      if (sender.projectPath) {
        const owner = ownership.ownerForPath(sender.projectPath)
        if (owner && isProjectArchived(owner)) continue
      }
      if (sender.sender.kind === 'task') {
        const task = sender.task ?? tasksById[sender.sender.id]
        if (task?.status === 'cancelled' || task?.archivedAt != null) continue
      }
      const key = canonicalWaitingKeyForSender(sender, sessionsById, taskIdByStepSession)
      if (seenActiveKeys.has(key)) continue
      seenActiveKeys.add(key)
      const proj =
        sender.sender.kind === 'bot'
          ? { key: NO_PROJECT_GROUP_KEY, name: null }
          : resolveProject(sender.projectPath, !sender.projectPath)
      const kind: OverviewWorkKind =
        sender.sender.kind === 'routine'
          ? 'time'
          : sender.sender.kind === 'bot'
            ? 'bot'
            : sender.sender.kind === 'task'
              ? 'flow'
              : 'chat'
      activeItems.push({
        key,
        id: sender.sender.id,
        kind,
        state: 'wait',
        unread: sender.isUnread,
        title: sender.name,
        projectKey: proj.key,
        projectName: proj.name,
        hostId: sender.hostId,
        updatedAt: sender.latestAt,
        agentId: sender.agentId,
        bot: sender.bot,
        botName: sender.bot?.name ?? null,
        stepProgress: null,
        subsessions: [],
        canStop: false,
        canArchive: false,
        routine: sender.routine ?? undefined,
        inboxSender: sender,
      })
    }
    const visibleItems = activeItems.filter((item) => item.state !== 'done' || item.unread)
    visibleItems.sort(
      (a, b) =>
        STATE_RANK[a.state] - STATE_RANK[b.state] ||
        b.updatedAt - a.updatedAt ||
        a.key.localeCompare(b.key),
    )
    return {
      activeItems: visibleItems,
      showHost,
      waitingItems: visibleItems.filter((item) => item.state === 'wait'),
    }
  }, [
    waitingOnly,
    activityList,
    routines,
    inboxSenders,
    inboxById,
    sessionsById,
    projects,
    botsById,
    tasksById,
    hosts,
    awayHosts,
    clearedSessionIds,
    showHost,
  ])
}

/** Builds the "While you were away" card model when returning after an absence, or null when nothing new. */
export function useOverviewAwayCard(
  model: OverviewModel,
  awaySince: number | null,
  returnedAt: number | null,
  dismissedWatermark: number,
  dismissedAwayIds: readonly string[],
): OverviewAwayCardModel | null {
  const { t } = useTranslation('overview')
  const { senders } = useInboxSenders()

  return useMemo(() => {
    if (awaySince === null || returnedAt === null) return null
    const dismissed = new Set(dismissedAwayIds)
    const since = Math.max(awaySince, dismissedWatermark)

    const waiting = model.waitingItems.filter(
      (item) =>
        item.updatedAt <= returnedAt && !dismissed.has(`wait:${item.key}:${item.updatedAt}`),
    )

    // Summaries received while away (non-todo reports/completions in agentInbox).
    const summaries: OverviewAwaySummaryItem[] = []
    for (const sender of senders) {
      if (sender.isMuted || sender.hasHandOff) continue
      const latest = sender.latest
      if (!latest || latest.createdAt < since || latest.createdAt > returnedAt) continue
      if (dismissed.has(`sum:${latest.id}`)) continue
      summaries.push({
        id: `sum:${latest.id}`,
        messageId: latest.id,
        title: latest.title || sender.headline,
        detail: latest.context?.trim().split('\n', 1)[0] || sender.name,
        unread: sender.isUnread,
        senderKey: sender.key,
        createdAt: latest.createdAt,
      })
    }
    summaries.sort((a, b) => b.createdAt - a.createdAt)

    const waitingCount = waiting.length
    const recent = model.activeItems.filter(
      (item) => item.updatedAt >= since && item.updatedAt <= returnedAt,
    )
    const done = recent.filter((item) => item.state === 'done').length
    const failed = recent.filter((item) => item.state === 'cut').length
    if (!waitingCount && !summaries.length && !done && !failed) return null

    const waitingPreview = waiting
      .slice(0, 3)
      .map((item) => item.title)
      .join(t('overview.away.sep'))

    const batchIds = [
      ...waiting.map((item) => `wait:${item.key}:${item.updatedAt}`),
      ...summaries.map((s) => s.id),
    ]

    return {
      since: awaySince,
      waitingCount,
      done,
      failed,
      waitingKey: waiting[0]?.key,
      waitingPreview,
      summaries: summaries.slice(0, 4),
      batchIds,
    }
  }, [awaySince, returnedAt, dismissedWatermark, dismissedAwayIds, model, senders, t])
}

/** Builds a concise single-line "what it is doing right now" summary for an Overview row. */
export function overviewRowStatusLine(
  item: OverviewWorkItem,
  t: ReturnType<typeof useTranslation<'overview'>>['t'],
): string {
  if (item.kind === 'flow' && item.activityTask) {
    const { task } = item.activityTask
    if (task.status === 'cancelled') {
      return t('overview.status.workflowStopped')
    }
    if (task.status === 'done') {
      return t('overview.status.workflowDone', { count: task.steps.length })
    }
    if (task.status === 'dropped') {
      return t('overview.status.workflowDropped')
    }
    const waitingSteps = task.steps.filter((s) => s.state === 'needs_you' || s.state === 'error')
    const runningSteps = task.steps.filter((s) => s.state === 'running')
    if (waitingSteps.length > 0) {
      const first = waitingSteps[0]!
      const step = first.displayName ?? first.name
      const runningCount = runningSteps.length
      if (first.question) {
        return runningCount > 0
          ? formatCjkBoundaries((slot) =>
              t('overview.status.questionWithRunning', {
                question: slot(first.question!),
                count: runningCount,
              }),
            )
          : first.question
      }
      if (first.state === 'error') {
        return formatCjkBoundaries((slot) =>
          runningCount > 0
            ? t('overview.status.stepErrorWithRunning', { step: slot(step), count: runningCount })
            : t('overview.status.stepError', { step: slot(step) }),
        )
      }
      if (first.mode === 'review') {
        return formatCjkBoundaries((slot) =>
          runningCount > 0
            ? t('overview.status.stepReviewWithRunning', { step: slot(step), count: runningCount })
            : t('overview.status.stepReview', { step: slot(step) }),
        )
      }
      return formatCjkBoundaries((slot) =>
        runningCount > 0
          ? t('overview.status.stepWaitingWithRunning', { step: slot(step), count: runningCount })
          : t('overview.status.stepWaiting', { step: slot(step) }),
      )
    }
    if (runningSteps.length > 0) {
      return formatCjkBoundaries((slot) =>
        t('overview.status.stepsRunning', {
          steps: runningSteps
            .map((s) => slot(s.displayName ?? s.name))
            .join(t('overview.away.sep')),
        }),
      )
    }
    return t('overview.status.running')
  }

  if (item.kind === 'time' && item.routine) {
    const { routine, failedInboxItem } = item
    if (routine.activeRun?.status === 'waiting') {
      return t('overview.status.waitingApproval')
    }
    if (routine.activeRun && isActiveRun(routine.activeRun.status)) {
      return t('overview.status.running')
    }
    if (failedInboxItem) {
      return failedInboxItem.times && failedInboxItem.times > 1
        ? t('overview.status.failedTimes', { count: failedInboxItem.times })
        : failedInboxItem.title
    }
    if (routine.lastRun?.error?.message) return routine.lastRun.error.message
    if (routine.lastRun?.output) return routine.lastRun.output.split('\n')[0]?.trim() || ''
    return t('overview.status.done')
  }

  const summary = item.activitySession?.node.summary
  if (!summary) return item.inboxSender?.headline ?? ''

  if (item.state === 'wait') {
    const waitingSub = item.subsessions.find((sub) => sub.state === 'wait')
    if (waitingSub && summary.permissionCount === 0 && !summary.folderAsk) {
      return t('overview.status.subsessionWaiting', { title: waitingSub.title })
    }
    if (summary.folderAsk) return t('overview.status.waitingFolder')
    if (summary.permissionCount > 0 || summary.status === 'awaiting_permission') {
      if (summary.activity) {
        const target = summary.activity.detail || summary.activity.title
        if (target) {
          return formatCjkBoundaries((slot) =>
            summary.activity!.toolKind === 'execute'
              ? t('overview.status.waitingRun', { target: slot(target) })
              : t('overview.status.waitingApprove', { target: slot(target) }),
          )
        }
      }
      return t('overview.status.waitingApproval')
    }
    if (item.inboxSender?.hasHandOff && !item.inboxSender.isMuted) {
      return item.inboxSender.headline
    }
    if (summary.activity) {
      const target = summary.activity.detail || summary.activity.title
      if (target) {
        return formatCjkBoundaries((slot) =>
          t('overview.status.waitingApprove', { target: slot(target) }),
        )
      }
    }
    return t('overview.status.waitingDecision')
  }

  if (item.state === 'cut') {
    if (summary.interrupted) return t('overview.status.interrupted')
    if (summary.error) return summary.error
    return t('overview.status.failed')
  }

  if (item.state === 'run') {
    if (summary.plan?.current?.text) return summary.plan.current.text
    if (summary.activity) return summary.activity.detail || summary.activity.title
    if (summary.status === 'starting') return t('overview.status.starting')
    return t('overview.status.running')
  }

  return summary.lastTurn?.summary || summary.plan?.lastCompleted?.text || t('overview.status.done')
}
