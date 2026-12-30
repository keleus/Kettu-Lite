import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  collectPluginUpdates,
  runUpdates,
  type PluginUpdateCandidate,
} from '@renderer/features/marketplace/installed-updates'
import { useNativePlugins } from '@renderer/features/marketplace/native-plugin-hooks'
import { useInstalledText } from '@renderer/features/marketplace/use-item-text'
import { isWeb } from '@renderer/lib/platform'
import { useHostScope } from '@renderer/stores/host-scope'
import { useHostAway } from '@renderer/stores/window-host'
import { Pill, SetButton } from './controls'
import { GroupLabel } from './rows'

function PluginUpdateRow({ item }: { item: PluginUpdateCandidate }) {
  const { t } = useTranslation(['marketplace', 'common'])
  const [busy, setBusy] = useState(false)
  const offline = useHostAway(useHostScope().hostId) !== null
  const update = async () => {
    setBusy(true)
    try {
      await runUpdates([item], t)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="k-row">
      <div className="ui-sg-row">
        <div className="ui-sg-label">
          <b className="k-row-title">
            <span className="truncate" title={item.name}>
              {item.name}
            </span>
            {!item.enabled && <Pill>{t('market.is.off')}</Pill>}
          </b>
          <small>
            {item.to ? t('market.is.updateReady', { version: item.to }) : t('market.is.newer')}
          </small>
        </div>
        <div className="ui-sg-control">
          <SetButton
            size="sm"
            disabled={offline || busy}
            aria-busy={busy}
            aria-label={t('row.action', { action: t('market.do.update'), name: item.name })}
            onClick={() => void update()}
          >
            {t('market.do.update')}
          </SetButton>
        </div>
      </div>
    </div>
  )
}

export default function PluginUpdates() {
  const { t, i18n } = useTranslation('marketplace')
  const scope = useHostScope()
  const plugins = scope.useMarketplaceStore((s) => s.plugins)
  const load = scope.useMarketplaceStore((s) => s.loadPlugins)
  const native = useNativePlugins()
  const texts = useInstalledText()
  useEffect(() => {
    if (plugins === null) void load()
  }, [plugins, load])

  const items = collectPluginUpdates({
    scope,
    locale: i18n.language,
    texts,
    plugins: plugins?.filter((plugin) => !plugin.recall?.stopped) ?? null,
    nativeInstalled:
      scope.hostId === null && !isWeb
        ? native.plugins.filter((plugin) => !plugin.recall?.stopped)
        : [],
  })
  if (!items.length) return null
  const label = t('page.tabs.plugins')
  return (
    <section className="k-group" aria-label={label}>
      <GroupLabel group={{ id: 'plugin-updates', label, count: items.length }} />
      <div className="ui-sg-card">
        {items.map((item) => (
          <PluginUpdateRow key={item.key} item={item} />
        ))}
      </div>
    </section>
  )
}
