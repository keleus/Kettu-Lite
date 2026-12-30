// Preview local or forwarded HTML files with the system browser.

import { isPreviewableHtmlPath } from '@shared/html-preview'
import type { ClientForwardTunnel } from '@shared/remote/transfers'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage, hostAt } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { isWeb, platform } from '@renderer/lib/platform'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'

const previewTunnels = new Map<string, Promise<ClientForwardTunnel>>()

async function ensurePreviewTunnel(
  hostId: string,
  remotePort: number,
): Promise<ClientForwardTunnel> {
  const key = `${hostId}:${remotePort}`
  const existing = previewTunnels.get(key)
  if (existing) {
    try {
      const tunnel = await existing
      const live = await window.kettu.remote.listTunnels(hostId)
      if (live.some((item) => item.id === tunnel.id)) return tunnel
    } catch {
      // Stale or closed tunnel; open a fresh one below.
    }
    previewTunnels.delete(key)
  }
  const opened = window.kettu.remote.openTunnel({ hostId, remotePort }).catch((error) => {
    previewTunnels.delete(key)
    throw error
  })
  previewTunnels.set(key, opened)
  return opened
}

/** Whether `path`, relative to the session's folder, names an HTML file a page can show. */
export function isHtmlFile(path: string): boolean {
  return isPreviewableHtmlPath(path, platform)
}

/**
 * Whether a preview is offered for files of `folder` in the session: in the desktop app, for any
 * active session (local or remote — remote loopback preview ports are auto-forwarded locally).
 */
export function useHtmlPreview(sessionId: string | null, folder: string | null): boolean {
  const open = useSessionsStore((s) => {
    const summary = sessionId ? s.byId[sessionId] : undefined
    return summary !== undefined && summary.archivedAt === null
  })
  return !isWeb && open && folder !== null
}

/** The page's address; `path` is relative to the session's folder. */
async function remotePageUrl(hostId: string, sessionId: string, path: string): Promise<string> {
  const rawUrl = await hostAt(hostId, 'files.preview', { sessionId, path })
  const parsed = URL.parse(rawUrl)
  if (!parsed) return rawUrl
  const remotePort = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80))
  if (!Number.isInteger(remotePort) || remotePort <= 0) return rawUrl
  const tunnel = await ensurePreviewTunnel(hostId, remotePort)
  parsed.hostname = tunnel.localHost
  parsed.port = String(tunnel.localPort)
  return parsed.toString()
}

export async function previewHtml(sessionId: string, path: string): Promise<void> {
  try {
    const summary = useSessionsStore.getState().byId[sessionId]
    if (!summary || summary.archivedAt !== null || isWeb) return
    const hostId = hostOfSession(summary)
    if (hostId === null) {
      await window.kettu.shell.previewHtml(sessionId, path)
      return
    }
    const url = await remotePageUrl(hostId, sessionId, path)
    // Main hands the address of a window the page opens to the default browser.
    window.open(url, '_blank', 'noreferrer')
  } catch (error) {
    toast(i18n.t('files:htmlPreview.failed', { error: errorMessage(error) }))
  }
}
