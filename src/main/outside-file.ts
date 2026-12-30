import { basename, dirname } from 'node:path'
import { dialog, type BrowserWindow } from 'electron'
import { isPreviewableHtmlPath } from '@shared/html-preview'
import type { Platform } from '@shared/platform'
import { isPlainLocalPath } from '@shared/reply-file-link'
import { HtmlPreviews } from '../agent-host/html-preview'
import { statOutsidePath } from '../agent-host/outside-path'
import { openBrowserPreview } from './html-preview'
import { t } from './i18n'
import { openLocalFile, resolveLocalFile } from './open-file'

const MINUTES = 15

/** The confirmation names the resolved file, not an agent-supplied link label. */
export async function requestOutsideFile(
  window: BrowserWindow | null,
  target: unknown,
  browser: unknown,
): Promise<void> {
  if (!window) throw new Error('No owner for file confirmation')
  const close = await openOutsideFile(target, browser, async (path, page) => {
    if (window.isDestroyed()) return false
    const { response } = await dialog.showMessageBox(window, {
      type: 'question',
      message: t(page ? 'shell.previewPage' : 'shell.openOutside'),
      detail: page ? path + '\n\n' + t('shell.previewScope', { minutes: MINUTES }) : path,
      buttons: [t('shell.cancel'), t('shell.open')],
      defaultId: 0,
      cancelId: 0,
    })
    return response === 1 && !window.isDestroyed()
  })
  if (!close) return
  if (window.isDestroyed()) return close()
  const stop = () => {
    clearTimeout(timer)
    window.off('closed', stop)
    close()
  }
  const timer = setTimeout(stop, MINUTES * 60_000).unref()
  window.once('closed', stop)
}

export async function openOutsideFile(
  target: unknown,
  browser: unknown,
  approve: (resolved: string, browser: boolean) => Promise<boolean>,
  launch?: (url: string) => Promise<void>,
): Promise<(() => void) | undefined> {
  const platform = process.platform as Platform
  if (
    typeof browser !== 'boolean' ||
    typeof target !== 'string' ||
    !isPlainLocalPath(target, platform)
  ) {
    throw new Error('Invalid local file request')
  }
  const found = await statOutsidePath(target, platform)
  if (found?.kind !== 'file') throw new Error(t('shell.notFound', { name: basename(target) }))
  const path = await resolveLocalFile(found.path)
  if (!isPlainLocalPath(path, platform)) throw new Error('Invalid resolved file path')
  const name = basename(path)
  if (
    browser &&
    (!isPreviewableHtmlPath(name, platform) || !isPreviewableHtmlPath(basename(target), platform))
  ) {
    throw new Error(t('shell.notFile', { name }))
  }
  if (!(await approve(path, browser))) return
  if (!browser) {
    await openLocalFile(path, { expectedPath: path })
    return
  }
  if ((await resolveLocalFile(path)) !== path) throw new Error(t('shell.gone', { name }))
  // Each approval gets its own loopback origin and expires independently of project previews.
  const pages = new HtmlPreviews({
    platform,
    localPage: path,
    folderOf: () => dirname(path),
    log: (_, message) => console.warn(message),
  })
  try {
    const mode = await openBrowserPreview(
      (preferFile) => pages.url('page', name, preferFile),
      launch,
    )
    if (mode === 'file') return
    return () => void pages.stop()
  } catch (error) {
    await pages.stop()
    throw error
  }
}
