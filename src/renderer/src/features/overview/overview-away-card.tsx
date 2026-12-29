// "While you were away" summary card shown at the top of Overview when returning after an absence.

import { AlertCircleIcon, Cancel01Icon, CheckmarkCircle02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Icon } from '@renderer/components/affect/app-shell'
import { formatInboxDuration } from '@renderer/features/inbox/time-format'
import { rowGlide } from '@renderer/lib/row-glide'
import type { OverviewAwayCardModel, OverviewAwaySummaryItem } from './overview-model'

const awayGlide = rowGlide('.k-ov-away-row')

export function OverviewAwayCard({
  away,
  returnedAt,
  onHandleWaiting,
  onOpenSummary,
  onDismiss,
}: {
  away: OverviewAwayCardModel
  returnedAt: number
  onHandleWaiting: () => void
  onOpenSummary: (item: OverviewAwaySummaryItem) => void
  onDismiss: () => void
}) {
  const { t, i18n } = useTranslation('overview')
  const awayMs = Math.max(60_000, returnedAt - away.since)
  const duration = formatInboxDuration(awayMs, i18n.language)

  return (
    <section
      ref={awayGlide}
      className="k-ov-away"
      aria-label={t('overview.away.title')}
      data-kettu-region="overview-away"
    >
      <header className="k-ov-away__head">
        <b>{t('overview.away.title')}</b>
        <small>{t('overview.away.duration', { duration })}</small>
        <button type="button" onClick={onDismiss}>
          <span>{t('overview.away.dismiss')}</span>
          <Icon icon={Cancel01Icon} size={13} stroke={2} />
        </button>
      </header>

      {(away.done > 0 || away.failed > 0) && (
        <p className="px-3 py-1 text-hint text-secondary tabular-nums">
          {t('overview.away.activity', { done: away.done, failed: away.failed })}
        </p>
      )}
      {away.waitingCount > 0 && (
        <button type="button" className="k-ov-away-row" onClick={onHandleWaiting}>
          <span className="k-ov-away-row__icon" data-s="wait" aria-hidden="true">
            <Icon icon={AlertCircleIcon} size={16} stroke={1.9} />
          </span>
          <span className="k-ov-away-row__main">
            <b>{t('overview.away.waitingCount', { count: away.waitingCount })}</b>
            {away.waitingPreview && <small dir="auto">{away.waitingPreview}</small>}
          </span>
          <em data-main="">{t('overview.away.handleOneByOne')}</em>
        </button>
      )}

      {away.summaries.map((item) => (
        <button
          key={item.id}
          type="button"
          className="k-ov-away-row"
          onClick={() => onOpenSummary(item)}
        >
          <span className="k-ov-away-row__icon" data-s="done" aria-hidden="true">
            <Icon icon={CheckmarkCircle02Icon} size={16} stroke={1.9} />
          </span>
          <span className="k-ov-away-row__main">
            <b dir="auto">{item.title}</b>
            <small dir="auto">{item.detail}</small>
          </span>
          {item.unread && <i className="k-ov-dot" aria-label={t('inbox.status.unread')} />}
          <em>{t('overview.away.readSummary')}</em>
        </button>
      ))}
    </section>
  )
}
