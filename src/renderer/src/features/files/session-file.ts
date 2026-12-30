import { hostFilePath } from '@shared/file-location'
import { isMarkdownPath } from '@shared/files'
import { HTML_PREVIEW_EXTENSION } from '@shared/html-preview'
import { mediaKindOfName } from '@shared/media'
import { toast } from '@renderer/components/ui/toast'
import { resolveSessionSidePanel } from '@renderer/features/shell/session-side-panel'
import { errorMessage } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { isWeb } from '@renderer/lib/platform'
import { sessionFolder } from '@renderer/lib/session-folder'
import { openMarkdownPreview } from '@renderer/stores/markdown-preview'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { revealMediaByName } from './file-location'
import type { FileRef } from './file-refs'
import { isHtmlFile, previewHtml } from './html-preview'
import { isDocumentFile, openProjectFile } from './project-file'
import { locateOutsideFile, openFileInDefaultApp } from './shell-open'

export function openConfirmedFile(path: string, browser = false): void {
  void window.kettu.shell
    .openOutside(path, browser)
    .catch((error: unknown) => toast(errorMessage(error), undefined, { tone: 'warning' }))
}

export function isMediaOrDocument(path: string): boolean {
  return !!mediaKindOfName(path) || revealMediaByName(path) || isDocumentFile(path)
}

export function canPreviewOutside(path: string): boolean {
  return isMarkdownPath(path) || !!mediaKindOfName(path) || HTML_PREVIEW_EXTENSION.test(path)
}

/** A local path from a reply never becomes a writable project tab. */
export function openOutsideSessionFile(
  sessionId: string | null,
  projectPath: string | null,
  path: string,
  line: number | null,
  inPanel = false,
): void {
  if (isWeb || (projectPath && hostOfPath(projectPath) !== null)) return
  const session = sessionId ? useSessionsStore.getState().byId[sessionId] : null
  if (session && hostOfSession(session) !== null) return
  if (session?.bot) return locateOutsideFile(path)
  if (!inPanel && line === null) {
    if (revealMediaByName(path)) return locateOutsideFile(path)
    if (HTML_PREVIEW_EXTENSION.test(path)) return openConfirmedFile(path, true)
  }
  const panel = resolveSessionSidePanel(sessionId)
  if (
    sessionId &&
    session &&
    panel &&
    projectPath &&
    sessionFolder(session) === projectPath &&
    canPreviewOutside(path)
  ) {
    openMarkdownPreview(panel, sessionId, { projectPath, path, line })
    return
  }
  openConfirmedFile(path)
}

type SessionFile = FileRef & { projectPath: string }

/** Only the primary root can use the session server. Never reinterpret another host's path locally. */
export function sessionPage(sessionId: string | null, file: SessionFile): (() => void) | null {
  if (isWeb || file.folder || file.granted || !isHtmlFile(file.path)) return null
  const session = sessionId ? useSessionsStore.getState().byId[sessionId] : null
  if (
    sessionId &&
    session &&
    session.archivedAt === null &&
    !file.root &&
    sessionFolder(session) === file.projectPath
  ) {
    return () => void previewHtml(sessionId, file.path)
  }
  const root = file.root ?? file.projectPath
  if (hostOfPath(root) !== null || session?.bot || (session && hostOfSession(session) !== null))
    return null
  return () => openConfirmedFile(hostFilePath(root, file.path), true)
}

// Source and text files keep the editor. Common binary formats without a built-in viewer use the OS.
function preferExternalApp(path: string): boolean {
  return /\.(?:zip|7z|rar|tar|gz|bz2|xz|tgz|pages|numbers|keynote|psd|ai|sketch|fig|avi|wmv|m4p|aiff?|wma|mid|midi)$/i.test(
    path,
  )
}

export function openSessionFile(sessionId: string | null, file: SessionFile): void {
  const { projectPath, path, line, root, granted } = file
  const page = line === null && sessionPage(sessionId, file)
  if (page) return page()
  const folder = root ?? projectPath
  if (
    line === null &&
    !file.folder &&
    !granted &&
    !isWeb &&
    hostOfPath(folder) === null &&
    preferExternalApp(path)
  ) {
    return openFileInDefaultApp(hostFilePath(folder, path), {
      projectPath: folder,
      relativePath: path,
    })
  }
  openProjectFile(projectPath, path, line, {
    preview: true,
    preferReader: true,
    ...(root && { root }),
    ...(granted && { granted, ...(sessionId && { sessionId }) }),
  })
}
