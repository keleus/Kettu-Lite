import type { ReplyCardMode } from './types'

/** A card from the Marketplace as the list names it. */
export interface ReplyCardOffer {
  /** `<author>/<card>`. */
  name: string
  /** When to use it, as in "plans tasks with dates". */
  when: string
  columns: readonly string[]
}

/** Further cards only make the list longer to read, so a session is told of at most this many. */
export const MAX_REPLY_CARD_OFFERS = 10

const oneLine = (text: string, most: number): string =>
  text.replace(/\s+/g, ' ').trim().slice(0, most)

// In ask mode rendering is still available. No formatting rules are added to the prompt.
export function replyCardsPrompt(
  mode: ReplyCardMode,
  offers: readonly ReplyCardOffer[] = [],
): string {
  if (mode !== 'auto') return ''
  const cards = offers
    .slice(0, MAX_REPLY_CARD_OFFERS)
    .map(({ name, columns }) => `${oneLine(name, 80)} (${oneLine(columns.join(' | '), 120)})`)
  return [
    'Automatic inline cards are enabled. Use a fenced `ui chart` with kind and a Markdown table when it clarifies a trend or comparison. Use `ui app` for self-contained HTML demos. Keep simple answers in prose. Show each result once. Keep verification screenshots private unless requested.',
    cards.length > 0 && `Custom cards: ${cards.join(', ')}.`,
  ]
    .filter(Boolean)
    .join(' ')
}
