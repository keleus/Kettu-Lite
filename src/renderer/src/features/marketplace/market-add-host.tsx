import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { MarketInspectItem } from '@shared/market-inspect'
import type { ThemeInstallResult } from '@shared/themes'
import { toast } from '@renderer/components/ui/toast'
import { useReason } from '@renderer/features/settings/theme-reason'
import { requestThemeReplace } from '@renderer/features/settings/theme-replace-store'
import { errorMessage } from '@renderer/lib/host'
import { isWeb } from '@renderer/lib/platform'
import { useAvatarPacksStore } from '@renderer/stores/avatar-packs'
import { loadHostThemes, useHostScope } from '@renderer/stores/host-scope'
import { openAppearanceLibrary } from '@renderer/stores/view'
import { releaseLocalItems } from './actions'
import { SmartAddDialog } from './add-dialogs'
import { avatarPackReady } from './ready'

export function useMarketAddController() {
  const { t } = useTranslation('marketplace')
  const scope = useHostScope()
  const reason = useReason()
  const [open, setOpen] = useState(false)

  const warn = (name: string, error: string) =>
    toast(t('toast.installFailed', { name, error }), undefined, { tone: 'warning' })

  const installTheme = async (name: string, install: () => Promise<ThemeInstallResult>) => {
    try {
      const result = await install()
      if (result.status === 'conflict') {
        requestThemeReplace(result, (token) => {
          void installTheme(name, () => window.kettu.themes.replace(token))
        })
      } else if (result.status === 'failed') {
        warn(name, reason(result.error))
      } else if (result.status === 'installed') {
        await loadHostThemes(scope.hostId, true)
        toast(t('redesign.smartAdd.themeInstalled', { name }), undefined, { tone: 'success' })
      }
    } catch (error) {
      warn(name, errorMessage(error))
    }
  }

  const add = async (items: MarketInspectItem[], github?: string) => {
    try {
      for (const item of items) {
        const path = item.localPath
        if (item.kind === 'theme') {
          if (github) {
            await installTheme(item.name, () =>
              scope.request('market.installGithubTheme', {
                url: item.githubUrl ?? github,
                use: true,
              }),
            )
          } else if (path) {
            await installTheme(item.name, () =>
              scope.request('market.installLocalTheme', { path, use: true }),
            )
          }
        } else if (item.kind === 'avatar-pack' && path && !github) {
          try {
            const result = await useAvatarPacksStore.getState().installFolder(path, scope.hostId)
            if (!result.ok)
              warn(item.name, result.problems[0]?.message ?? t('appearance.installFailed'))
            else {
              avatarPackReady(result.pack.name)
              if (items.length === 1) openAppearanceLibrary('installed', scope.hostId)
            }
          } catch (error) {
            warn(item.name, errorMessage(error))
          }
        }
      }
    } finally {
      if (!github) releaseLocalItems(scope, items)
    }
  }

  return {
    openAdd: () => setOpen(true),
    dialogs: open && (
      <SmartAddDialog
        open
        initialKind="themes"
        onOpenChange={setOpen}
        onInstallGithubItems={(items, url) => void add(items, url)}
        onInstallLocalItems={(items) => void add(items)}
        onPickWebTheme={
          isWeb
            ? () => void installTheme(t('market.one.theme'), () => window.kettu.themes.install())
            : undefined
        }
      />
    ),
  }
}
