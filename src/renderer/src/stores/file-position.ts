import { isMarkdownPath } from '@shared/files'
import type { MarkdownModeAnchor } from '@shared/markdown-scroll-anchor'

export interface MarkdownPosition {
  markdownSource?: boolean
  markdownAnchor?: MarkdownModeAnchor | null
}

/** Reply links jump in the reader. Search results and review notes still target the editor. */
export function filePosition(
  path: string,
  line: number | null,
  preferReader: boolean,
): MarkdownPosition & { line: number | null } {
  if (preferReader && isMarkdownPath(path)) {
    return {
      line: null,
      markdownSource: false,
      markdownAnchor: line === null ? null : { line, ratio: 0 },
    }
  }
  return { line, markdownAnchor: null }
}
