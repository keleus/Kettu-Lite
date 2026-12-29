import { create } from 'zustand'
import { layoutStorage } from '@renderer/lib/storage'

export type OverviewTab = 'overview' | 'inbox'

const TAB_STORAGE_KEY = 'kettu:overview:tab'
const AWAY_DISMISSED_KEY = 'kettu:overview:away-dismissed'

/** Minimum time away (window blurred or hidden) before the "While you were away" card can appear (15 minutes, aligned with iOS). */
export const OVERVIEW_AWAY_THRESHOLD_MS = 15 * 60 * 1000

interface AwayDismissedState {
  watermark: number
  ids: string[]
}

function readStoredTab(): OverviewTab {
  try {
    const raw = layoutStorage.getItem(TAB_STORAGE_KEY)
    if (raw === 'inbox' || raw === 'overview') return raw
  } catch {
    // Ignore storage read errors in restricted sandboxes.
  }
  return 'overview'
}

function writeStoredTab(tab: OverviewTab): void {
  try {
    layoutStorage.setItem(TAB_STORAGE_KEY, tab)
  } catch {
    // Ignore storage write errors.
  }
}

function readDismissedAway(): AwayDismissedState {
  try {
    const raw = layoutStorage.getItem(AWAY_DISMISSED_KEY)
    if (!raw) return { watermark: 0, ids: [] }
    const parsed = JSON.parse(raw) as Partial<AwayDismissedState>
    const watermark =
      typeof parsed.watermark === 'number' && Number.isFinite(parsed.watermark)
        ? parsed.watermark
        : 0
    const ids = Array.isArray(parsed.ids)
      ? parsed.ids.filter((id): id is string => typeof id === 'string').slice(-200)
      : []
    return { watermark, ids }
  } catch {
    return { watermark: 0, ids: [] }
  }
}

function writeDismissedAway(state: AwayDismissedState): void {
  try {
    layoutStorage.setItem(
      AWAY_DISMISSED_KEY,
      JSON.stringify({
        watermark: state.watermark,
        ids: state.ids.slice(-200),
      }),
    )
  } catch {
    // Ignore storage write errors.
  }
}

interface OverviewUiState {
  tab: OverviewTab
  project: string | null
  setProject(project: string | null): void
  /** Timestamp when the user went away, set on return if away >= threshold; null when none/dismissed. */
  awaySince: number | null
  /** Timestamp when the user returned from being away. */
  returnedAt: number | null
  /** Last observed departure timestamp while window is hidden/blurred. */
  leftAt: number | null
  /** Permanently dismissed watermark & item keys so the same batch never reappears. */
  dismissedWatermark: number
  dismissedAwayIds: string[]
  setTab(tab: OverviewTab): void
  noteWindowLeft(now?: number): void
  noteWindowReturned(now?: number, minAwayMs?: number): void
  dismissAwayBatch(itemIds: readonly string[], now?: number): void
}

const initialDismissed = readDismissedAway()

export const useOverviewUiStore = create<OverviewUiState>()((set, get) => ({
  tab: readStoredTab(),
  project: null,
  setProject: (project) => set({ project }),
  awaySince: null,
  returnedAt: null,
  leftAt: null,
  dismissedWatermark: initialDismissed.watermark,
  dismissedAwayIds: initialDismissed.ids,

  setTab(tab) {
    writeStoredTab(tab)
    set({ tab, project: null })
  },

  noteWindowLeft(now = Date.now()) {
    const state = get()
    if (state.leftAt !== null) return
    set({ leftAt: now })
  },

  noteWindowReturned(now = Date.now(), minAwayMs = OVERVIEW_AWAY_THRESHOLD_MS) {
    const state = get()
    if (state.leftAt === null) return
    const elapsed = now - state.leftAt
    if (elapsed >= minAwayMs) {
      set({ awaySince: state.leftAt, returnedAt: now, leftAt: null })
    } else {
      set({ leftAt: null })
    }
  },

  dismissAwayBatch(itemIds, now = Date.now()) {
    const state = get()
    const mergedIds = [...new Set([...state.dismissedAwayIds, ...itemIds])].slice(-200)
    const watermark = Math.max(state.dismissedWatermark, now)
    writeDismissedAway({ watermark, ids: mergedIds })
    set({
      awaySince: null,
      returnedAt: null,
      dismissedWatermark: watermark,
      dismissedAwayIds: mergedIds,
    })
  },
}))
