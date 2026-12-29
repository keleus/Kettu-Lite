import { useEffect, useState, type ReactNode } from 'react'
import {
  ArrowDown01Icon,
  ComputerIcon,
  Cursor01Icon,
  Cursor02Icon,
  LaptopIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { IslandDisplayInfo } from '@shared/island'
import type { IslandDisplay, IslandStyle } from '@shared/settings'
import { Dropdown, Icon, type MenuItem } from '@renderer/components/affect/app-shell'
import { useSettingsStore } from '@renderer/stores/settings'
import { ControlError, Segmented, SetButton, SettingSwitch } from './controls'
import { useIslandState } from './island-state'
import { BlockLine } from './rows'
import { useApply } from './use-apply'

export function IslandManageRow({ text }: { text: ReactNode }) {
  const { t } = useTranslation('settings')
  const { t: tm } = useTranslation('marketplace')
  const [apply, error] = useApply()
  const enabled = useSettingsStore((s) => s.settings.notifications.island)
  const display = useSettingsStore((s) => s.settings.notifications.islandDisplay)
  const style = useSettingsStore((s) => s.settings.notifications.islandStyle)
  const state = useIslandState()
  const [displays, setDisplays] = useState<IslandDisplayInfo[]>([])

  useEffect(() => {
    let alive = true
    const api = window.kettu?.island
    if (typeof api?.displays !== 'function') return
    void api
      .displays()
      .then((list) => {
        if (alive) setDisplays(list)
      })
      .catch(() => undefined)
    const stop =
      typeof api.onDisplaysChanged === 'function'
        ? api.onDisplaysChanged((list) => {
            if (alive) setDisplays(list)
          })
        : () => {}
    return () => {
      alive = false
      stop()
    }
  }, [])

  const displayName = (item: IslandDisplayInfo, externalIndex: number): string =>
    item.name ||
    (item.internal
      ? tm('nativePlugins.islandSettings.displayBuiltinFallback')
      : tm('nativePlugins.islandSettings.displayExternalFallback', { index: externalIndex }))

  const connectedMatch =
    display.mode === 'fixed' ? displays.find((item) => item.id === display.displayId) : undefined
  const disconnectedPinned = display.mode === 'fixed' && !connectedMatch
  const pinnedFallbackName =
    display.mode === 'fixed'
      ? display.name?.trim() ||
        tm('nativePlugins.islandSettings.displayFixedFallback', { id: display.displayId })
      : ''

  let displayButtonLabel = tm('nativePlugins.islandSettings.displayFollow')
  if (display.mode === 'cursor') {
    displayButtonLabel = tm('nativePlugins.islandSettings.displayCursor')
  } else if (display.mode === 'fixed') {
    if (connectedMatch) {
      const extIdx =
        displays.filter((d) => !d.internal).findIndex((d) => d.id === connectedMatch.id) + 1
      displayButtonLabel = displayName(connectedMatch, Math.max(extIdx, 1))
    } else {
      displayButtonLabel = tm('nativePlugins.islandSettings.displayDisconnectedButton', {
        name: pinnedFallbackName,
      })
    }
  }

  const displayItems: MenuItem[] = [
    {
      label: tm('nativePlugins.islandSettings.displayGroupFollow'),
      heading: true,
    },
    {
      icon: Cursor01Icon,
      label: tm('nativePlugins.islandSettings.displayFollow'),
      description: tm('nativePlugins.islandSettings.displayFollowDesc'),
      value: tm('nativePlugins.islandSettings.displayTagDefault'),
      checked: display.mode === 'follow',
      onSelect: () => {
        if (display.mode !== 'follow') {
          void apply({ notifications: { islandDisplay: { mode: 'follow' } } })
        }
      },
    },
    {
      icon: Cursor02Icon,
      label: tm('nativePlugins.islandSettings.displayCursor'),
      description: tm('nativePlugins.islandSettings.displayCursorDesc'),
      checked: display.mode === 'cursor',
      onSelect: () => {
        if (display.mode !== 'cursor') {
          void apply({ notifications: { islandDisplay: { mode: 'cursor' } } })
        }
      },
    },
  ]

  if (displays.length > 0 || disconnectedPinned) {
    displayItems.push({
      label: tm('nativePlugins.islandSettings.displayGroupFixed'),
      heading: true,
      divider: true,
    })
    let externalOrdinal = 0
    for (const item of displays) {
      const extIndex = item.internal ? 0 : ++externalOrdinal
      const label = displayName(item, extIndex)
      const meta = item.primary
        ? tm('nativePlugins.islandSettings.displayPrimaryMeta', {
            width: item.width,
            height: item.height,
          })
        : tm('nativePlugins.islandSettings.displayMeta', {
            width: item.width,
            height: item.height,
          })
      const badge = item.internal
        ? tm('nativePlugins.islandSettings.displayTagBuiltin')
        : item.primary
          ? tm('nativePlugins.islandSettings.displayTagPrimary')
          : undefined
      displayItems.push({
        icon: item.internal ? LaptopIcon : ComputerIcon,
        label,
        description: meta,
        value: badge,
        checked: display.mode === 'fixed' && display.displayId === item.id,
        onSelect: () => {
          const next: IslandDisplay = { mode: 'fixed', displayId: item.id, name: label }
          void apply({ notifications: { islandDisplay: next } })
        },
      })
    }
    if (disconnectedPinned && display.mode === 'fixed') {
      displayItems.push({
        icon: ComputerIcon,
        label: pinnedFallbackName,
        description: tm('nativePlugins.islandSettings.displayDisconnectedDesc'),
        value: tm('nativePlugins.islandSettings.displayTagDisconnected'),
        checked: true,
      })
    }
  }

  return (
    <>
      <BlockLine text={text}>
        <ControlError error={error} />
        {state.state === 'failed' && (
          <SetButton onClick={() => void window.kettu.island.retry()}>
            {t('notifications.island.retry')}
          </SetButton>
        )}
        <SettingSwitch
          label={t('notifications.island.name')}
          checked={enabled}
          onChange={(island) => apply({ notifications: { island } })}
        />
      </BlockLine>
      {enabled && (
        <div className="k-sound-list" role="group" aria-label={t('notifications.island.name')}>
          <div className="k-sound-row">
            <div className="k-island-row__text">
              <span className="k-sound-row__label">
                {tm('nativePlugins.islandSettings.display')}
              </span>
              <span className="k-island-row__note">
                {tm('nativePlugins.islandSettings.displayDesc')}
              </span>
            </div>
            <div className="k-sound-row__ctrl">
              <Dropdown
                align="end"
                items={displayItems}
                trigger={({ open, toggle }) => (
                  <button
                    type="button"
                    className="k-sound-select k-island-select"
                    aria-label={tm('nativePlugins.islandSettings.display')}
                    aria-haspopup="menu"
                    aria-expanded={open}
                    onClick={toggle}
                  >
                    <span className="k-sound-select__value">{displayButtonLabel}</span>
                    <Icon icon={ArrowDown01Icon} size={12} />
                  </button>
                )}
              />
            </div>
          </div>
          <div className="k-sound-row">
            <div className="k-island-row__text">
              <span className="k-sound-row__label">
                {tm('nativePlugins.islandSettings.cutoutStyle')}
              </span>
              <span className="k-island-row__note">
                {tm('nativePlugins.islandSettings.cutoutStyleDesc')}
              </span>
            </div>
            <div className="k-sound-row__ctrl">
              <Segmented<IslandStyle>
                size="sm"
                label={tm('nativePlugins.islandSettings.cutoutStyle')}
                value={style}
                onChange={(islandStyle) => void apply({ notifications: { islandStyle } })}
                options={(['auto', 'notch', 'pill'] as const).map((value) => ({
                  value,
                  label: tm(`nativePlugins.islandSettings.cutoutStyleOptions.${value}`),
                }))}
              />
            </div>
          </div>
        </div>
      )}
    </>
  )
}
