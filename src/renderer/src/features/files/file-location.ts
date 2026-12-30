// Pure helpers for locating project files on the current or a remote host.

import { MEDIA_IMAGE_NAME } from '@shared/media'
import { hostOfPath } from '@renderer/lib/host-paths'
export {
  hostFilePath,
  isAbsolutePath,
  relativeToRoot,
  resolveFilePath,
  type ResolvedFilePath,
} from '@shared/file-location'

/** Whether `projectPath` is on this computer and reachable by local editors and the file manager. */
export function isLocalProject(projectPath: string, web: boolean): boolean {
  return !web && hostOfPath(projectPath) === null
}

/** The thread already shows these files inline. A file link selects the original on disk. */
export function revealMediaByName(path: string): boolean {
  return MEDIA_IMAGE_NAME.test(path) || /\.(?:mp4|heic|heif|tiff?)$/i.test(path)
}
