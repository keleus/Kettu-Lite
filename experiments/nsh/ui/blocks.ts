// Supply conservative block boundaries to Kettu's incremental chunker.
// A native TextView handles Markdown. No Streamdown, DOM or React is loaded.
export function parseMarkdownIntoBlocks(text: string): string[] {
  const parts: string[] = []
  let fence = '',
    start = 0,
    lineStart = 0
  while (lineStart < text.length) {
    const end = text.indexOf('\n', lineStart)
    const next = end < 0 ? text.length : end + 1
    const line = text.slice(lineStart, next).trimEnd()
    const mark = /^ {0,3}([\x60]{3,}|~{3,})(.*)$/.exec(line)
    if (mark) {
      const run = mark[1]!
      if (!fence) fence = run
      else if (run.startsWith(fence) && !mark[2]) fence = ''
    }
    if (!fence && !line && next < text.length && !/^[ \t\r\n>]/.test(text[next]!)) {
      parts.push(text.slice(start, next))
      start = next
    }
    lineStart = next
  }
  if (start < text.length) parts.push(text.slice(start))
  return parts
}
