import { useMemo, useState } from 'react'
import {
  Archive03Icon,
  ArrowDown01Icon,
  StopCircleIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Icon } from '@renderer/components/affect/app-shell'
import { SegmentedControl } from '@renderer/components/affect/segmented-control'
import { PartBoundary } from '@renderer/components/part-boundary'
import { Button } from '@renderer/components/ui/button'
import { Empty, EmptyTitle, EmptyDescription } from '@renderer/components/ui/empty'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { openBotChat } from '@renderer/features/bots/open-bot-chat'
import { VirtualRows } from '@renderer/features/files/virtual-rows'
import { openInboxSender, useInboxUiStore } from '@renderer/features/inbox/inbox-store'
import { useInboxRequests } from '@renderer/features/inbox/use-requests'
import { useNarrowWindow } from '@renderer/features/shell/narrow'
import { TopBar } from '@renderer/features/shell/top-bar'
import { archivePickedWithUndo } from '@renderer/features/sidebar/archive-with-undo'
import { rowGlide, virtualGaps } from '@renderer/lib/row-glide'
import { openRoutine, openSession, openTask } from '@renderer/stores/view'
import { useHostName } from '@renderer/stores/window-host'
import { OverviewAwayCard } from './overview-away-card'
import { useOverviewInboxModel, type OverviewInboxProjectOption } from './overview-inbox-model'
import { OverviewInboxView } from './overview-inbox-view'
import {
  overviewRowStatusLine,
  useOverviewAwayCard,
  useOverviewModel,
  type OverviewWorkItem,
} from './overview-model'
import { OverviewStopDialog } from './overview-stop-dialog'
import { useOverviewUiStore, type OverviewTab } from './overview-store'

const rowsGlide = rowGlide('.k-ov-row', undefined, virtualGaps)
const states = ['all', 'wait', 'cut', 'run', 'done'] as const
type StateFilter = (typeof states)[number]
const rowHeight = 64

