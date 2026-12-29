import { useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { Project, ProjectGroup, SessionSortMode } from '@shared/agent-host'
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
  hostOrderedSidebarEntries,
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
import { useViewStore } from '@renderer/stores/view'
import { GroupRenameHints } from './rename-hints'
import { RenameScope } from './rename-scope'
import type { StatusGroup } from '@renderer/stores/sidebar-display'
import { rowGroup, useRowLimit } from './row-limit'
import { HistoryControls, SessionRows, StatusSection } from './session-sections'
import { useStableActiveRows } from './use-stable-active-rows'

/** Status comes before folders within each computer. Pinned folders keep their own section. */
export function StatusFirstList({
  projects,
  groups,
  showNoProject,
  hostId,
  away,
  shownBotIds,
  byProject,
  renderProject,
}: {
  projects: readonly Project[]
  groups: readonly ProjectGroup[]
  showNoProject: boolean
  hostId: string | null
  away: boolean
  shownBotIds: ReadonlySet<string> | undefined
  byProject: boolean
  renderProject: (project: Project | null, status: StatusGroup) => ReactNode
}) {
  const { t } = useTranslation('sidebar')
  const allProjects = useProjectsStore((s) => s.projects)
  const scratch = useProjectsStore((s) => s.noProjects[noProjectKey(hostId)])
  const mode = useViewStore((s) => s.projectSort)
  const order = useViewStore((s) => s.sidebarStatusGroups)
  const filters = useViewStore((s) => s.sessionStatusFilters)
  const tasks = useTasksStore((s) => s.summaries)
  const summaries = useSessionsStore(
    useSameList((s) => {
      const list = showNoProject ? [...projectGroupSummaries(s.byId, null, hostId)] : []
      for (const project of projects) {
        for (const summary of projectGroupSummaries(s.byId, project, hostId, allProjects)) {
          list.push(summary)
        }
      }
      return list.concat(sideChatsForSummaries(s.byId, list))
    }),
  )
  const sections = useMemo(() => {
    const byId = Object.fromEntries(summaries.map((s) => [s.id, s]))
    const entries = hostOrderedSidebarEntries({
      mode,
      hostId,
      projects,
      allProjects,
      groups,
      noProjectPinned: !showNoProject,
      noProjectLastActivityAt: scratch?.lastActivityAt,
      hasNoProjectDraft: showNoProject,
      away,
      byId,
      tasks,
      shownBotIds,
    })
    const folders = entries.flatMap<Project | null>((entry) =>
      entry.kind === 'group' ? entry.projects : [entry.kind === 'project' ? entry.project : null],
    )
    const result = new Map<StatusGroup, { rows: SidebarRow[]; folders: (Project | null)[] }>()
    for (const project of folders) {
      const tree = project
        ? projectSessionTree(byId, project, allProjects, shownBotIds)
        : sessionTree(byId, null, hostId)
      const listed = project ? listedTasks(tasks, ownedProjectFolders(project, allProjects)) : []
      const rows = sortedSidebarRows(
        tree,
        listed,
        project ? projectSessionSort(project) : (scratch?.sessionSort ?? 'activity'),
        project ? project.sessionOrder : scratch?.sessionOrder,
        'top',
        undefined,
        project?.path ?? noProjectGroup(hostId),
      )
      const buckets = Map.groupBy(filterSidebarRowsByStatus(rows, filters, { away }), (row) =>
        rowGroup(row, order),
      )
      // Keep empty projects reachable for starting the first session.
      if (byProject && !rows.length && !filters.length)
        buckets.set(
          order.find((group) => group.states.includes('other'))!,
          [],
        )
      for (const [status, members] of buckets) {
        const section = result.get(status) ?? { rows: [], folders: [] }
        section.folders.push(project)
        for (const member of members) section.rows.push(member)
        result.set(status, section)
      }
    }
    return result
  }, [
    summaries,
    order,
    mode,
    hostId,
    projects,
    allProjects,
    groups,
    showNoProject,
    scratch,
    away,
    tasks,
    shownBotIds,
    filters,
    byProject,
  ])
  if (!sections.size && !filters.length && (projects.length || showNoProject)) {
    return <span className="ui-as-side__empty">{t('nav.empty')}</span>
  }
  const modes = new Set(projects.map(projectSessionSort))
  if (showNoProject) modes.add(scratch?.sessionSort ?? 'activity')
  const sort = modes.size === 1 ? [...modes][0]! : 'activity'
  const scope = hostGroup(hostId)
  return order.map((status) => {
    const section = sections.get(status)
    if (!section) return null
    return (
      <StatusSection key={status.id} scope={scope} status={status} rows={section.rows}>
        {byProject ? (
          section.folders.map((project) => (
            <div className="kettu-side-sortable" key={project?.path ?? noProjectGroup(hostId)}>
              {renderProject(project, status)}
            </div>
          ))
        ) : (
          <StatusRows scope={`${scope}:${status.id}`} rows={section.rows} away={away} sort={sort} />
        )}
      </StatusSection>
    )
  })
}

function StatusRows({
  scope,
  rows,
  away,
  sort,
}: {
  scope: string
  rows: SidebarRow[]
  away: boolean
  sort: SessionSortMode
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
  const limit = useRowLimit(scope, ordered, drafted, true, filtering)
  return (
    <ul className="ui-as-chat-folder__chats">
      <RenameScope value={scope}>
        <SessionRows rows={limit.visible} />
        <HistoryControls limit={limit} />
      </RenameScope>
      <GroupRenameHints scope={scope} />
    </ul>
  )
}
