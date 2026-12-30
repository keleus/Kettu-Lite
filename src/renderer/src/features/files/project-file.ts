import { hostFilePath } from '@shared/file-location'
import { MEDIA_DOCUMENT_NAME } from '@shared/media'
import { botWorkspaceHost } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { isWeb } from '@renderer/lib/platform'
import { openFile } from '@renderer/stores/files'
import { revealMediaByName } from './file-location'
import { openFileInDefaultApp, showFileInManager } from './shell-open'

export function isDocumentFile(path: string): boolean {
  return (
    MEDIA_DOCUMENT_NAME.test(path) ||
    /\.(?:doc|docm|xlsm|xlsb|ppt|pptm|ppsx?|odt|ods|odp)$/i.test(path)
  )
}

export function projectFileAction(projectPath: string, path: string, line: number | null) {
  const reveal = line === null && revealMediaByName(path)
  if (!reveal && !isDocumentFile(path)) return 'panel'
  if (isWeb || hostOfPath(projectPath) !== null || botWorkspaceHost(projectPath) !== null)
    return 'panel'
  return reveal ? 'reveal' : 'default-app'
}

/** Only user actions launch an app. Restoring, creating or saving tabs stays inside Files. */
export function openProjectFile(
  projectPath: string,
  path: string,
  line: number | null,
  options: NonNullable<Parameters<typeof openFile>[3]>,
  clickCount = 1,
): 'panel' | 'external' {
  const root = options.root ?? projectPath
  const action =
    options.agent || options.granted || options.sessionId || hostOfPath(projectPath) !== null
      ? 'panel'
      : projectFileAction(root, path, line)
  if (action !== 'panel') {
    if (clickCount <= 1) {
      const open = action === 'reveal' ? showFileInManager : openFileInDefaultApp
      open(hostFilePath(root, path), { projectPath: root, relativePath: path })
    }
    return 'external'
  }
  openFile(projectPath, path, line, options)
  return 'panel'
}

/** The second click pins an internal preview, but must not launch a second application. */
export function openTreeFile(
  projectPath: string,
  path: string,
  root: string | undefined,
  onOpenFile: (() => void) | undefined,
  clickCount = 1,
): void {
  const options = { preview: clickCount <= 1, fromPanel: true, ...(root && { root }) }
  if (openProjectFile(projectPath, path, null, options, clickCount) === 'panel') onOpenFile?.()
}
