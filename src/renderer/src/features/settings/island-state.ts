// 灵动岛原生插件状态订阅工具：供 Settings › Notifications 与相关入口实时读取。

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { IslandState } from '@shared/island'

/** 订阅灵动岛实时运行态（`off` / `starting` / `running` / `failed`）。 */
export function useIslandState(): IslandState {
  const [state, setState] = useState<IslandState>({ state: 'off' })
  useEffect(() => {
    let live = true
    const stop = window.kettu.island.onChanged(setState)
    void window.kettu.island.status().then((next) => {
      if (live) setState(next)
    })
    return () => {
      live = false
      stop()
    }
  }, [])
  return state
}

export function useIslandDescription(): string {
  const { t } = useTranslation('settings')
  const state = useIslandState()
  if (state.state === 'failed') {
    return t(`notifications.island.failed.${state.reason}`)
  }
  if (state.state === 'running') {
    return t('notifications.island.status.running')
  }
  if (state.state === 'starting') {
    return t('notifications.island.status.starting')
  }
  return t('notifications.island.status.off')
}
