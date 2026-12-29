import { Alert02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { isComponentPack } from '@shared/theme-mix'
import { BUILTIN_THEME_ID, type ContrastIssue } from '@shared/themes'
import { Dropdown, Icon } from '@renderer/components/affect/app-shell'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage } from '@renderer/lib/host'
import { chooseTheme, useThemesStore } from '@renderer/stores/themes'
import { openAppearanceLibrary } from '@renderer/stores/view'
import { SelectFace, SetButton } from './controls'
import { RowText } from './rows'

// The pairs a low-contrast tooltip lists, the lowest first; the rest are counted.
const CONTRAST_SHOWN = 10

/** Truncates, never rounds up, as the contrast check does, so 4.49 never shows as 4.50. */
const formatRatio = (ratio: number) => (Math.floor(ratio * 100) / 100).toFixed(2)

export function ThemeLibraryButton() {
  const { t } = useTranslation('settings')
  return (
    <SetButton data-appearance-library="" onClick={() => openAppearanceLibrary('installed')}>
      {t('appearance.theme.manage')}
    </SetButton>
  )
}

export function ThemeRow() {
  const { t } = useTranslation('settings')
  const { installed, chosen, failed } = useThemesStore((s) => s.state)
  const themes = [
    { id: BUILTIN_THEME_ID, name: 'Kettu' },
    ...installed
      .filter((item) => !isComponentPack(item))
      .map(({ id, theme }) => ({ id, name: theme.name })),
  ]
  const active = failed ? BUILTIN_THEME_ID : chosen
  const currentName = themes.find((item) => item.id === active)?.name ?? 'Kettu'

  return (
    <div className="ui-sg-row">
      <RowText
        name={t('appearance.theme.name')}
        description={
          failed
            ? t('appearance.theme.loadFailedShort', { id: failed.id })
            : t('appearance.theme.choose')
        }
      />
      <Dropdown
        align="end"
        items={themes.map(({ id, name }) => ({
          label: name,
          checked: id === active,
          onSelect: () => {
            if (id !== active || failed)
              void chooseTheme(id).catch((error: unknown) =>
                toast(errorMessage(error), undefined, { tone: 'warning' }),
              )
          },
        }))}
        trigger={({ open, toggle }) => (
          <button
            type="button"
            data-item-row="theme"
            data-kettu-slot="select"
            className="ui-ss-select k-select"
            aria-label={`${t('appearance.theme.name')}: ${currentName}`}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={toggle}
          >
            <SelectFace value={currentName} />
          </button>
        )}
      />
    </div>
  )
}

/** Amber contrast warning indicator with per-pair ratio breakdown in its tooltip. */
export function ContrastWarning({
  issues,
  className,
}: {
  issues: ContrastIssue[]
  className?: string
}) {
  const { t } = useTranslation('settings')
  const lowest = [...issues].sort((a, b) => a.ratio - b.ratio)
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={t('appearance.theme.lowContrast')}
            className={className ?? 'inline-flex items-center text-(--warning)'}
          />
        }
      >
        <Icon icon={Alert02Icon} size={14} />
      </TooltipTrigger>
      <TooltipContent className="flex-col items-start gap-0.5">
        <span className="font-medium">{t('appearance.theme.lowContrast')}</span>
        {lowest.slice(0, CONTRAST_SHOWN).map((issue) => (
          <span key={`${issue.mode} ${issue.fg} ${issue.bg}`}>
            {t('appearance.theme.contrastPair', {
              mode: t(`appearance.colorMode.${issue.mode}`),
              fg: issue.fg,
              bg: issue.bg,
              ratio: formatRatio(issue.ratio),
            })}
          </span>
        ))}
        {lowest.length > CONTRAST_SHOWN && (
          <span>
            {t('appearance.theme.contrastMore', { count: lowest.length - CONTRAST_SHOWN })}
          </span>
        )}
      </TooltipContent>
    </Tooltip>
  )
}
