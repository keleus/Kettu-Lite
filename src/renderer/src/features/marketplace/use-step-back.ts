import { appearanceRoute, useViewStore, type MarketplaceTab } from '@renderer/stores/view'
import type { ItemBack } from './item-frame'
import { useBackLabel } from './use-item-back'

export function useStepBack(tab: MarketplaceTab, leave: () => void): ItemBack {
  return { label: useBackLabel(tab), onBack: leave }
}

export function currentMarketTab(): MarketplaceTab | undefined {
  const { settings } = useViewStore.getState()
  if (settings.open && settings.section === 'appearance') return appearanceRoute(settings.item)?.tab
  return undefined
}
