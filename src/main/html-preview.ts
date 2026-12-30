import { basename, isAbsolute } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, shell, type MessagePortMain } from 'electron'
import type { HostParams } from '@shared/agent-host'
import { hostRequestLimit } from '@shared/host-request-limits'
import { isPreviewableHtmlPath } from '@shared/html-preview'
import type { FromPort } from '@shared/port-rpc'
import { isPlainLocalPath } from '@shared/reply-file-link'
import type { AgentHost } from './agent-host'
import { spawnDetachedEditor } from './editors'
import { t } from './i18n'
import { resolveLocalFile } from './open-file'

// The HTML file association may be a code editor. Target the HTTPS handler explicitly.
async function launchBrowser(url: string): Promise<void> {
  if (!url.startsWith('file:')) return shell.openExternal(url)
  if (process.platform === 'linux') {
    const desktop = app.getApplicationNameForProtocol('https://')
    if (!/^[\w][\w.-]*\.desktop$/i.test(desktop)) throw new Error('No browser desktop entry')
    return spawnDetachedEditor(
      { executable: 'gtk-launch', args: [desktop, url], kind: 'editor' },
      process.env,
    )
  }
  const { path } = await app.getApplicationInfoForProtocol('https://')
  if (!isAbsolute(path)) throw new Error('No browser path')
  if (process.platform === 'darwin' && /\.app$/i.test(path)) {
    return spawnDetachedEditor(
      { executable: '/usr/bin/open', args: ['-a', path, url], kind: 'editor' },
      process.env,
    )
  }
  if (process.platform === 'win32' && /\.exe$/i.test(path)) {
    return spawnDetachedEditor({ executable: path, args: [url], kind: 'editor' }, process.env)
  }
  throw new Error('Unknown browser handler')
}

/** Only accept addresses produced by the local host or the approved one-page server. */
export async function openBrowserPreview(
  address: (preferFile: boolean) => Promise<string>,
  launch = launchBrowser,
): Promise<'file' | 'http'> {
  let url = new URL(await address(true))
  if (url.protocol === 'file:') {
    const path = fileURLToPath(url)
    if (
      url.host ||
      !isPlainLocalPath(path, process.platform) ||
      !isPreviewableHtmlPath(basename(path), process.platform) ||
      (await resolveLocalFile(path)) !== path
    ) {
      throw new Error('Invalid HTML preview file')
    }
    try {
      await launch(pathToFileURL(path).href)
      return 'file'
    } catch {
      // A browser that cannot be launched by path may still handle ordinary HTTP links.
      url = new URL(await address(false))
    }
  }
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.username ||
    url.password
  ) {
    throw new Error('Invalid HTML preview address')
  }
  await launch(url.href)
  return 'http'
}

// Use a private port so the renderer can neither supply the local root nor substitute a file URL.
async function sessionAddress(
  port: MessagePortMain,
  params: HostParams<'files.preview'>,
): Promise<string> {
  const method = 'files.preview'
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  const timer = setTimeout(
    () => reject(new Error(t('island.hostSilent'))),
    hostRequestLimit(method)!,
  )
  try {
    port.on('message', ({ data }: { data: FromPort<unknown> }) => {
      if (data.type === 'event' || data.id !== 1) return
      if (data.type === 'error') reject(new Error(data.error.message))
      else if (typeof data.result === 'string') resolve(data.result)
      else reject(new Error('Invalid HTML preview response'))
    })
    port.on('close', () => reject(new Error(t('island.hostStopped'))))
    port.start()
    port.postMessage({ type: 'request', method, params, id: 1 })
    return await promise
  } finally {
    clearTimeout(timer)
    port.close()
  }
}

export async function previewSessionHtml(
  host: Pick<AgentHost, 'connectMain'>,
  sessionId: string,
  path: unknown,
): Promise<void> {
  if (
    typeof path !== 'string' ||
    path.length > 4096 ||
    !isPreviewableHtmlPath(path, process.platform)
  ) {
    throw new Error('Invalid session HTML path')
  }
  await openBrowserPreview((preferFile) => {
    const port = host.connectMain([])
    if (!port) throw new Error(t('island.hostNotConnected'))
    return sessionAddress(port, { sessionId, path, preferFile })
  })
}
