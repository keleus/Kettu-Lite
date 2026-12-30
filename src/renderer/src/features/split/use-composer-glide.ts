import { useLayoutEffect, useRef, type RefObject } from 'react'
import { animate } from 'motion/mini'
import { onAppEvent } from '@renderer/app/events'
import { openGlide } from '@renderer/lib/motion'
import { usePendingSession } from '@renderer/stores/pending-sessions'
import { usePrefersReducedMotion } from '@renderer/stores/settings'
import type { PaneView } from './layout'

interface Glide {
  from: DOMRect
  pendingId: string
  sessionId: string | null
  started: number | null
}

/** The pane survives both composer replacements, even when the host answers mid-glide. */
export function useComposerGlide(
  pane: RefObject<HTMLElement | null>,
  paneId: string,
  view: PaneView,
): void {
  const reduced = usePrefersReducedMotion()
  const pendingId = usePendingSession((s) => s.byPane[paneId])
  const sessionId = view.kind === 'session' ? view.sessionId : null
  const glide = useRef<Glide | null>(null)

  useLayoutEffect(() => {
    if (reduced || sessionId !== null) return
    return onAppEvent((event) => {
      if (event.kind !== 'composer-handoff' || event.paneId !== paneId) return
      if (event.sessionId !== null) {
        if (glide.current?.pendingId === event.pendingId) glide.current.sessionId = event.sessionId
        return
      }
      const draft = pane.current?.querySelector('[data-composer][data-variant="new"]')
      const from = draft?.getBoundingClientRect()
      if (from?.width && from.height) {
        glide.current = { from, pendingId: event.pendingId, sessionId: null, started: null }
      }
    })
  }, [pane, paneId, reduced, sessionId])

  useLayoutEffect(() => {
    const move = glide.current
    if (!move) return
    if (sessionId || reduced || !pendingId) glide.current = null
    if (reduced || (sessionId ? move.sessionId !== sessionId : move.pendingId !== pendingId)) return
    const target = pane.current?.querySelector<HTMLElement>(
      sessionId
        ? '[data-kept-slot="active"] .ks-composer-column .kettu-composer'
        : ':scope > .ks-session .ks-composer-column .kettu-composer',
    )
    if (!target) return
    const now = performance.now()
    move.started ??= now
    const elapsed = (now - move.started) / 1000
    if (elapsed >= openGlide.duration) return

    const to = target.getBoundingClientRect()
    const { from } = move
    if (!to.width || !to.height || from.top >= to.top) return
    const x = from.left + (from.width - to.width) / 2 - to.left
    const y = from.top - to.top
    const start = `translate3d(${x}px, ${y}px, 0) scaleX(${from.width / to.width})`
    // Apply the elapsed time before paint so the live composer never visits the start again.
    const animation = animate(
      target,
      { transform: [start, 'none'] },
      { duration: openGlide.duration, ease: openGlide.ease, delay: -elapsed },
    )
    void animation.then(() => target.style.removeProperty('transform'))
    return () => animation.cancel()
  }, [pane, pendingId, reduced, sessionId])
}
