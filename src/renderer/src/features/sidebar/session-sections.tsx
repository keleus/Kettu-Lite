import { memo, useMemo, type ReactNode } from 'react'
import { ArrowRight01Icon } from '@hugeicons/core-free-icons'
import { AnimatePresence } from 'motion/react'
import { useTranslation } from 'react-i18next'
import { Glyph } from '@renderer/features/shell/glyph'
import type { SidebarRow } from '@renderer/stores/sessions'
import type { StatusGroup } from '@renderer/stores/sidebar-display'
import { statusGroupName } from './status-group-name'
import { useViewStore } from '@renderer/stores/view'
import { BotWorkGroupRow } from './bot-work-group-row'
import { toggleGroup } from './sidebar-group-actions'
import { statusSectionKey, useRevealSection, rowGroup, type useRowLimit } from './row-limit'
import { SessionRow } from './session-row'
import { useGroupHead } from './shown-rows'
import { SidebarFold } from './sidebar-fold'
import { TaskRow } from './task-row'

type Limit = ReturnType<typeof useRowLimit>

export function HistoryControls({ limit }: { limit: Limit }) {
  const { t } = useTranslation('sidebar')
  if (!limit.hidden && !limit.expanded) return null
  return (
    <li className="flex min-w-0 items-center">
      {limit.hidden > 0 && (
        <button
          type="button"
          data-kettu-slot="sidebar-item"
          data-sidebar-row=""
          tabIndex={-1}
          title={t('view.remaining', { count: limit.hidden })}
          onClick={limit.more}
          className="ui-as-side__item kettu-side-more min-w-0 flex-1"
        >
          <span className="ui-as-side__text">{t('rowMenu.showMore')}</span>
        </button>
      )}
      {limit.expanded && (
        <button
          type="button"
          data-kettu-slot="sidebar-item"
          data-sidebar-row=""
          tabIndex={-1}
          onClick={limit.collapse}
          className="ui-as-side__item kettu-side-more shrink-0"
          data-alongside={limit.hidden > 0 || undefined}
        >
          {t('rowMenu.showLess')}
        </button>
      )}
    </li>
  )
}

export function StatusSection({
  scope,
  status,
  rows,
  nested,
  children,
}: {
  scope: string
  status: StatusGroup
  rows: readonly SidebarRow[]
  nested?: boolean
  children: ReactNode
}) {
  const { t } = useTranslation('sidebar')
  const key = statusSectionKey(scope, status)
  const head = useGroupHead(key)
  const open = useViewStore((s) => !s.collapsedProjects[key])
  useRevealSection(key, rows)
  const toggle = () => toggleGroup(key)
  return (
    <div data-status-group={status.id}>
      <button
        type="button"
        data-sidebar-row=""
        data-sidebar-group={key}
        data-kettu-slot="sidebar-item"
        {...head}
        aria-expanded={open}
        className="ui-as-side__item kettu-status-head"
        data-nested={nested || undefined}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key === (open ? 'ArrowLeft' : 'ArrowRight')) toggle()
        }}
      >
        <Glyph icon={ArrowRight01Icon} size={13} className={open ? 'rotate-90' : undefined} />
        <span className="min-w-0 truncate">{statusGroupName(status, t)}</span>
        <span className="text-small text-(--faint) tabular-nums">{rows.length}</span>
      </button>
      <SidebarFold open={open}>{children}</SidebarFold>
    </div>
  )
}

export function SessionRows({
  rows,
  sortGroupKey,
  pastLimit,
}: {
  rows: readonly SidebarRow[]
  sortGroupKey?: string
  pastLimit?: ReadonlySet<SidebarRow>
}) {
  return (
    <AnimatePresence initial={false}>
      {rows.map((row) => (
        <GroupRow
          key={row.id}
          row={row}
          sortGroupKey={sortGroupKey}
          pastLimit={pastLimit?.has(row)}
        />
      ))}
    </AnimatePresence>
  )
}

export function ProjectStatusRows({
  warm,
  scope,
  rows,
  limit,
}: {
  scope: string
  rows: readonly SidebarRow[]
  limit: Limit
  warm: ReadonlySet<string>
}) {
  const order = useViewStore((s) => s.sidebarStatusGroups)
  const groups = useMemo(
    () => Map.groupBy(rows, (row) => rowGroup(row, order, warm)),
    [rows, order, warm],
  )
  const visible = useMemo(() => new Set(limit.visible), [limit.visible])
  return order.map((status) => {
    const members = groups.get(status)
    if (!members) return null
    return (
      <li key={status.id}>
        <StatusSection nested scope={scope} status={status} rows={members}>
          <ul className="ui-as-chat-folder__chats">
            <SessionRows rows={members.filter((row) => visible.has(row))} />
            {status.states.includes('other') && <HistoryControls limit={limit} />}
          </ul>
        </StatusSection>
      </li>
    )
  })
}

/** A session's row or a task's, as a group lists it. */
const GroupRow = memo(function GroupRow({
  row,
  sortGroupKey,
  pastLimit,
}: {
  row: SidebarRow
  sortGroupKey?: string
  pastLimit?: boolean
}) {
  if (row.kind === 'session') {
    return <SessionRow node={row.node} indent sortGroupKey={sortGroupKey} pastLimit={pastLimit} />
  }
  if (row.kind === 'bot-work') {
    return <BotWorkGroupRow groupKey={row.id} botId={row.botId} nodes={row.nodes} />
  }
  return (
    <TaskRow
      task={row.task}
      origin={row.origin}
      indent
      sortGroupKey={sortGroupKey}
      pastLimit={pastLimit}
    />
  )
})
