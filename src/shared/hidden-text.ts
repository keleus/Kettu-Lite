// Text that does not read as it is: characters that draw nothing or reorder what stands around
// them, and blanks that push the rest out of sight. The phone apps go by the same rules.

/** Longer runs of blanks than this can push what follows them out of sight. */
const LONG_BLANKS = /[\t\p{Zs}]{16,}/u

// Controls but the tab, formats (which hold the bidirectional controls), line and paragraph
// separators and lone halves, then the characters that draw nothing although Unicode does not
// class them as any of these. No letter of a right-to-left script is among them.
const DRAWS_NOTHING =
  /(?!\t)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]|\u034f|[\u115f\u1160\u2065\u2800\u3164\uffa0\ufff0-\ufff8]|[\u17b4\u17b5]|[\u180b-\u180f]|[\ufe00-\ufe0f]|[\u{e0000}-\u{e0fff}]/u

// The one selector or joiner inside an emoji changes how it looks and hides nothing; a keycap is a
// digit, the selector and U+20E3.
const PICTOGRAPH = '[\\p{So}\\u{1f3fb}-\\u{1f3ff}]'
const IN_EMOJI = new RegExp(
  `(?<=${PICTOGRAPH})\\ufe0f|(?<=[0-9#*])\\ufe0f(?=\\u20e3)|(?<=${PICTOGRAPH}\\ufe0f?)\\u200d(?=${PICTOGRAPH})`,
  'gu',
)

/** Whether a line of text holds something its reader would not see, or see elsewhere. */
export function hidesText(line: string): boolean {
  return LONG_BLANKS.test(line) || DRAWS_NOTHING.test(line.replace(IN_EMOJI, ''))
}

function codePoint(char: string): string {
  return 'U+' + char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')
}

export function hiddenCodePoint(text: string): string | undefined {
  const char = DRAWS_NOTHING.exec(text.replaceAll('\n', ' ').replace(IN_EMOJI, ''))?.[0]
  return char && codePoint(char)
}

const HIDDEN_IN_LINE = new RegExp(DRAWS_NOTHING.source, 'gu')

/** Escape the controls in an already blocked preview so they cannot reorder its text. */
export function markHiddenCharacters(line: string): string {
  return line.replace(HIDDEN_IN_LINE, (char) => `⟦${codePoint(char)}⟧`)
}

// Preserve joiners inside emoji. All other zero-width and direction marks become literal text.
const PREVIEW_MARKS = new RegExp(
  `(${IN_EMOJI.source})|[\\p{Bidi_Control}\\u200b-\\u200d\\u2060\\ufeff]`,
  'gu',
)

export function markInvisibleText(value: string): { text: string; point?: string } {
  let point: string | undefined
  const text = value.replace(PREVIEW_MARKS, (char, emoji: string | undefined) => {
    if (emoji) return char
    const label = codePoint(char)
    point ??= label
    return `⟦${label}⟧`
  })
  return point ? { text, point } : { text }
}

const BLANK_RUNS = new RegExp(LONG_BLANKS.source, 'gu')

/** Only the Lite command preview can show these explicitly and bind approval to the original. */
export function visibleCommandWhitespace(command: string): string {
  // Brackets keep a dangling joiner from looking like part of an emoji next to the marker.
  return command.replace(/\r(?=\n)/g, '⟦CR⟧').replace(BLANK_RUNS, (run) => {
    if (/[^ \t]/.test(run)) return run
    return run.replace(/ +|\t+/g, (part) => `⟦${part.length}×${part[0] === ' ' ? '␠' : '␉'}⟧`)
  })
}
