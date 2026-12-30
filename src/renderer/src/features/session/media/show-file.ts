import { isLocalProject, revealMediaByName } from '@renderer/features/files/file-location'
import { parseFileRef } from '@renderer/features/files/file-refs'
import { isLocallyOpenablePath } from '@renderer/features/files/wsl-local'
import { isWeb } from '@renderer/lib/platform'
import { openFile } from '@renderer/stores/files'

function canRevealLocally(projectPath: string | null): boolean {
  return !isWeb && (projectPath === null || isLocallyOpenablePath(projectPath))
}

/** Local pictures and MP4s reveal their original. Other project files open in Files. */
export function showFileAction(path: string, projectPath: string | null, url: string) {
  if (projectPath && isLocalProject(projectPath, isWeb) && revealMediaByName(path)) {
    return { inFiles: false, show: () => window.kettu.media.reveal(url) }
  }
  const ref = projectPath ? parseFileRef(path, projectPath) : null
  // Neither a browser nor this computer has a file manager of another host's (except local WSL 2 on Windows).
  if (!ref && !canRevealLocally(projectPath)) return null
  return {
    inFiles: !!ref,
    show: (): Promise<void> => {
      if (ref && projectPath) {
        openFile(projectPath, ref.path, null, { preview: true })
        return Promise.resolve()
      }
      return window.kettu.media.reveal(url)
    },
  }
}

/**
 * Shows any file in the file manager where this computer has the host's; elsewhere, a project file
 * in the Files pane as `showFileAction` does, and null for any other.
 */
export function revealFileAction(path: string, projectPath: string | null, url: string) {
  if (!canRevealLocally(projectPath)) {
    return showFileAction(path, projectPath, url)
  }
  return { inFiles: false, show: (): Promise<void> => window.kettu.media.reveal(url) }
}

/** Whether a path a reply names is inside the session's project. */
export function insideProject(path: string, projectPath: string | null): boolean {
  return projectPath !== null && !/^~[\\/]/.test(path) && parseFileRef(path, projectPath) !== null
}
