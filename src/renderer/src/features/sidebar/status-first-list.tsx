import { useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionSortMode } from '@shared/agent-host'
import { draftedIdsKeyForRows, prioritizeDraftRows } from '@shared/sidebar-drafts'
import { filterSidebarRowsByStatus } from '@shared/sidebar-view'
import { useDraftedSelector } from '@renderer/features/session/composer/drafts'
import { useSameList } from '@renderer/lib/use-same-list'
import {
  noProjectKey,
  ownedProjectFolders,
  projectSessionSort,
  useProjectsStore,
} from '@renderer/stores/projects'
import {
  compareSidebarRows,
  hostGroup,
  noProjectGroup,
  projectGroupSummaries,
  projectSessionTree,
  sessionTree,
  sideChatsForSummaries,
  sortedSidebarRows,
  useSessionsStore,
  type SidebarRow,
} from '@renderer/stores/sessions'
import { listedTasks, useTasksStore } from '@renderer/stores/tasks'
import type { StatusGroup } from '@renderer/stores/sidebar-display'
import { useViewStore } from '@renderer/stores/view'
import type { OrderedProjectEntry, ProjectFolder } from './ordered-projects'
import { GroupRenameHints } from './rename-hints'
import { RenameScope } from './rename-scope'
import { rowGroup, useRowLimit } from './row-limit'
import { useWarmSessions } from './session-cache'
import { HistoryControls, SessionRows, StatusSection } from './session-sections'
import { useStableActiveRows } from './use-stable-active-rows'

export function StatusFirstList({
  entries,
  scope,
  shownBotIds,
  byProject,
  renderProject,
}: {
  entries: readonly OrderedProjectEntry[]
  scope: string
  shownBotIds: ReadonlySet<string> | undefined
  byProject: boolean
  renderProject: (folder: ProjectFolder, status: StatusGroup) => ReactNode
}) {
  const { t } = useTranslation('sidebar')
  const allProjects = useProjectsStore((s) => s.projects)
  const noProjects = useProjectsStore((s) => s.noProjects)
  const folders = useMemo(
    () =>
      entries.flatMap<ProjectFolder>(({ entry, hostId, away }) =>
        entry.kind === 'group'
          ? entry.projects.map((project) => ({ project, hostId, away }))
          : [{ project: entry.kind === 'project' ? entry.project : null, hostId, away }],
      ),
    [entries],
  )
  const order = useViewStore((s) => s.sidebarStatusGroups)
  const filters = useViewStore((s) => s.sessionStatusFilters)
  const tasks = useTasksStore((s) => s.summaries)
  const summaries = useSessionsStore(
    useSameList((s) => {
      const list = []
      for (const { project, hostId } of folders) {
        for (const summary of projectGroupSummaries(s.byId, project, hostId, allProjects)) {
          list.push(summary)
        }
      }
      return list.concat(sideChatsForSummaries(s.byId, list))
    }),
  )
  const warm = useWarmSessions(summaries)
  const { sections, sort, isAway } = useMemo(() => {
    const byId = Object.fromEntries(summaries.map((s) => [s.id, s]))
    const sections = new Map<StatusGroup, { rows: SidebarRow[]; folders: ProjectFolder[] }>()
    const modes = new Set<SessionSortMode>()
    const offline = new Set<SidebarRow>()
    for (const folder of folders) {
      const { project, hostId, away } = folder
      const scratch = noProjects[noProjectKey(hostId)]
      const mode = project ? projectSessionSort(project) : (scratch?.sessionSort ?? 'activity')
      modes.add(mode)
      const tree = project
        ? projectSessionTree(byId, project, allProjects, shownBotIds)
        : sessionTree(byId, null, hostId)
      const listed = project ? listedTasks(tasks, ownedProjectFolders(project, allProjects)) : []
      const rows = sortedSidebarRows(
        tree,
        listed,
        mode,
        project ? project.sessionOrder : scratch?.sessionOrder,
        'top',
        undefined,
        project?.path ?? noProjectGroup(hostId),
      )
      const buckets = Map.groupBy(filterSidebarRowsByStatus(rows, filters, { away }), (row) =>
        rowGroup(row, order, warm),
      )
      // Keep empty projects reachable for starting the first session.
      if (byProject && !rows.length && !filters.length)
        buckets.set(
          order.find((group) => group.states.includes('other'))!,
          [],
        )
      for (const [status, members] of buckets) {
        const section = sections.get(status) ?? { rows: [], folders: [] }
        section.folders.push(folder)
        for (const member of members) {
          section.rows.push(member)
          if (away) offline.add(member)
        }
        sections.set(status, section)
      }
    }
    return {
      sections,
      sort: modes.size === 1 ? [...modes][0]! : ('activity' as const),
      isAway: (row: SidebarRow) => offline.has(row),
    }
  }, [
    summaries,
    order,
    folders,
    allProjects,
    noProjects,
    tasks,
    shownBotIds,
    filters,
    byProject,
    warm,
  ])
  if (!sections.size && !filters.length && folders.length) {
    return <span className="ui-as-side__empty">{t('nav.empty')}</span>
  }
  return order.map((status) => {
    const section = sections.get(status)
    if (!section) return null
    return (
      <StatusSection key={status.id} scope={scope} status={status} rows={section.rows}>
        {byProject ? (
          section.folders.map((folder) => (
            <div
              className="kettu-side-sortable kettu-ordered-entry"
              data-row-host={hostGroup(folder.hostId)}
              data-away={folder.away || undefined}
              key={folder.project?.path ?? noProjectGroup(folder.hostId)}
            >
              {renderProject(folder, status)}
            </div>
          ))
        ) : (
          <StatusRows
            warm={warm}
            scope={`${scope}:${status.id}`}
            rows={section.rows}
            away={isAway}
            sort={sort}
          />
        )}
      </StatusSection>
    )
  })
}

function StatusRows({
  warm,
  scope,
  rows,
  away,
  sort,
}: {
  scope: string
  rows: SidebarRow[]
  away: (row: SidebarRow) => boolean
  sort: SessionSortMode
  warm: ReadonlySet<string>
}) {
  const draftKey = useDraftedSelector((ids) => draftedIdsKeyForRows(rows, ids), '')
  const drafted = useMemo(() => new Set(draftKey ? draftKey.split('\0') : []), [draftKey])
  const activeFirst = useViewStore((s) => s.activeSessionsFirst)
  const filtering = useViewStore((s) => s.sessionStatusFilters.length > 0)
  const sorted = useMemo(
    () =>
      prioritizeDraftRows(
        sort === 'custom' ? rows : [...rows].sort(compareSidebarRows(sort)),
        drafted,
        { sortMode: sort },
      ),
    [rows, drafted, sort],
  )
  const ordered = useStableActiveRows(sorted, activeFirst, sort, undefined, away)
  const limit = useRowLimit(scope, ordered, drafted, true, filtering, warm)
  return (
    <ul data-status-rows="" className="ui-as-chat-folder__chats">
      <RenameScope value={scope}>
        <SessionRows rows={limit.visible} />
        <HistoryControls limit={limit} />
      </RenameScope>
      <GroupRenameHints scope={scope} />
    </ul>
  )
}
