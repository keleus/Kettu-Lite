import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ProviderPreset } from '@shared/providers'
import { ProviderMark } from '@renderer/components/providers/provider-mark'
import { presetDisplayName, type CatalogSearchResult } from './helpers'

interface CatalogProps {
  /** How many of each preset were added. */
  addedCounts?: ReadonlyMap<string, number>
  onPick: (preset: ProviderPreset) => void
}

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="kmp-cat-grp">
      <h3>
        <span>{title}</span>
        {hint && <small>{hint}</small>}
      </h3>
      {children}
    </section>
  )
}

function AddedCount({ count }: { count: number | undefined }) {
  const { t } = useTranslation('settings')
  return count ? (
    <span className="kmp-cat-tile__m">{t('providers.catalog.addedCount', { count })}</span>
  ) : null
}

function Tiles({
  presets,
  compact,
  countOf,
  addedCounts,
  onPick,
}: CatalogProps & {
  presets: readonly ProviderPreset[]
  compact?: boolean
  countOf?: (preset: ProviderPreset) => string | null
}) {
  return (
    <div className="kmp-cat-grid" data-compact={compact || undefined}>
      {presets.map((preset) => {
        const count = countOf?.(preset)
        return (
          <button
            key={preset.id}
            type="button"
            className="kmp-cat-tile"
            onClick={() => onPick(preset)}
          >
            <ProviderMark
              id={preset.icon || preset.id}
              name={preset.name}
              iconSvg={preset.iconSvg}
              size={18}
              boxSize={18}
            />
            <span className="kmp-cat-tile__n">{presetDisplayName(preset)}</span>
            {count && <span className="kmp-cat-tile__m">{count}</span>}
            <AddedCount count={addedCounts?.get(preset.id)} />
          </button>
        )
      })}
    </div>
  )
}

export function ProviderCatalog({
  presets,
  short = false,
  ...props
}: CatalogProps & {
  presets: readonly ProviderPreset[]
  /** Leaves out what few people start with. */
  short?: boolean
}) {
  const { t } = useTranslation('settings')
  const official = presets.filter(
    (preset) => preset.category === 'official' && (!short || preset.catalogGroup !== 'more'),
  )
  const plans = presets.filter((preset) => preset.category === 'coding_plan')
  return (
    <>
      {official.length > 0 && (
        <Group title={t('providers.catalog.groupCommon')}>
          <Tiles presets={official} compact={!short} {...props} />
        </Group>
      )}
      {plans.length > 0 && (
        <Group
          title={t('providers.catalog.groupCodingPlans')}
          hint={t('providers.catalog.groupCodingPlansHint')}
        >
          <Tiles presets={plans} {...props} />
        </Group>
      )}
    </>
  )
}

export function ProviderSearchResults({
  results,
  query,
  onCustom,
  ...props
}: CatalogProps & { results: CatalogSearchResult; query: string; onCustom: () => void }) {
  const { t } = useTranslation('settings')
  const { nameMatches, modelMatches } = results
  const counts = new Map(modelMatches.map(({ preset, count }) => [preset.id, count]))
  if (nameMatches.length === 0 && modelMatches.length === 0) {
    return (
      <p className="kmp-cat-end">
        {t('providers.catalog.noResults')}
        <button type="button" className="kmp-link" onClick={onCustom}>
          {t('providers.catalog.enterCustomAddress')}
        </button>
      </p>
    )
  }
  return (
    <>
      {nameMatches.length > 0 && (
        <Group title={t('providers.catalog.searchNameMatches')}>
          <Tiles presets={nameMatches} {...props} />
        </Group>
      )}
      {modelMatches.length > 0 && (
        <>
          <Group title={t('providers.catalog.searchModelMatches', { query })}>
            <Tiles
              presets={modelMatches.map(({ preset }) => preset)}
              countOf={(preset) => {
                const count = counts.get(preset.id)
                return count ? t('providers.list.modelCount', { count }) : null
              }}
              {...props}
            />
          </Group>
          <p className="kmp-cat-end">{t('providers.catalog.searchFootnote')}</p>
        </>
      )}
    </>
  )
}
