import { hostFilePath } from '@shared/file-location'
import { MEDIA_DOCUMENT_NAME } from '@shared/media'
import { botWorkspaceHost } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { isWeb } from '@renderer/lib/platform'
import { openFile } from '@renderer/stores/files'
import { openFileInDefaultApp } from './shell-open'

export function isDocumentFile(path: string): boolean {
  return (
    MEDIA_DOCUMENT_NAME.test(path) ||
    /\.(?:doc|docm|xlsm|xlsb|ppt|pptm|ppsx?|odt|ods|odp)$/i.test(path)
  )
}

export function isLocalDocument(projectPath: string, path: string): boolean {
  return (
    !isWeb &&
    isDocumentFile(path) &&
    hostOfPath(projectPath) === null &&
    botWorkspaceHost(projectPath) === null
  )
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
  if (
    !options.agent &&
    !options.granted &&
    !options.sessionId &&
    hostOfPath(projectPath) === null &&
    isLocalDocument(root, path)
  ) {
    if (clickCount <= 1) {
      openFileInDefaultApp(hostFilePath(root, path), { projectPath: root, relativePath: path })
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
