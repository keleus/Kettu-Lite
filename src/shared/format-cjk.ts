const CJK_CHAR = /[\u3400-\u9FFF\uF900-\uFAFF]/
const ASCII_ALNUM = /[A-Za-z0-9]/
const CJK_SLOT_RE = /\uE000(\d+)\uE001/g

function needsCjkLatinSpace(left: string, right: string): boolean {
  if (!left || !right) return false
  return (
    (CJK_CHAR.test(left) && ASCII_ALNUM.test(right)) ||
    (ASCII_ALNUM.test(left) && CJK_CHAR.test(right))
  )
}

/**
 * Formats a localized template by inserting a single space ONLY at the boundary between
 * surrounding Chinese template copy and each inserted value — never altering a single character
 * inside inserted commands, file paths, agent questions, step names, Bot names, or agent names.
 */
export function formatCjkBoundaries(render: (slot: (value: string) => string) => string): string {
  const values: string[] = []
  const rendered = render((value) => {
    const idx = values.length
    values.push(value)
    return `\uE000${idx}\uE001`
  })
  if (values.length === 0) return rendered

  let out = ''
  let lastIndex = 0
  CJK_SLOT_RE.lastIndex = 0
  for (let match = CJK_SLOT_RE.exec(rendered); match !== null; match = CJK_SLOT_RE.exec(rendered)) {
    const start = match.index
    const end = start + match[0].length
    const idx = Number(match[1])
    const value = values[idx] ?? ''
    out += rendered.slice(lastIndex, start)
    if (value.length > 0) {
      const prevChar = out.length > 0 ? out[out.length - 1]! : ''
      if (needsCjkLatinSpace(prevChar, value[0]!)) {
        out += ' '
      }
      out += value
      const nextChar = end < rendered.length ? rendered[end]! : ''
      if (nextChar !== '\uE000' && needsCjkLatinSpace(value[value.length - 1]!, nextChar)) {
        out += ' '
      }
    }
    lastIndex = end
  }
  out += rendered.slice(lastIndex)
  return out
}
