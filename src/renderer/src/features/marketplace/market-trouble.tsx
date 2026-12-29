// The one line that says a part of the Marketplace could not be read. Whatever failed, it is a
// single bar with one way to try again, so trouble never pushes the page away.

import { useState } from 'react'
import { Alert02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Icon } from '@renderer/components/affect/app-shell'
import { useHostScope } from '@renderer/stores/host-scope'
import { communityScopeKey, type CommunityScope } from '@renderer/stores/marketplace'
import type { DiscoverSources } from './discover-model'
import { MarketButton } from './market-ui'

export function MarketTrouble({
  scopes,
  pages,
}: {
  scopes: readonly CommunityScope[]
  pages: DiscoverSources['communityPages']
}) {
  const { t } = useTranslation('marketplace')
  const { useMarketplaceStore } = useHostScope()
  const [busy, setBusy] = useState(false)
  const failed = scopes.filter((scope) => pages[communityScopeKey(scope)]?.error)
  if (!failed.length) return null
  const retry = () => {
    setBusy(true)
    const store = useMarketplaceStore.getState()
    void Promise.allSettled(failed.map((scope) => store.loadCommunity(scope, true))).finally(() =>
      setBusy(false),
    )
  }
  return (
    <div
      className="k-alert mkt-alert"
      data-tone="amber"
      role="status"
      title={failed.map((scope) => pages[communityScopeKey(scope)]?.error).join('\n')}
    >
      <Icon icon={Alert02Icon} size={16} />
      <div className="k-alert__body">
        <b>{t('market.failed.title')}</b>
        <small>{t('market.failed.line')}</small>
      </div>
      <MarketButton busy={busy} onClick={retry}>
        {t('market.failed.retry')}
      </MarketButton>
    </div>
  )
}
