import '../marketplace/market-styles'
import { useEffect } from 'react'
import { PaintBoardIcon, PlusSignIcon, Search01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Icon } from '@renderer/components/affect/app-shell'
import { AgentMarkHost } from '@renderer/components/agents/agent-mark-host'
import { lazyPart } from '@renderer/components/lazy-part'
import { PartBoundary } from '@renderer/components/part-boundary'
import { BotAvatarChooserHost } from '@renderer/features/marketplace/bot-avatar-chooser'
import { AppearanceCatalog } from '@renderer/features/marketplace/directory'
import { InstalledView } from '@renderer/features/marketplace/lazy-views'
import { useLinkHeld } from '@renderer/features/marketplace/link-held'
import { useMarketAddController } from '@renderer/features/marketplace/market-add-host'
import {
  MarketplaceScopeContext,
  useResolvedMarketplaceScope,
} from '@renderer/features/marketplace/multi-host'
import { MarketAway } from '@renderer/features/marketplace/parts'
import { useAvatarPacksStore } from '@renderer/stores/avatar-packs'
import {
  HostScopeContext,
  loadHostThemes,
  scopeOfHost,
  useHostScope,
} from '@renderer/stores/host-scope'
import {
  appearanceRoute,
  openAppearanceLibrary,
  settingsBack,
  type AppearanceTab,
} from '@renderer/stores/view'
import { useHostAway } from '@renderer/stores/window-host'
import { Segmented, SetButton } from './controls'
import { ItemPageHeader } from './rows'

const ListingPage = lazyPart(() =>
  import('@renderer/features/marketplace/listing').then(({ ListingPage }) => ({
    default: ListingPage,
  })),
)

export default function AppearanceLibrary({ location }: { location: string }) {
  const route = appearanceRoute(location)
  const info = useResolvedMarketplaceScope(route?.hostId ?? null)
  const scope = scopeOfHost(info.chosenHostId)
  return (
    <HostScopeContext.Provider value={scope}>
      <AgentMarkHost.Provider value={scope.hostId}>
        <MarketplaceScopeContext.Provider value={info}>
          <div className="mkt h-auto! @container/ui-as-main">
            <Library tab={route?.tab ?? 'installed'} item={route?.item ?? null} />
            <BotAvatarChooserHost />
          </div>
        </MarketplaceScopeContext.Provider>
      </AgentMarkHost.Provider>
    </HostScopeContext.Provider>
  )
}

function Library({ tab, item }: { tab: AppearanceTab; item: string | null }) {
  const { t } = useTranslation(['settings', 'marketplace'])
  const { hostId, useMarketplaceStore } = useHostScope()
  const held = useLinkHeld(item)
  const offline = useHostAway(hostId) !== null
  const query = useMarketplaceStore((s) => s.query)
  const add = useMarketAddController()
  const installed = tab === 'installed'
  useEffect(() => {
    if (held || offline) return
    void loadHostThemes(hostId)
    void useAvatarPacksStore.getState().refresh(hostId)
    void useMarketplaceStore.getState().loadCommunityInstalled()
  }, [hostId, useMarketplaceStore, held, offline])
  if (item)
    return (
      <PartBoundary>
        <ListingPage item={item} tab={tab} />
      </PartBoundary>
    )
  const changeTab = (next: AppearanceTab) => {
    useMarketplaceStore.setState({ query: '' })
    openAppearanceLibrary(next, hostId)
  }
  return (
    <>
      <ItemPageHeader
        item="theme-library"
        back={t('sections.appearance')}
        onBack={settingsBack}
        title={t('appearance.theme.library')}
        icon={<Icon icon={PaintBoardIcon} size={20} />}
        actions={
          <SetButton
            data-add-appearance=""
            disabled={offline}
            onClick={add.openAdd}
            icon={<Icon icon={PlusSignIcon} size={14} />}
          >
            {t('marketplace:market.nav.add')}
          </SetButton>
        }
      />
      <MarketAway>
        <div data-appearance-tabs="" className="my-4 flex flex-wrap items-center gap-2">
          <Segmented<AppearanceTab>
            label={t('appearance.theme.library')}
            value={tab}
            size="md"
            options={[
              { value: 'installed', label: t('marketplace:market.nav.installed') },
              { value: 'themes', label: t('marketplace:market.library') },
            ]}
            onChange={changeTab}
          />
          {!installed && (
            <label className="mkt-find">
              <Icon icon={Search01Icon} size={14} />
              <input
                type="search"
                value={query}
                placeholder={t('marketplace:market.nav.search')}
                aria-label={t('marketplace:market.nav.search')}
                onChange={(event) => useMarketplaceStore.setState({ query: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && query) {
                    event.stopPropagation()
                    useMarketplaceStore.setState({ query: '' })
                  }
                }}
              />
            </label>
          )}
        </div>
        {installed ? (
          <PartBoundary>
            <InstalledView />
          </PartBoundary>
        ) : (
          <AppearanceCatalog query={query.trim()} />
        )}
      </MarketAway>
      {add.dialogs}
    </>
  )
}
