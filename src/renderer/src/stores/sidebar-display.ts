export const SIDEBAR_GROUPINGS = ['project', 'project-status', 'status-project', 'status'] as const
export type SidebarGrouping = (typeof SIDEBAR_GROUPINGS)[number]

// Keep existing per-device settings in days, including the shorter windows.
export const FOLD_DAYS = [6 / 24, 12 / 24, 1, 3, 7, 14, 30, 0] as const
export type FoldDays = (typeof FOLD_DAYS)[number]

export function readSidebarGrouping(value: unknown): SidebarGrouping {
  return SIDEBAR_GROUPINGS.find((mode) => mode === value) ?? 'project'
}

export function readFoldDays(value: unknown): FoldDays {
  return FOLD_DAYS.find((days) => days === value) ?? 1
}

export const SESSION_STATES = [
  'waiting',
  'running',
  'unread',
  'warm',
  'scheduled',
  'quota',
  'other',
] as const
export type SessionState = (typeof SESSION_STATES)[number]
export const DEFAULT_GROUP_IDS = ['active', 'deferred', 'other'] as const

export interface StatusGroup {
  id: string
  /** Built-in names stay localized until edited. */
  name?: string
  states: SessionState[]
}

export const DEFAULT_STATUS_GROUPS: StatusGroup[] = [
  { id: 'active', states: ['waiting', 'running', 'unread', 'warm'] },
  { id: 'deferred', states: ['scheduled', 'quota'] },
  { id: 'other', states: ['other'] },
]

export function readStatusGroups(value: unknown): StatusGroup[] {
  if (!Array.isArray(value) || !value.length || value.length > SESSION_STATES.length) {
    return DEFAULT_STATUS_GROUPS
  }
  const ids = new Set<string>()
  const customIds = SESSION_STATES.map((_, i) => `group-${i + 1}`)
  const remaining = new Set<string>(SESSION_STATES)
  const groups: StatusGroup[] = []
  for (const item of value) {
    const id = item?.id
    const name = typeof item?.name === 'string' ? item.name.trim() : ''
    if (
      typeof id !== 'string' ||
      ids.has(id) ||
      (!DEFAULT_GROUP_IDS.some((key) => key === id) && (!customIds.includes(id) || !name)) ||
      !Array.isArray(item.states) ||
      !item.states.length ||
      !item.states.every((key: string) => remaining.delete(key))
    )
      return DEFAULT_STATUS_GROUPS
    ids.add(id)
    groups.push({ id, name: name || undefined, states: item.states })
  }
  // Earlier layouts had no cache state. Keep their names, order and assignments.
  if (remaining.size === 1 && remaining.has('warm')) {
    const target =
      groups.find((group) => group.id === 'active') ??
      groups.find((group) => group.states.includes('running'))!
    target.states = [...target.states, 'warm']
    return groups
  }
  return remaining.size ? DEFAULT_STATUS_GROUPS : groups
}
