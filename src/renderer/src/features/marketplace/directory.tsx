import { useEffect, useMemo, useState } from 'react'
import { useMarketplaceCatalogOffHere } from '@renderer/features/settings/use-cloud-off-here'
import { useHostScope } from '@renderer/stores/host-scope'
import { SEARCH_MAX } from '@renderer/stores/marketplace'
import type { DiscoverSources } from './discover-model'
import { kindScope, PACKS_SCOPE } from './kind-model'
import { KindPage } from './market-kind-page'
import { useCategorySort } from './market-sort-prefs'
import { MarketTrouble } from './market-trouble'

const SEARCH_DELAY_MS = 260

export function AppearanceCatalog({ query }: { query: string }) {
  const { useMarketplaceStore } = useHostScope()
  const catalogOff = useMarketplaceCatalogOffHere()
  const communityPages = useMarketplaceStore((s) => s.communityPages)
  const [sort] = useCategorySort('themes')
  const [q, setQuery] = useState(query.slice(0, SEARCH_MAX))
  useEffect(() => {
    const timer = setTimeout(() => setQuery(query.slice(0, SEARCH_MAX)), SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [query])
  const scopes = useMemo(
    () => [kindScope('themes', sort, q), q ? { ...PACKS_SCOPE, q } : PACKS_SCOPE],
    [sort, q],
  )
  useEffect(() => {
    const store = useMarketplaceStore.getState()
    if (!q) store.clearCommunitySearch()
    if (!catalogOff) for (const scope of scopes) store.ensureCommunity(scope)
  }, [catalogOff, useMarketplaceStore, scopes, q])

  const src = useMemo<DiscoverSources>(
    () => ({
      catalogOff,
      communityPages: catalogOff ? {} : communityPages,
      catalog: null,
      catalogPending: false,
      skills: null,
      skillsPending: false,
      workflows: [],
      workflowsPending: false,
      nativePlugins: [],
      search: null,
    }),
    [catalogOff, communityPages],
  )
  return (
    <KindPage
      kind="themes"
      src={src}
      query={q}
      trouble={<MarketTrouble scopes={scopes} pages={src.communityPages} />}
    />
  )
}
