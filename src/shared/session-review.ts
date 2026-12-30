import {
  BOT_DELIVERY_MAX_CHECKS,
  BOT_DELIVERY_SUMMARY_CHARS,
  parseBotDeliveryCheck,
  type BotDeliveryCheck,
} from './bot-delivery'
import { cutText } from './whole-text'

/** Display data only. The host resolves the recipient and the sender independently. */
export interface SessionMergeReview {
  summary: string
  checks: BotDeliveryCheck[]
  pr?: number
  branch?: string
}

export function parseSessionMergeReview(raw: unknown): SessionMergeReview | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const o = raw as Record<string, unknown>
  if (typeof o.summary !== 'string' || !o.summary.trim() || !Array.isArray(o.checks)) return
  if (o.checks.length > BOT_DELIVERY_MAX_CHECKS) return
  const checks: BotDeliveryCheck[] = []
  for (const item of o.checks) {
    const check = parseBotDeliveryCheck(item)
    if (!check?.ok) return
    checks.push(check)
  }
  return {
    summary: cutText(o.summary.trim(), BOT_DELIVERY_SUMMARY_CHARS),
    checks,
    ...(typeof o.pr === 'number' && Number.isSafeInteger(o.pr) && o.pr > 0 ? { pr: o.pr } : {}),
    ...(typeof o.branch === 'string' && o.branch.trim()
      ? { branch: cutText(o.branch.trim(), 200) }
      : {}),
  }
}
