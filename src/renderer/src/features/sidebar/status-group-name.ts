import type { TFunction } from 'i18next'
import { DEFAULT_GROUP_IDS, type StatusGroup } from '@renderer/stores/sidebar-display'

export function statusGroupName(group: StatusGroup, t: TFunction<'sidebar'>): string {
  const builtin = DEFAULT_GROUP_IDS.find((id) => id === group.id)
  return group.name ?? (builtin ? t(`view.status.${builtin}`) : '')
}
