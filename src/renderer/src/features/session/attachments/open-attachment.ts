import type { Attachment } from '@shared/thread'
import { mapWslPathToWindows } from '@shared/wsl-path'
import { locateOutsideFile, showFileInManager } from '@renderer/features/files/shell-open'
import { isLocallyOpenablePath, localWslDistroForHost } from '@renderer/features/files/wsl-local'
import { copyPath } from '@renderer/lib/copy-path'
import { fileUrlPath } from '@renderer/lib/format'
import { attachmentHost, botWorkspaceHost, hostOfSessionKey } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { hostPlatform, isWeb } from '@renderer/lib/platform'
import { relativeToRoot } from '@shared/file-location'
import { openOutsideSessionFile, openSessionFile } from '@renderer/features/files/session-file'
import { otherHosts, useHostsStore } from '@renderer/stores/hosts'
import { downloadHostFile, transferHostIdOf } from '@renderer/stores/transfers'

function attachmentLocation(
  { id, uri }: Pick<Attachment, 'uri'> & { id?: string },
  projectPath: string | null,
  sessionId?: string | null,
  explicitHostId?: string | null,
) {
  if (!uri || URL.parse(uri)?.hostname) return null
  const hostId =
    explicitHostId ??
    (id ? attachmentHost(id) : null) ??
    (sessionId ? hostOfSessionKey(sessionId) : null) ??
    (projectPath ? (hostOfPath(projectPath) ?? botWorkspaceHost(projectPath)) : null)
  const platform =
    hostId === null
      ? hostPlatform()
      : (otherHosts(useHostsStore.getState()).find((h) => h.id === hostId)?.platform ?? 'linux')
  const path = fileUrlPath(uri, platform)
  if (!path) return null
  const relativePath =
    projectPath && hostId === hostOfPath(projectPath) ? relativeToRoot(path, projectPath) : null
  return { hostId, path, relativePath }
}

// Pasted images and images from another host still open from their stored bytes.
export function revealImageAttachment(
  attachment: Pick<Attachment, 'uri' | 'id'>,
  projectPath: string | null,
  sessionId: string | null,
  hostId?: string | null,
): boolean {
  if (isWeb) return false
  const location = attachmentLocation(attachment, projectPath, sessionId, hostId)
  if (!location || location.hostId !== null) return false
  const { path, relativePath } = location
  if (projectPath && relativePath) showFileInManager(path, { projectPath, relativePath })
  else locateOutsideFile(path)
  return true
}

/** The viewer can also uncover a remote project tab or reveal a local WSL file. */
export function showImageAttachmentAction(
  attachment: Attachment,
  projectPath: string | null,
  sessionId: string | null,
) {
  const location = attachmentLocation(attachment, projectPath, sessionId)
  if (!location) return null
  const { hostId, relativePath } = location
  if (!isWeb && hostId === null) {
    return { inFiles: false, show: () => revealImageAttachment(attachment, projectPath, sessionId) }
  }
  if (!projectPath || hostId !== hostOfPath(projectPath)) return null
  if (!relativePath && !isLocallyOpenablePath(projectPath)) return null
  return {
    inFiles: !!relativePath,
    show: () =>
      openAttachmentPath(
        { type: 'file', uri: attachment.uri, id: attachment.id },
        projectPath,
        undefined,
        hostId,
      ),
  }
}

// A path on a different host must never be opened on the controlling computer.
export async function openAttachmentPath(
  attachment: Pick<Attachment, 'type' | 'uri'> & { id?: string },
  projectPath: string | null,
  // Omitted for the image viewer's explicit Show in Files/Finder action.
  sessionId?: string | null,
  explicitHostId?: string | null,
): Promise<void> {
  const location = attachmentLocation(attachment, projectPath, sessionId, explicitHostId)
  if (!location) return
  const { hostId: remoteHostId, path, relativePath } = location
  if (attachment.type === 'file' && projectPath && relativePath) {
    return openSessionFile(sessionId ?? null, { projectPath, path: relativePath, line: null })
  }
  if (sessionId !== undefined && attachment.type === 'file') {
    const hostId = remoteHostId ?? (projectPath ? transferHostIdOf(projectPath) : null)
    if (hostId) return downloadHostFile(hostId, path)
    if (!isWeb) return openOutsideSessionFile(sessionId, projectPath, path, null)
  }
  if (remoteHostId !== null && !isWeb) {
    const wslDistro = localWslDistroForHost(remoteHostId)
    const mapped = wslDistro ? mapWslPathToWindows(path, wslDistro) : null
    if (mapped) {
      await window.kettu.shell.showItem(mapped)
      return
    }
    await copyPath(path)
    return
  }
  await window.kettu.shell.showItem(path)
}