export default function OverviewPage() {
  const { t, i18n } = useTranslation('overview')
  const narrow = useNarrowWindow()
  const hostName = useHostName()
  const tab = useOverviewUiStore((s) => s.tab)
  const setTab = useOverviewUiStore((s) => s.setTab)
  const awaySince = useOverviewUiStore((s) => s.awaySince)
  const returnedAt = useOverviewUiStore((s) => s.returnedAt)
  const watermark = useOverviewUiStore((s) => s.dismissedWatermark)
  const dismissedIds = useOverviewUiStore((s) => s.dismissedAwayIds)
  const dismiss = useOverviewUiStore((s) => s.dismissAwayBatch)
  const [state, setState] = useState<StateFilter>('all')
  const project = useOverviewUiStore((s) => s.project)
  const setProject = useOverviewUiStore((s) => s.setProject)
  const [stop, setStop] = useState<OverviewWorkItem | null>(null)
  const model = useOverviewModel()
  const requests = useInboxRequests(i18n.language)
  const inboxModel = useOverviewInboxModel(model, requests, tab === 'inbox' ? project : null)
  const away = useOverviewAwayCard(model, awaySince, returnedAt, watermark, dismissedIds)
  const projects = useMemo(() => {
    if (tab === 'inbox') return inboxModel.projects
    const options = new Map<string, OverviewInboxProjectOption>()
    for (const item of model.activeItems) {
      const existing = options.get(item.projectKey)
      if (existing) existing.count++
      else
        options.set(item.projectKey, {
          key: item.projectKey,
          name: item.projectName,
          isNoProject: !item.projectName,
          count: 1,
        })
    }
    return [...options.values()]
  }, [tab, model.activeItems, inboxModel.projects])
  const currentProject = projects.find((p) => p.key === project)
  const total = tab === 'inbox' ? inboxModel.totalCount : model.activeItems.length
  const projectItems = currentProject
    ? model.activeItems.filter((item) => item.projectKey === currentProject.key)
    : model.activeItems
  const count = (filter: StateFilter) =>
    filter === 'all'
      ? projectItems.length
      : projectItems.filter((item) => item.state === filter).length
  const active = count(state) ? state : 'all'
  const items =
    active === 'all' ? projectItems : projectItems.filter((item) => item.state === active)

  function handleWaiting(key?: string) {
    const item = key ? inboxModel.byKey.get(key) : inboxModel.waiting[0]
    if (!item) return
    useInboxUiStore.getState().selectInboxItem(item.key, {
      senderKey: item.senderKey,
      narrowOpen: true,
      showAllClear: false,
    })
    setTab('inbox')
  }

  function open(item: OverviewWorkItem) {
    if (item.state === 'wait') return handleWaiting(item.key)
    if (item.kind === 'flow') return openTask(item.id)
    if (item.kind === 'time') return openRoutine(item.id)
    const summary = item.activitySession?.node.summary
    if (!summary) return
    if (summary.origin === 'bot_main' && summary.bot?.botId)
      return openBotChat(summary.bot.botId, summary.id, null)
    openSession(summary.id, summary.projectPath)
  }

  return (
    <div className="k-ov-page" data-kettu-region="overview" data-narrow={narrow ? '' : undefined}>
      <TopBar className="k-ov-top">
        <SegmentedControl<OverviewTab>
          variant="tray"
          kind="tabs"
          size="md"
          value={tab}
          onChange={setTab}
          className="k-ov-seg app-region-no-drag"
          aria-label={t('overview.switcherLabel')}
          options={[
            { value: 'overview', label: t('overview.tabs.overview') },
            {
              value: 'inbox',
              label: (
                <span className="k-ov-seg__inbox">
                  <span>{t('overview.tabs.inbox')}</span>
                  {inboxModel.totalWaitingCount > 0 ? (
                    <span className="k-ov-seg__pill">{inboxModel.totalWaitingCount}</span>
                  ) : inboxModel.totalUnreadNewsCount > 0 ? (
                    <i className="k-ov-dot" aria-label={t('inbox.status.unread')} />
                  ) : null}
                </span>
              ),
            },
          ]}
        />

        <span className="flex-1" />

        {projects.length > 1 || currentProject ? (
          <div className="k-ov-top__right app-region-no-drag">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    className="k-ov-pick min-w-0"
                    aria-label={t('inbox.filter.ariaLabel')}
                    data-overview-inbox-project=""
                  />
                }
              >
                <span className="max-w-40 truncate" dir="auto">
                  {currentProject
                    ? (currentProject.name ?? t('overview.noProject'))
                    : t('inbox.filter.allProjects')}
                </span>
                <Icon icon={ArrowDown01Icon} size={13} stroke={2} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setProject(null)}>
                  <span className="flex-1">{t('inbox.filter.allProjects')}</span>
                  <span className="text-tertiary tabular-nums">{total}</span>
                  {!currentProject ? (
                    <span className="ml-1.5 inline-flex text-ink">
                      <Icon icon={Tick02Icon} size={13} stroke={2.4} />
                    </span>
                  ) : null}
                </DropdownMenuItem>
                {projects.map((proj) => {
                  const label = proj.isNoProject
                    ? t('overview.noProject')
                    : (proj.name ?? t('overview.noProject'))
                  const selected = currentProject?.key === proj.key
                  return (
                    <DropdownMenuItem key={proj.key} onClick={() => setProject(proj.key)}>
                      <span className="flex-1 truncate" dir="auto">
                        {label}
                      </span>
                      <span className="text-tertiary tabular-nums">{proj.count}</span>
                      {selected ? (
                        <span className="ml-1.5 inline-flex text-ink">
                          <Icon icon={Tick02Icon} size={13} stroke={2.4} />
                        </span>
                      ) : null}
                    </DropdownMenuItem>
                  )
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : null}
      </TopBar>
      {tab === 'inbox' ? (
        <div className="k-ov-two" data-kettu-region="overview-inbox">
          <PartBoundary>
            <OverviewInboxView model={inboxModel} narrow={narrow} />
          </PartBoundary>
        </div>
      ) : (
        <div className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col gap-3 p-4">
          {away && returnedAt && (
            <div className="max-h-[40%] shrink-0 overflow-y-auto p-1">
              <OverviewAwayCard
                away={away}
                returnedAt={returnedAt}
                onHandleWaiting={() => handleWaiting(away.waitingKey)}
                onOpenSummary={(summary) => {
                  openInboxSender(summary.senderKey, summary.messageId)
                }}
                onDismiss={() => dismiss(away.batchIds)}
              />
            </div>
          )}
          {items.length === 0 ? (
            <Empty data-kettu-region="overview-empty">
              <EmptyTitle>{t('overview.empty.title')}</EmptyTitle>
              <EmptyDescription>{t('overview.empty.body')}</EmptyDescription>
            </Empty>
          ) : (
            <>
              <div className="flex flex-wrap gap-1">
                {states.map(
                  (filter) =>
                    count(filter) > 0 && (
                      <Button
                        key={filter}
                        size="sm"
                        variant={active === filter ? 'secondary' : 'ghost'}
                        aria-pressed={active === filter}
                        onClick={() => setState(filter)}
                      >
                        {t(`overview.states.${filter}`)}{' '}
                        <span className="text-tertiary tabular-nums">{count(filter)}</span>
                      </Button>
                    ),
                )}
              </div>
              <VirtualRows
                key={JSON.stringify([active, project])}
                count={items.length}
                rowHeight={rowHeight}
                className="flex-1"
                glide={rowsGlide}
              >
                {(index) => {
                  const item = items[index]!
                  const status = overviewRowStatusLine(item, t)
                  const label = item.projectName ?? t('overview.noProject')
                  const place =
                    model.showHost || item.hostId
                      ? [hostName(item.hostId), label].join(' · ')
                      : label
                  const action =
                    item.canStop && item.state === 'run'
                      ? 'stop'
                      : item.canArchive
                        ? 'archive'
                        : null
                  return (
                    <div
                      key={item.key}
                      className="k-ov-row flex items-center gap-2 rounded-lg px-2"
                      style={{ height: `calc(${rowHeight}px * var(--ui-scale))` }}
                      data-state={item.state}
                    >
                      <button
                        type="button"
                        className="flex h-full min-w-0 flex-1 items-center gap-3 text-left"
                        onClick={() => open(item)}
                      >
                        <span className="k-ov-dot" />
                        <span className="flex min-w-0 flex-1 flex-col gap-1">
                          <span className="truncate text-ui font-medium" dir="auto">
                            {item.title}
                          </span>
                          <span
                            className="truncate text-hint text-secondary"
                            dir="auto"
                            title={status}
                          >
                            {place} · {status || t(`overview.states.${item.state}`)}
                          </span>
                        </span>
                        {item.stepProgress && !narrow && (
                          <span className="text-hint text-tertiary tabular-nums">
                            {item.stepProgress.done}/{item.stepProgress.total}
                          </span>
                        )}
                        <span className="shrink-0 text-hint text-secondary">
                          {t(`overview.states.${item.state}`)}
                        </span>
                      </button>
                      <div className="w-8 shrink-0">
                        {action && (
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t(`overview.actions.${action}`)}
                            title={t(`overview.actions.${action}`)}
                            onClick={() => {
                              if (action === 'stop') setStop(item)
                              else if (item.kind === 'flow')
                                void archivePickedWithUndo([], [item.id])
                              else void archivePickedWithUndo([item.id], [])
                            }}
                          >
                            <Icon
                              icon={action === 'stop' ? StopCircleIcon : Archive03Icon}
                              size={16}
                              stroke={1.9}
                            />
                          </Button>
                        )}
                      </div>
                    </div>
                  )
                }}
              </VirtualRows>
            </>
          )}
        </div>
      )}
      {stop && <OverviewStopDialog item={stop} onClose={() => setStop(null)} />}
    </div>
  )
}
