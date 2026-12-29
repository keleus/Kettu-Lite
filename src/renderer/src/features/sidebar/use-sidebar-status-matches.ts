import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { Project, SessionSummary } from '@shared/agent-host'
import { matchesSidebarStatusFilters, type SidebarStatusFilter } from '@shared/sidebar-view'
import type { TaskSummary } from '@shared/workflow'
import { newSessionDraftId, useDraftedSelector } from '@renderer/features/session/composer/drafts'
import { useClock } from '@renderer/lib/use-now'
import { hostOfPath } from '@renderer/lib/host-paths'
import { ownedProjectFolders } from '@renderer/stores/projects'
import {
  hasNoProjectSessions,
  projectGroupSummaries,
  projectListedSession,
  sessionArchived,
  projectSessionTree,
  sessionTree,
  useSessionsStore,
  type SessionNode,
} from '@renderer/stores/sessions'
import { listedTasks, useTasksStore } from '@renderer/stores/tasks'
import { useViewStore } from '@renderer/stores/view'

const EMPTY_STRING_LIST: readonly string[] = []
const LOCAL_SCRATCH_TOKEN = '__local__'

const ACTIVE_WINDOW = 7 * 86_400_000

/** Test project activity independently of the status of the row being displayed or revealed. */
export function activeProjectFilter(
  now: number,
  byId: Record<string, SessionSummary>,
  projects: readonly Project[],
  tasks: Record<string, TaskSummary> | null,
  shownBotIds?: ReadonlySet<string>,
) {
  if (!now) return undefined
  const cutoff = now - ACTIVE_WINDOW
  return (project: Project) => {
    const summaries = projectGroupSummaries(byId, project, null, projects)
    return (
      summaries.some(
        (session) =>
          session.updatedAt >= cutoff &&
          projectListedSession(session, shownBotIds) &&
          !sessionArchived(byId, session.id),
      ) ||
      (!!tasks &&
        listedTasks(tasks, ownedProjectFolders(project, projects)).some(
          (task) => task.updatedAt >= cutoff,
        ))
    )
  }
}

export interface SidebarStatusMatches {
  /** Project paths that contain at least one row matching the active status filters. */
  projectPaths: ReadonlySet<string>
  /** Host IDs (`null` = this computer) whose No-project group has at least one matching session. */
  scratchHosts: ReadonlySet<string | null>
}

function anyNodeMatches(
  nodes: readonly SessionNode[],
  filters: readonly SidebarStatusFilter[],
): boolean {
  for (const node of nodes) {
    if (matchesSidebarStatusFilters({ kind: 'session', id: node.summary.id, node }, filters)) {
      return true
    }
  }
  return false
}

/**
 * Computes which projects and No-project groups have at least one row matching the active sidebar
 * filters. Returns `null` when no filters are active (incurring zero scanning cost),
 * and compares primitive path/host tokens shallowly so streaming ticks on already-matching rows
 * do not trigger container re-renders. Pass `enabled: false` when the matches come from elsewhere:
 * it then scans nothing and returns `null`.
 */
export function useSidebarStatusMatches({
  projects,
  allProjects,
  hosts,
  away,
  shownBotIds,
  enabled = true,
}: {
  projects: readonly Project[]
  allProjects: readonly Project[]
  hosts: readonly (string | null)[]
  away?: readonly string[]
  shownBotIds: ReadonlySet<string> | undefined
  enabled?: boolean
}): SidebarStatusMatches | null {
  const filters = useViewStore((s) => s.sessionStatusFilters)
  const activeOnly = useViewStore((s) => enabled && s.activeProjectsOnly)
  const now = useClock((time) => (activeOnly ? time : 0))
  const active = activeOnly || (enabled && filters.length > 0)
  const awaySet = useMemo(() => new Set(away ?? EMPTY_STRING_LIST), [away])
  const tasksById = useTasksStore((s) => (active ? s.summaries : null))

  const matchedProjectTokens = useSessionsStore(
    useShallow((s): string[] => {
      if (!active) return []
      const out: string[] = []
      const isActive = activeProjectFilter(now, s.byId, allProjects, tasksById, shownBotIds)
      for (const project of projects) {
        if (isActive && !isActive(project)) continue
        if (!filters.length) {
          out.push(project.path)
          continue
        }
        const hostId = hostOfPath(project.path)
        if (hostId !== null && awaySet.has(hostId)) continue
        const tree = projectSessionTree(s.byId, project, allProjects, shownBotIds)
        if (anyNodeMatches(tree, filters)) {
          out.push(project.path)
          continue
        }
        const projectTasks = tasksById
          ? listedTasks(tasksById, ownedProjectFolders(project, allProjects))
          : []
        if (
          projectTasks.some((task) =>
            matchesSidebarStatusFilters({ kind: 'task', id: task.id, task }, filters),
          )
        ) {
          out.push(project.path)
        }
      }
      return out
    }),
  )

  const scratchDrafts = useDraftedSelector(
    (ids) =>
      activeOnly && !filters.length
        ? hosts
            .filter((hostId) => ids.has(newSessionDraftId({ noProject: true, hostId })))
            .map((id) => id ?? LOCAL_SCRATCH_TOKEN)
            .join('\0')
        : '',
    '',
  )
  const matchedScratchTokens = useSessionsStore(
    useShallow((s): string[] => {
      if (!active) return []
      const out: string[] = []
      const drafted = new Set(scratchDrafts.split('\0'))
      for (const hostId of hosts) {
        if (!filters.length) {
          const token = hostId ?? LOCAL_SCRATCH_TOKEN
          if (drafted.has(token) || hasNoProjectSessions(s.byId, hostId)) out.push(token)
          continue
        }
        if (hostId !== null && awaySet.has(hostId)) continue
        const tree = sessionTree(s.byId, null, hostId)
        if (anyNodeMatches(tree, filters)) {
          out.push(hostId ?? LOCAL_SCRATCH_TOKEN)
        }
      }
      return out
    }),
  )

  return useMemo<SidebarStatusMatches | null>(() => {
    if (!active) return null
    return {
      projectPaths: new Set(matchedProjectTokens),
      scratchHosts: new Set(
        matchedScratchTokens.map((token) => (token === LOCAL_SCRATCH_TOKEN ? null : token)),
      ),
    }
  }, [active, matchedProjectTokens, matchedScratchTokens])
}
