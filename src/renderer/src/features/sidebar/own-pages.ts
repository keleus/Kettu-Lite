// Kettu's own pages of the sidebar, as entries of the slot plugins add theirs to.

import { KanbanIcon, PieChartIcon, TimeScheduleIcon } from '@hugeicons/core-free-icons'
import type { OwnPage } from '@renderer/features/slots/own-types'
import { i18n } from '@renderer/lib/i18n'
import { openOverview, openRoutines, openUsage } from '@renderer/stores/view'

export const KETTU_PAGES: readonly OwnPage[] = [
  {
    key: 'overview',
    icon: KanbanIcon,
    label: () => i18n.t('sidebar:nav.overview'),
    open: openOverview,
    shows: (main) => main.kind === 'overview',
  },
  {
    key: 'routines',
    icon: TimeScheduleIcon,
    label: () => i18n.t('sidebar:nav.routines'),
    open: openRoutines,
    shows: (main) => main.kind === 'routines' || main.kind === 'routine',
  },
  {
    key: 'usage',
    icon: PieChartIcon,
    label: () => i18n.t('usage:nav.usage'),
    open: openUsage,
    shows: (main) => main.kind === 'usage',
  },
]
