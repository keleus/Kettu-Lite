import { DEFAULT_SETTINGS, type SettingsFile } from '@shared/settings'
import type { OtherScope } from './host-scope'
import { useSettingsStore } from './settings-store'

// The view store needs the cached settings without initializing the host services it feeds.
export const scopes = new Map<string, OtherScope>()

/** Reads a host's settings without starting a remote connection. */
export function cachedHostSettingsStateOf(hostId: string | null): {
  settings: SettingsFile
  loaded: boolean
} {
  const store = hostId === null ? useSettingsStore : scopes.get(hostId)?.scope.useSettingsStore
  if (!store) return { settings: DEFAULT_SETTINGS, loaded: false }
  const { settings, loaded } = store.getState()
  return { settings, loaded }
}
