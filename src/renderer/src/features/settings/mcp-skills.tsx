import '../marketplace/market-styles'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useHostScope } from '@renderer/stores/host-scope'
import { openMarketplace } from '@renderer/stores/view'
import { BuiltInPage } from '../marketplace/builtin'
import { MarketButton } from '../marketplace/market-ui'

export default function McpSkills() {
  const { t } = useTranslation('marketplace')
  const { hostId, useMcpStore, useMarketplaceStore } = useHostScope()
  useEffect(() => {
    void useMcpStore.getState().load()
    const local = useMarketplaceStore.getState()
    void local.loadBuiltinSkills()
    void local.loadMcpToolChanges()
  }, [useMcpStore, useMarketplaceStore])
  return (
    <div className="mkt h-auto! gap-3">
      <div className="flex flex-wrap gap-2">
        {(['mcp', 'skills'] as const).map((subtab) => (
          <MarketButton
            key={subtab}
            data-local-library={subtab}
            onClick={() => openMarketplace({ tab: 'installed', subtab, hostId })}
          >
            {t(`builtinPage.manage.${subtab}`)}
          </MarketButton>
        ))}
      </div>
      <div className="mkt-list">
        <BuiltInPage />
      </div>
    </div>
  )
}
