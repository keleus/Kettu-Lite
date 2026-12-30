// Pure click and context menu availability rules for file references in replies.

import { resolveFileLinkLocalTarget } from '@shared/wsl-path'

export interface FileLinkActionInput {
  projectPath: string
  /** Absolute path as the project's host writes it (without any line suffix). */
  hostFile: string
  /** Whether the app is running in the web client rather than the desktop app. */
  web: boolean
  /** Local WSL 2 distribution name when running on Windows desktop and targeting a local WSL host. */
  wslDistro?: string | null
}

export interface FileLinkActions {
  /** Local absolute path that may be opened in its default app or revealed in the file manager, else null. */
  localFile: string | null
}

export type FileLinkClickTarget = 'files-pane' | 'default-app' | 'browser'

/** Determines whether a file reference exposes local desktop actions (default app, file manager). */
export function fileLinkActions({
  projectPath,
  hostFile,
  web,
  wslDistro,
}: FileLinkActionInput): FileLinkActions {
  return { localFile: resolveFileLinkLocalTarget({ projectPath, hostFile, web, wslDistro }) }
}

/** A page uses the same browser as Preview. Mod-click keeps the local file's default app. */
export function fileLinkClickTarget({
  localFile,
  mod,
  previewPage,
}: {
  localFile: string | null
  mod: boolean
  previewPage: boolean
}): FileLinkClickTarget {
  if (mod) return localFile !== null ? 'default-app' : 'files-pane'
  return previewPage ? 'browser' : 'files-pane'
}
