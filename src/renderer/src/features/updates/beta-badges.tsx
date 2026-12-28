import { useTranslation } from 'react-i18next'
import { Pill } from '@renderer/features/settings/controls'

/** Subtle channel micro-pill for Settings > Updates computer rows. */
export function BetaChannelPill() {
  const { t } = useTranslation('updates')
  return <Pill tone="primary">{t('beta.badge')}</Pill>
}

/** Compact channel micro-pill for sidebar update cards (no colored outer border). */
export function BetaMiniPill() {
  const { t } = useTranslation('updates')
  return (
    <span className="inline-flex h-4.25 shrink-0 items-center rounded-full bg-(--primary-from) px-1.5 text-[calc(10.5px*var(--ui-scale))] leading-none font-medium text-(--primary-foreground)">
      {t('beta.shortBadge')}
    </span>
  )
}
