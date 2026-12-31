import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { projectGroupCollapseKey } from '@shared/project-groups'
import type { Project, SessionSummary } from '@shared/agent-host'
import {
  compareProjectActivity,
  orderHostSidebarItems,
  scoreHostSidebarItems,
  type HostSidebarEntry,
} from '@shared/project-sort'
import { newSessionDraftId, useDraftedSelector } from '@renderer/features/session/composer/drafts'
import { hostOfPath } from '@renderer/lib/host-paths'
import {
  hostProjectGroups,
  noProjectKey,
  noProjectPinned,
  useProjectsStore,
} from '@renderer/stores/projects'
import {
  hostGroup,
  hostSidebarItems,
  hasNoProjectSessions,
  noProjectGroup,
  useSessionsStore,
} from '@renderer/stores/sessions'
import { mergeStructural } from '@renderer/stores/settings-store'
import { useTasksStore } from '@renderer/stores/tasks'
import { useViewStore } from '@renderer/stores/view'
import type { SidebarStatusMatches } from './use-sidebar-status-matches'

export interface ProjectOwner {
  hostId: string | null
  away: boolean
}

export interface ProjectFolder extends ProjectOwner {
  project: Project | null
}

export interface OrderedProjectEntry extends ProjectOwner {
  entry: HostSidebarEntry<Project>
}

/** Keep hidden devices in place when dragging inside a workspace. */
export function saveFlatOrder(keys: string[]) {
  useViewStore.setState(({ flatProjectOrder }) => {
    const visible = new Set(keys)
    let cursor = 0
    const order = flatProjectOrder.map((key) => (visible.has(key) ? keys[cursor++]! : key))
    return { flatProjectOrder: [...order, ...keys.slice(cursor)] }
  })
}

const entryTier = { 'no-project': 0, group: 1, project: 2 }

/** Compute ownership before merging. Group IDs, scratch folders and pins are local to a host. */
export function useOrderedProjects(
  owners: readonly ProjectOwner[],
  projects: readonly Project[],
  shownBotIds: ReadonlySet<string> | undefined,
  matches?: SidebarStatusMatches | null,
) {
  const mode = useViewStore((s) => s.projectSort)
  const saved = useViewStore((s) =>
    owners.length > 1 && mode === 'manual' ? s.flatProjectOrder : null,
  )
  const allProjects = useProjectsStore((s) => s.projects)
  const groups = useProjectsStore((s) => s.projectGroups)
  const scratch = useProjectsStore((s) => s.noProjects)
  const tasks = useTasksStore((s) => (mode === 'activity' ? s.summaries : null))
  const scratchHosts = useSessionsStore(
    useShallow((s) =>
      mode === 'manual'
        ? owners
            .filter(({ hostId }) => hasNoProjectSessions(s.byId, hostId))
            .map(({ hostId }) => hostId)
        : [],
    ),
  )
  const draftKey = useDraftedSelector(
    (ids) =>
      owners
        .filter(({ hostId }) => ids.has(newSessionDraftId({ noProject: true, hostId })))
        .map(({ hostId }) => hostGroup(hostId))
        .join('\0'),
    '',
  )
  const select = useMemo(() => {
    const drafted = new Set(draftKey.split('\0'))
    const byHost = Map.groupBy(projects, (project) => hostOfPath(project.path))
    const sources = owners.map(({ hostId, away }) => {
      const ownGroups = hostProjectGroups(groups, hostId)
      const pinned = new Set(ownGroups.filter((g) => g.pinnedAt != null).map((g) => g.id))
      const visible = (byHost.get(hostId) ?? []).filter(
        (project) =>
          project.pinnedAt == null &&
          !(project.groupId && pinned.has(project.groupId)) &&
          (!matches || matches.projectPaths.has(project.path)),
      )
      return {
        mode,
        hostId,
        away,
        projects: visible,
        allProjects,
        shownBotIds,
        groups: ownGroups.filter(
          (g) => g.pinnedAt == null && (!matches || visible.some((p) => p.groupId === g.id)),
        ),
        noProjectPinned:
          noProjectPinned(scratch, hostId) || (!!matches && !matches.scratchHosts.has(hostId)),
        noProjectLastActivityAt: scratch[noProjectKey(hostId)]?.lastActivityAt,
        hasNoProjectDraft: drafted.has(hostGroup(hostId)),
      }
    })
    if (!tasks) {
      const ranks = new Map(saved?.map((key, index) => [key, index]))
      // Interleave equal manual positions until the user places them explicitly.
      const manual = sources.flatMap((source) => {
        const { hostId, away, noProjectPinned, hasNoProjectDraft } = source
        const positions = { 'no-project': 0, group: 0, project: 0 }
        return orderHostSidebarItems({
          ...source,
          includeNoProject:
            !noProjectPinned && (hasNoProjectDraft || scratchHosts.includes(hostId)),
          noProjectKey: noProjectGroup(hostId),
          groupKey: (id) => projectGroupCollapseKey(hostId, id),
        }).map((entry) => {
          const index = positions[entry.kind]++
          return { entry, hostId, away, position: ranks.get(entry.key) ?? ranks.size + index }
        })
      })
      if (saved)
        manual.sort(
          (a, b) => entryTier[a.entry.kind] - entryTier[b.entry.kind] || a.position - b.position,
        )
      return () => manual
    }
    // Keep the list stable on session updates that leave the order unchanged.
    let previous: OrderedProjectEntry[] = []
    let last: Record<string, SessionSummary> | undefined
    return ({ byId }: { byId: Record<string, SessionSummary> }) => {
      if (byId === last) return previous
      const scored = sources.flatMap((source) =>
        scoreHostSidebarItems(hostSidebarItems({ ...source, tasks, byId })).map((item) => ({
          ...item,
          hostId: source.hostId,
          away: source.away,
        })),
      )
      const next = scored
        .sort(compareProjectActivity)
        .map(({ entry, hostId, away }) => ({ entry, hostId, away }))
      previous = mergeStructural(previous, next)
      last = byId
      return previous
    }
  }, [
    owners,
    projects,
    allProjects,
    groups,
    scratch,
    scratchHosts,
    tasks,
    shownBotIds,
    draftKey,
    matches,
    mode,
    saved,
  ])
  return useSessionsStore(select)
}
