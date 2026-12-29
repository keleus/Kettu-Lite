import { Cancel01Icon, FilterIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { formatSidebarFilterBarText } from '@shared/sidebar-view'
import { Glyph } from '@renderer/features/shell/glyph'
import { cn } from '@renderer/lib/utils'
import { clearSessionStatusFilters, useViewStore } from '@renderer/stores/view'

function useSidebarFilterText() {
  const activeOnly = useViewStore((s) => s.activeProjectsOnly)
  const { t } = useTranslation('sidebar')
  const sessionStatusFilters = useViewStore((s) => s.sessionStatusFilters)
  const summary = formatSidebarFilterBarText(sessionStatusFilters, {
    names: {
      running: t('view.filters.running'),
      waiting: t('view.filters.waiting'),
      unread: t('view.filters.unread'),
    },
    separator: t('view.filterSeparator'),
    format: (joined) => joined,
  })
  return [activeOnly && t('view.activeProjects'), summary]
    .filter(Boolean)
    .join(t('view.filterSeparator'))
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

/** While Show only is on, a faint chip after the heading's count names the filter, × clears it. */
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
