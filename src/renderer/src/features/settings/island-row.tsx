import { useTranslation } from 'react-i18next'
import { useSettingsStore } from '@renderer/stores/settings'
import { SettingSwitch, ControlError, SetButton } from './controls'
import { useApply } from './use-apply'
import { useIslandState } from './island-state'

export function IslandManageRow() {
  const { t } = useTranslation('settings')
  const [apply, error] = useApply()
  const enabled = useSettingsStore((s) => s.settings.notifications.island)
  const state = useIslandState()
  return (
    <>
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
    </>
  )
}
