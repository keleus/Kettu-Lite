// Terminal and device references available to the composer.

import { useMemo } from 'react'
import { type BrowserTab, type SessionBrowserTab } from '@shared/browser'
import { useDevicesStore } from '@renderer/stores/devices'
import { mentionTerminalsOf, useTerminalsStore } from '@renderer/stores/terminals'
import { panelSession } from '@renderer/stores/view'
import { surfaceMention, type MentionItem, type MentionSurfaces } from './chips'

/** A browser tab row offered in the composer's `@` mention popover. */
export interface BrowserTabMentionRow {
  browserTab: true
  id: string
  name: string
  url: string | null
  active: boolean
  /** The token inserted after `@`, e.g. `page:t1`. */
  mention: string
}

type ListedBrowserTab = Pick<BrowserTab | SessionBrowserTab, 'id' | 'title' | 'url'> & {
  active: boolean
}

/**
 * Resolves the browser tabs to show and mention for a session: local Electron tabs when this
 * window holds any for the session, otherwise tabs reported to the session's agent host.
 */
export function effectiveBrowserTabs(
  local: { tabs: readonly BrowserTab[]; selected: string | null } | undefined,
  reported: readonly SessionBrowserTab[] | undefined,
): ListedBrowserTab[] {
  if (local && local.tabs.length > 0) {
    return local.tabs.map((tab) => ({
      id: tab.id,
      title: tab.title,
      url: tab.url,
      active: tab.id === local.selected,
    }))
  }
  return (reported ?? []).map((tab) => ({
    id: tab.id,
    title: tab.title,
    url: tab.url,
    active: tab.active,
  }))
}

function devicesOf(sessionId: string | null): MentionItem[] {
  if (!sessionId) return []
  return useDevicesStore
    .getState()
    .devices.filter((device) => device.sessionId === sessionId)
    .map((device) => ({ id: device.id, name: device.name }))
}

/** Filters a session's browser tabs for the composer `@` mention query. */
export function matchBrowserTabMentions(
  tabs: readonly ListedBrowserTab[],
  query: string,
): BrowserTabMentionRow[] {
  const needle = query.trim().toLowerCase()
  const rows: BrowserTabMentionRow[] = []
  for (const tab of tabs) {
    const name = tab.title || tab.url || tab.id
    const mention = surfaceMention('page', tab.id).slice(1)
    if (needle !== '') {
      const hay = `${name}\n${tab.url ?? ''}\n${mention}\npage browser tab`.toLowerCase()
      if (!hay.includes(needle)) continue
    }
    rows.push({
      browserTab: true,
      id: tab.id,
      name,
      url: tab.url,
      active: tab.active,
      mention,
    })
  }
  return rows
}

export function mentionSurfacesOf(panel: string | null): MentionSurfaces {
  const sessionId = panel ? panelSession(panel) : null
  return {
    terminal: mentionTerminalsOf(useTerminalsStore.getState().byId, panel),
    page: [],
    device: devicesOf(sessionId),
  }
}

/** `mentionSurfacesOf` as a hook, which changes only when what it lists changes. */
export function useMentionSurfaces(panel: string | null): MentionSurfaces {
  const sessionId = panel ? panelSession(panel) : null
  const terminals = useTerminalsStore((s) => JSON.stringify(mentionTerminalsOf(s.byId, panel)))
  const devices = useDevicesStore((s) =>
    JSON.stringify(
      sessionId
        ? s.devices.filter((d) => d.sessionId === sessionId).map((d) => [d.id, d.name])
        : [],
    ),
  )
  return useMemo(() => {
    const items = (json: string) =>
      (JSON.parse(json) as [string, string][]).map(([id, name]) => ({ id, name }))
    return {
      terminal: JSON.parse(terminals) as MentionItem[],
      page: [],
      device: items(devices),
    }
  }, [terminals, devices])
}
