// Keep existing local item links, host selection and imports without opening a catalog.
import './market-styles'
import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { TopBar } from '@renderer/features/shell/top-bar'
import { lazyPart } from '@renderer/components/lazy-part'
import { PartBoundary } from '@renderer/components/part-boundary'
import {
  setMarketplaceSubtab,
  type MarketplaceInstalledTab,
  type MarketplaceTab,
  type SessionView,
} from '@renderer/stores/view'
import { InstalledView } from './lazy-views'
import { MarketButton } from './market-ui'
import { MarketAway } from './parts'
import { css as integrationsCss } from '@renderer/components/affect/integrations'
import { css as generalCss } from '@renderer/components/affect/settings-general'
import { css as securityCss } from '@renderer/components/affect/settings-security'
import { AgentMarkHost } from '@renderer/components/agents/agent-mark-host'
import { SHEET_BODY } from '@renderer/features/shell/sheet'
import { usePersistentStyles, type PersistentStyleSheet } from '@renderer/lib/persistent-styles'
import { cn } from '@renderer/lib/utils'
import {
  HostScopeContext,
  LOCAL_SCOPE,
  loadHostThemes,
  scopeOfHost,
  useHostScope,
} from '@renderer/stores/host-scope'
import { useWorkflowsStore, workflowsKey } from '@renderer/stores/workflows'
import { SkillSheetHost } from './skill-sheet'
import { BotAvatarChooserHost } from './bot-avatar-chooser'
import { useMarketAddController } from './market-add-host'
import { MarketplaceScopeContext, useResolvedMarketplaceScope } from './multi-host'
const loadListingPage = () => import('./listing')

const ListingPage = lazyPart(() =>
  loadListingPage().then((module) => ({ default: module.ListingPage })),
)

const MARKETPLACE_STYLES: readonly PersistentStyleSheet[] = [
  { id: 'ui-settings-general', css: generalCss },
  { id: 'ui-settings-security', css: securityCss },
  { id: 'ui-screen-integrations', css: integrationsCss },
]

export default function MarketplacePage({
  item,
  subtab,
  hostId,
  from,
}: {
  item: string | null
  tab: MarketplaceTab
  subtab?: MarketplaceInstalledTab
  hostId?: string | null
  from?: SessionView
}) {
  const scopeInfo = useResolvedMarketplaceScope(hostId)
  const scope = useMemo(
    () => (scopeInfo.chosenHostId === null ? LOCAL_SCOPE : scopeOfHost(scopeInfo.chosenHostId)),
    [scopeInfo.chosenHostId],
  )

  usePersistentStyles(MARKETPLACE_STYLES)

  return (
    <HostScopeContext.Provider value={scope}>
      <AgentMarkHost.Provider value={scope.hostId}>
        <MarketplaceScopeContext.Provider value={scopeInfo}>
          <MarketplaceShell item={item} subtab={subtab} hostId={hostId} from={from} />
        </MarketplaceScopeContext.Provider>
      </AgentMarkHost.Provider>
    </HostScopeContext.Provider>
  )
}

function MarketplaceShell({
  item,
  subtab = 'all',
  hostId,
  from,
}: {
  item: string | null
  subtab?: MarketplaceInstalledTab
  hostId?: string | null
  from?: SessionView
}) {
  const { t } = useTranslation('marketplace')
  const scope = useHostScope()
  const add = useMarketAddController()
  const local = scope.useMarketplaceStore
  const reading = local((s) => s.checkingUpdates)
  const at = local((s) => s.lastCheckedAt)
  useEffect(() => {
    const store = local.getState()
    store.visitAuxiliary({ installed: true, item: Boolean(item) })
    if (!store.plugins) void store.loadPlugins()
    void store.loadBuiltinSkills()
    if (!store.skills) void store.loadSkills(false, true)
    const workflows = useWorkflowsStore.getState()
    if (!workflows.byHost[workflowsKey(scope.hostId)]) void workflows.load(scope.hostId)
    void loadHostThemes(scope.hostId)
  }, [scope, local, item])
  return (
    <div className="mkt">
      <TopBar className="pr-2.5">
        <div className="mkt-top">
          <span className="flex-1">{t('market.nav.installed')}</span>
          <MarketButton className="app-region-no-drag" onClick={() => add.openAdd()}>
            {t('market.nav.add')}
          </MarketButton>
        </div>
      </TopBar>
      <div className={cn('mkt-body', SHEET_BODY)}>
        <div className="k-mkt-scroll" key={item ?? subtab}>
          <div className="mkt-col mkt-page">
            <MarketAway>
              <PartBoundary>
                {item ? (
                  <ListingPage
                    item={item}
                    tab="installed"
                    subtab={subtab}
                    hostId={hostId}
                    from={from}
                  />
                ) : (
                  <InstalledView
                    shows={subtab}
                    onShow={setMarketplaceSubtab}
                    onImport={add.openImportAgents}
                    check={{
                      at,
                      running: reading,
                      disabled: false,
                      start: () =>
                        void local.getState().checkAllUpdates({
                          hasSkills:
                            scope.useSettingsStore.getState().settings.marketplace.skills.length >
                            0,
                        }),
                    }}
                  />
                )}
              </PartBoundary>
            </MarketAway>
          </div>
          <SkillSheetHost />
          <BotAvatarChooserHost />
          {add.dialogs}
        </div>
      </div>
    </div>
  )
}
