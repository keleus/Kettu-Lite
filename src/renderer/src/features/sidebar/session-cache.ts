import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import { isActivelyRunning, type SessionSummary } from '@shared/agent-host'
import { expiryOf, knownExpiry, type CachePhase, type KnownExpiry } from '@shared/prompt-cache'
import { useCachePhase, useNextCacheExpiry } from '@renderer/features/prompt-cache/cache-phase'
import { agentsOn, useAgentsStore } from '@renderer/stores/agents'
import { hostOfSession } from '@renderer/stores/sessions'

/**
 * What a row shows of its session's prompt cache: `none` when the session has no request on
 * record, else its phase; null while it runs, for a subagent, and while the lifetime is not known.
 */
export type SessionCache = { state: 'none' } | { state: CachePhase; cache: KnownExpiry } | null

export function useSessionCache(summary: SessionSummary | undefined): SessionCache {
  const hostId = summary ? hostOfSession(summary) : null
  const agentId = summary?.agentId ?? null
  const account = useAgentsStore((s) =>
    agentId ? (agentsOn(s, hostId).byId[agentId]?.account ?? null) : null,
  )
  const quiet = !summary || summary.origin === 'subagent' || isActivelyRunning(summary)
  const cache = quiet
    ? null
    : knownExpiry(expiryOf(summary.agentId, summary.cache, summary.model, account))
  const phase = useCachePhase(cache)
  if (quiet) return null
  if (!summary.cache) return { state: 'none' }
  return cache && phase ? { state: phase, cache } : null
}

/** The cache is known to be gone, so the row's agent mark turns grey. */
export const cacheGone = (cache: SessionCache): boolean =>
  cache?.state === 'none' || cache?.state === 'expired'

/** How a row names a cache that is gone, at the end of its accessible name and in its tooltip. */
export function useGoneLabel(cache: SessionCache): string | null {
  const { t } = useTranslation('sidebar')
  if (cache?.state === 'none') return t('indicator.noCache')
  if (cache?.state !== 'expired') return null
  return t(cache.cache.estimate ? 'indicator.cacheLikelyExpired' : 'indicator.cacheExpired')
}

const EMPTY_WARM: ReadonlySet<string> = new Set()

/** Use the same reported or estimated lifetime as the sidebar's cache indicator. */
export function useWarmSessions(
  summaries: readonly SessionSummary[],
  sideChats?: readonly SessionSummary[],
): ReadonlySet<string> {
  const candidates = useMemo(
    () =>
      (sideChats?.length ? [...summaries, ...sideChats] : summaries).filter(
        (s) => s.cache && s.archivedAt == null && s.origin !== 'subagent',
      ),
    [summaries, sideChats],
  )
  const expiries = useAgentsStore(
    useShallow((agents) =>
      candidates.map((summary) => {
        const { agentId, cache, model } = summary
        const account = agentsOn(agents, hostOfSession(summary)).byId[agentId]?.account ?? null
        return expiryOf(agentId, cache, model, account)?.expiresAt ?? 0
      }),
    ),
  )
  const next = useNextCacheExpiry(expiries)
  return useMemo(() => {
    if (next === null) return EMPTY_WARM
    const ids = new Set<string>()
    for (const [i, at] of expiries.entries()) {
      if (at >= next) ids.add(candidates[i]!.id)
    }
    return ids
  }, [candidates, expiries, next])
}
