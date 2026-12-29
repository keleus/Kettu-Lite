import { useTranslation } from 'react-i18next'
import { settingsBack, type MarketplaceTab } from '@renderer/stores/view'
import { CommunityListingPage } from './community'
import { IssuePage } from './issue-page'
import { ItemFrame, ItemGone, type ItemBack } from './item-frame'
import { MarketButton } from './market-ui'
import { issueIdOf, sharedAddressOf } from './published-keys'
import { SharedLinkPage } from './shared-link-page'
import { ThemeHome } from './theme-home'
import { parseItem } from './model'
import { useBackLabel } from './use-item-back'

export function ListingPage({ item, tab }: { item: string; tab: MarketplaceTab }) {
  const back = settingsBack
  const { t } = useTranslation('marketplace')
  const ref = parseItem(item)
  const way: ItemBack = { label: useBackLabel(tab), onBack: back }
  const shared = sharedAddressOf(item)
  if (shared) return <SharedLinkPage address={shared} back={way} />
  const issueId = issueIdOf(item)
  if (issueId) return <IssuePage id={issueId} tab={tab} back={back} />
  if (ref?.kind === 'theme') return <ThemeHome id={ref.id} tab={tab} back={back} />
  if (ref?.kind === 'community') return <CommunityListingPage id={ref.id} tab={tab} back={back} />
  return (
    <ItemFrame back={way}>
      <ItemGone title={t('market.unavailable')} line={t('market.liteScope')}>
        <MarketButton onClick={back}>{t('listing.backToDirectory')}</MarketButton>
      </ItemGone>
    </ItemFrame>
  )
}
