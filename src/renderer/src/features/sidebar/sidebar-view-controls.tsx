import { Cancel01Icon, FilterIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { formatSidebarFilterBarText } from '@shared/sidebar-view'
import { Button } from '@renderer/components/ui/button'
import { Glyph } from '@renderer/features/shell/glyph'
import { cn } from '@renderer/lib/utils'
import { clearSessionStatusFilters, useViewStore } from '@renderer/stores/view'

function useSidebarFilterText() {
  const { t } = useTranslation('sidebar')
  const sessionStatusFilters = useViewStore((s) => s.sessionStatusFilters)
  return formatSidebarFilterBarText(sessionStatusFilters, {
    names: {
      running: t('view.filters.running'),
      waiting: t('view.filters.waiting'),
      unread: t('view.filters.unread'),
    },
    separator: t('view.filterSeparator'),
    format: (joined) => joined,
  })
}

export function SidebarFilterBar({ className }: { className?: string }) {
  const { t } = useTranslation('sidebar')
  const filters = useSidebarFilterText()
  if (!filters) return null
  const summary = t('view.filterBar', { filters })

  return (
    <div role="status" data-sidebar-filter-bar="" className={cn('kettu-filter-bar', className)}>
      <Glyph icon={FilterIcon} size={12.5} className="kettu-filter-bar__icon" />
      <span className="kettu-filter-bar__text" title={summary}>
        {summary}
      </span>
      <button type="button" onClick={clearSessionStatusFilters} className="kettu-filter-bar__clear">
        {t('view.clear')}
      </button>
    </div>
  )
}

/** An empty host list has no heading menu left to turn off the project filter. */
export function ShowAllProjectsWhenEmpty() {
  const { t } = useTranslation('sidebar')
  const activeOnly = useViewStore((s) => s.activeProjectsOnly && !s.sessionStatusFilters.length)
  if (!activeOnly) return null
  return (
    <Button
      variant="quiet"
      size="xs"
      className="hidden self-start only:inline-flex"
      onClick={() => useViewStore.setState({ activeProjectsOnly: false })}
    >
      {t('view.showAllProjects')}
    </Button>
  )
}

/** The chip after the heading count lists and clears session status filters. */
export function FilterChip() {
  const { t } = useTranslation('sidebar')
  const text = useSidebarFilterText()
  if (!text) return null
  return (
    <span className="kettu-filter-chip" data-filter-chip="">
      <span className="kettu-filter-chip__text" title={text}>
        {text}
      </span>
      <button
        type="button"
        tabIndex={-1}
        aria-label={t('rowMenu.clearFilter')}
        title={t('rowMenu.clearFilter')}
        onClick={(event) => {
          event.stopPropagation()
          clearSessionStatusFilters()
        }}
        className="kettu-filter-chip__clear"
      >
        <Glyph icon={Cancel01Icon} size={10} />
      </button>
    </span>
  )
}
