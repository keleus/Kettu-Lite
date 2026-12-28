// Which page an item of the Marketplace opens, by its key: a listing, what is installed, a
// publisher, the user's own work or a link someone shared.

import { useTranslation } from 'react-i18next'
import { backTo } from '@renderer/app/history'
import {
  openMarketplace,
  openSession,
  type MarketplaceInstalledTab,
  type MarketplaceTab,
  type SessionView,
} from '@renderer/stores/view'
import { ComparePage } from './compare-page'
import { ItemFrame, ItemGone, type ItemBack } from './item-frame'
import { MarketButton } from './market-ui'
import { parseItem } from './model'
import { NativePluginHome } from './native-plugin-home'
import { parseNativePluginItemKey } from './native-plugin-hooks'
import { PluginHome } from './plugin-home'
import { isCompareItem } from './published-keys'
import { ServerPage } from './server-page'
import { SkillPage } from './skill-page'
import { ThemeHome } from './theme-home'
import { useBackLabel } from './use-item-back'
import { WorkflowListing } from './workflow-listing'

/** Returns to the source directory tab, preserving subtab and scroll position under the global host scope. */
function leave(tab: MarketplaceTab, subtab?: MarketplaceInstalledTab): void {
  backTo(
    {
      kind: 'marketplace',
      ...(tab !== 'all' ? { tab } : {}),
      ...(tab === 'installed' && subtab ? { subtab } : {}),
    },
    () =>
      openMarketplace({
        tab,
        ...(tab === 'installed' ? { subtab } : {}),
        restoreScroll: true,
      }),
  )
}

/** A plugin page's Back to the session whose side panel opened it. */
function returnTo(session: SessionView): void {
  backTo(session, () => openSession(session.sessionId, session.projectPath))
}

/**
 * A listing by its view's `item`: a plugin's, an MCP server's, a skill's or a workflow's. A plugin
 * page opened `from` a session's side panel goes back to that session.
 */
export function ListingPage({
  item,
  tab,
  subtab,
  from,
}: {
  item: string
  tab: MarketplaceTab
  subtab?: MarketplaceInstalledTab
  hostId?: string | null
  from?: SessionView
}) {
  const { t } = useTranslation('marketplace')
  const ref = parseItem(item)
  const back = () => leave(tab, subtab)
  const way: ItemBack = { label: useBackLabel(tab), onBack: back }
  if (isCompareItem(item)) return <ComparePage back={back} />
  const nativeId = parseNativePluginItemKey(item)
  if (nativeId) return <NativePluginHome id={nativeId} tab={tab} back={back} />
  if (ref?.kind === 'plugin') {
    return from ? (
      <PluginHome
        id={ref.id}
        tab={tab}
        back={() => returnTo(from)}
        backLabel={t('listing.backToSession')}
      />
    ) : (
      <PluginHome id={ref.id} tab={tab} back={back} />
    )
  }
  if (ref?.kind === 'skill') return <SkillPage id={ref.id} tab={tab} back={way} />
  if (ref?.kind === 'workflow') return <WorkflowListing id={ref.id} tab={tab} back={back} />
  if (ref?.kind === 'theme') return <ThemeHome id={ref.id} tab={tab} back={back} />
  if (ref?.kind === 'mcp') return <ServerPage id={ref.id} tab={tab} back={way} />
  return (
    <ItemFrame back={way}>
      <ItemGone title={t('listing.missingTitle')} line={t('listing.missingText')}>
        <MarketButton onClick={back}>{t('listing.backToDirectory')}</MarketButton>
      </ItemGone>
    </ItemFrame>
  )
}
