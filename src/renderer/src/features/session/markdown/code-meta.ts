// What a code fence says about its block beyond the language.

import { isMarkdownPath } from '@shared/files'
import { closesFence, openingFence } from '@shared/markdown-code-fence'

const QUOTED = /\b(?:title|file|filename|name)=(?:"([^"]+)"|'([^']+)'|(\S+))/
const PATHLIKE = /^(?:[\w.~@-]+[\\/])*[\w.@-]*\.[\w-]+$|^(?:[\w.~@-]+[\\/])+[\w.@-]+$/

/**
 * The file a fence names: `title="src/a.ts"` (or `file=`, `filename=`, `name=`), else the first
 * word of the meta that looks like a path, as in ```` ```ts src/usage/day-key.ts ````. A language
 * written as `ts:src/a.ts` names one too.
 */
export function fenceFileName(language: string, meta: string | undefined): string | null {
  const colon = language.indexOf(':')
  if (colon > 0 && colon < language.length - 1) return language.slice(colon + 1)
  if (!meta) return null
  const quoted = QUOTED.exec(meta)
  if (quoted) return quoted[1] ?? quoted[2] ?? quoted[3] ?? null
  for (const word of meta.trim().split(/\s+/)) {
    if (word.startsWith('{') || word.includes('=')) continue
    if (PATHLIKE.test(word)) return word
  }
  return null
}

/** The line a fence's first line is, from `startLine=N` in its meta, as Streamdown reads it. */
export function fenceStartLine(meta: string | undefined): number | undefined {
  const match = meta ? /\bstartLine=(\d+)/.exec(meta) : null
  return match ? Number(match[1]) : undefined
}

/** The fence's language without a file name glued to it. */
export function fenceLanguage(language: string): string {
  const colon = language.indexOf(':')
  return colon > 0 ? language.slice(0, colon) : language
}

export function isMarkdownFence(language: string, file: string | null): boolean {
  return /^(?:md|markdown|mdx)$/i.test(language) || (file !== null && isMarkdownPath(file))
}

/** Unwrap a reply made entirely of one Markdown fence, preserving examples in longer replies. */
export function replyDocument(text: string): { text: string; name?: string } {
  const end = text.indexOf('\n')
  if (end === -1) return { text }
  const first = text.slice(0, end).trimEnd()
  const fence = openingFence(first)
  if (!fence) return { text }
  const info = first.trimStart().slice(fence.length).trim()
  const language = info.split(/\s+/, 1)[0]!
  const file = fenceFileName(language, info.slice(language.length))
  if (!isMarkdownFence(fenceLanguage(language), file)) return { text }
  const lines = text.split(/\r?\n/)
  const close = lines.findIndex((line, index) => index > 0 && closesFence(line, fence))
  if (close !== lines.length - 1) return { text }
  return { text: lines.slice(1, close).join('\n'), ...(file && { name: file }) }
}

export { FOLD_OVER, FOLDED_LINES, foldLines, inspectCodeLines } from '@shared/code-block-fold'
