import { useCallback, useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { AutoExpandDepth, AutoExpandTools, ThoughtExpandMode } from '@shared/settings'
import type { ThreadEntry } from '@shared/thread'
import type { ToolCallStatus } from '@renderer/components/affect/tool-call-card'
import { thoughtHasBody } from '@renderer/lib/thought-title'
import { useSettingsStore } from '@renderer/stores/settings'

// Longer than an opening's entrance plays (session.css), so its class outlasts it.
const ENTRANCE_MS = 600

export interface ThreadExpandPrefs {
  autoExpandTools: AutoExpandTools
  autoExpandDepth: AutoExpandDepth
  thoughtExpand: ThoughtExpandMode
}

export function useThreadExpandPrefs(): ThreadExpandPrefs {
  return useSettingsStore(
    useShallow((s) => ({
      autoExpandTools: s.settings.thread.autoExpandTools,
      autoExpandDepth: s.settings.thread.autoExpandDepth,
      thoughtExpand: s.settings.thread.thoughtExpand,
    })),
  )
}

export function expandPrefsKey(prefs: ThreadExpandPrefs): string {
  return `${prefs.autoExpandTools}:${prefs.autoExpandDepth}:${prefs.thoughtExpand}`
}

export function shouldExpandThought(
  mode: ThoughtExpandMode,
  thought: { markdown: string } | string,
): boolean {
  return mode === 'expanded' || (mode === 'withBody' && thoughtHasBody(thought))
}

type RunItem = {
  kind: ThreadEntry['kind']
  facts?: { status: ToolCallStatus } | null
  hasThoughtBody: boolean
}

function shouldAutoExpandRun(entries: readonly RunItem[], prefs: ThreadExpandPrefs): boolean {
  return entries.some((entry) => {
    if (entry.kind === 'notice') return false
    if (entry.kind === 'thought') {
      return (
        prefs.thoughtExpand === 'expanded' ||
        (prefs.thoughtExpand === 'withBody' && entry.hasThoughtBody)
      )
    }
    return (
      prefs.autoExpandTools === 'all' ||
      (prefs.autoExpandTools === 'failed' &&
        entry.kind === 'tool' &&
        entry.facts?.status === 'error')
    )
  })
}

// Only the group responds to the list preference. A manually opened card keeps its state.
export function useGroupExpansion(
  prefs: ThreadExpandPrefs,
  revealNonce: number,
  run?: { items: readonly RunItem[]; enabled: boolean },
) {
  const expandSteps = useSettingsStore((s) => s.settings.thread.autoExpandSteps)
  const autoOpen = run
    ? run.enabled && (expandSteps || shouldAutoExpandRun(run.items, prefs))
    : expandSteps || prefs.autoExpandTools === 'all'
  return useAutoExpand(autoOpen, `${expandPrefsKey(prefs)}:${expandSteps}`, revealNonce)
}

export function shouldAutoExpandStep(
  entry: ThreadEntry,
  status: ToolCallStatus,
  prefs: ThreadExpandPrefs,
): boolean {
  if (entry.kind === 'thought') return shouldExpandThought(prefs.thoughtExpand, entry)
  if (entry.kind !== 'tool') return false
  if (prefs.autoExpandTools === 'none' || prefs.autoExpandDepth === 'groups') return false
  return prefs.autoExpandTools === 'all' || status === 'error'
}

export function shouldAutoExpandFull(status: ToolCallStatus, prefs: ThreadExpandPrefs): boolean {
  if (prefs.autoExpandTools === 'none' || prefs.autoExpandDepth !== 'full') return false
  return prefs.autoExpandTools === 'all' || status === 'error'
}

/**
 * Tracks a collapsible card or group with auto-expand preferences: content mounts lazily once
 * first opened and stays mounted so closing animates smoothly. Changing the user's thread expand
 * settings resets the state to match; manual clicks stay respected across status updates.
 */
export function useAutoExpand(
  autoOpen: boolean,
  prefKey?: string,
  forceOpenNonce = 0,
): {
  open: boolean
  opened: boolean
  onOpenChange: (open: boolean) => void
  opening: boolean
} {
  const initialOpen = autoOpen || forceOpenNonce > 0
  const [open, setOpen] = useState(initialOpen)
  const [opened, setOpened] = useState(initialOpen)
  const [opening, setOpening] = useState(false)
  const [userToggled, setUserToggled] = useState(false)
  const [seenAuto, setSeenAuto] = useState(autoOpen)
  const [seenPref, setSeenPref] = useState(prefKey)
  const [seenForce, setSeenForce] = useState(forceOpenNonce)
  const timer = useRef<number | undefined>(undefined)

  if (prefKey !== seenPref) {
    setSeenPref(prefKey)
    setSeenAuto(autoOpen)
    setUserToggled(false)
    setOpen(autoOpen || forceOpenNonce > 0)
    if (autoOpen || forceOpenNonce > 0) setOpened(true)
  } else if (autoOpen !== seenAuto) {
    setSeenAuto(autoOpen)
    if (!userToggled) {
      setOpen(autoOpen)
      if (autoOpen) setOpened(true)
    }
  }
  if (forceOpenNonce !== seenForce) {
    setSeenForce(forceOpenNonce)
    if (forceOpenNonce > 0) {
      setOpen(true)
      setOpened(true)
    }
  }

  const onOpenChange = useCallback((next: boolean) => {
    setUserToggled(true)
    setOpen(next)
    if (next) setOpened(true)
    window.clearTimeout(timer.current)
    setOpening(next)
    if (next) timer.current = window.setTimeout(() => setOpening(false), ENTRANCE_MS)
  }, [])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return { open, opened, onOpenChange, opening }
}
