import type { MediaGrant } from '@shared/media'
import { openDoc, selectDoc, docKey, useViewStore } from './view'

type MarkdownPreview =
  { text: string; name?: string } | { path: string; projectPath: string; line: number | null }

/** A read-only snapshot or an outside path waiting for the user's permission to read it. */
export interface MarkdownTab {
  kind: 'markdown'
  id: string
  sessionId: string
  content: MarkdownPreview
  /** Filled only after the user confirms the outside path. */
  approvedText?: string
  approvedMedia?: MediaGrant
}

let nextId = 0

export function openMarkdownPreview(
  panel: string,
  sessionId: string,
  content: MarkdownPreview,
): void {
  if ('text' in content) {
    const open = useViewStore
      .getState()
      .sideDocs[panel]?.find(
        (tab) =>
          tab.kind === 'markdown' &&
          tab.sessionId === sessionId &&
          'text' in tab.content &&
          tab.content.name === content.name &&
          tab.content.text === content.text,
      )
    if (open) return selectDoc(panel, docKey(open))
  }
  openDoc(panel, { kind: 'markdown', id: String(++nextId), sessionId, content }, { preview: true })
}
