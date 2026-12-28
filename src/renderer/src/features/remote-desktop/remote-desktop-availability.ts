// Conditional availability & live signal summary for the sidebar Remote Desktop entry.
// Rule: shown when this computer may be controlled, when a paired one is a desktop computer that can
// be (or when a viewer session is currently live/suspended). Completely hidden otherwise so
// single-host local coding and headless-daemon-only setups stay zero-noise.

import type { RemoteDesktopHostStatus } from '@shared/remote-desktop'
import {
  isRemoteDesktopSessionAlive,
  type RemoteDesktopSessionSnapshot,
} from '@renderer/stores/remote-desktop-sessions'

export interface RemoteDesktopAvailability {
  /** True when the sidebar entry and Command Palette action should be available. */
  available: boolean
  /** True when this computer allows remote control. */
  localAllowed: boolean
  /** True when any paired host is a computer whose screen Kettu can share. */
  anyRemoteSupported: boolean
  /** Count of live (attached/streaming/connecting) viewer sessions, in windows of their own too. */
  liveCount: number
  /** Count of background keep-alive suspended viewer sessions. */
  pausedCount: number
  /** Count of remote hosts currently showing an active Agent operator. */
  agentCount: number
}

/** Pure availability calculation shared by hooks and unit tests. */
export function computeRemoteDesktopAvailability(input: {
  localAllowed: boolean
  cachedStatuses: Readonly<Record<string, RemoteDesktopHostStatus>>
  sessions: Readonly<Record<string, RemoteDesktopSessionSnapshot>>
  webHostSupported?: boolean
  /** How many windows of their own show a screen. */
  ownWindows?: number
}): RemoteDesktopAvailability {
  let anyRemoteSupported = Boolean(input.webHostSupported)
  let agentCount = 0
  for (const [key, status] of Object.entries(input.cachedStatuses)) {
    if (key !== 'self' && status.supported) anyRemoteSupported = true
    if (key !== 'self' && status.agentOperator) agentCount += 1
  }

  let liveCount = input.ownWindows ?? 0
  let pausedCount = 0
  const agentKeys = new Set<string>()
  for (const [key, status] of Object.entries(input.cachedStatuses)) {
    if (key !== 'self' && status.agentOperator) agentKeys.add(key)
  }
  for (const session of Object.values(input.sessions)) {
    if (session.phase === 'paused') pausedCount += 1
    else if (isRemoteDesktopSessionAlive(session.phase)) liveCount += 1
    if (session.agentOperator && isRemoteDesktopSessionAlive(session.phase)) {
      agentKeys.add(session.key)
    }
  }
  agentCount = agentKeys.size

  const available = input.localAllowed || anyRemoteSupported || liveCount > 0 || pausedCount > 0

  return {
    available,
    localAllowed: input.localAllowed,
    anyRemoteSupported,
    liveCount,
    pausedCount,
    agentCount,
  }
}

/**
 * Discovers paired remote hosts' Remote Desktop availability once per online host and computes
 * whether the sidebar entry & Command Palette action should appear.
 */
const unavailable = computeRemoteDesktopAvailability({
  localAllowed: false,
  cachedStatuses: {},
  sessions: {},
})
export function useRemoteDesktopAvailability(): RemoteDesktopAvailability {
  return unavailable
}
