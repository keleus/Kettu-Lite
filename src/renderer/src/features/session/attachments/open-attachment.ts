import type { Attachment } from '@shared/thread'
import { mapWslPathToWindows } from '@shared/wsl-path'
import { localWslDistroForHost } from '@renderer/features/files/wsl-local'
import { copyPath } from '@renderer/lib/copy-path'
import { fileUrlPath } from '@renderer/lib/format'
import { attachmentHost } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { hostPlatform, isWeb } from '@renderer/lib/platform'
import { relativeToRoot } from '@shared/file-location'
import { openOutsideSessionFile, openSessionFile } from '@renderer/features/files/session-file'
import { otherHosts, useHostsStore } from '@renderer/stores/hosts'
import { downloadHostFile, transferHostIdOf } from '@renderer/stores/transfers'

// A path on a different host must never be opened on the controlling computer.
export async function openAttachmentPath(
  attachment: Pick<Attachment, 'type' | 'uri'> & { id?: string },
  projectPath: string | null,
  // Omitted for the image viewer's explicit Show in Files/Finder action.
  sessionId?: string | null,
  explicitHostId?: string | null,
): Promise<void> {
  const remoteHostId =
    explicitHostId ??
    (attachment.id ? attachmentHost(attachment.id) : null) ??
    (projectPath ? hostOfPath(projectPath) : null)
  const platform =
    remoteHostId !== null
      ? (otherHosts(useHostsStore.getState()).find((h) => h.id === remoteHostId)?.platform ??
        'linux')
      : hostPlatform()
  if (attachment.uri && URL.parse(attachment.uri)?.hostname) return
  const path = attachment.uri ? fileUrlPath(attachment.uri, platform) : null
  if (!path) return
  if (attachment.type === 'file' && projectPath && remoteHostId === hostOfPath(projectPath)) {
    const inside = relativeToRoot(path, projectPath)
    if (inside) return openSessionFile(sessionId ?? null, { projectPath, path: inside, line: null })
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
