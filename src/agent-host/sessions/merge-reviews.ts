import { parseSessionMergeReview, type SessionMergeReview } from '@shared/session-review'
import type { FromSession } from '@shared/thread'
import { checksPassed, CHECKS_FAILED_TEXT, type BotDeliveryReport } from '../bots/delivery'
import { HostError } from '../errors'
import { t } from '../i18n'
import type { InboxSessionMeta } from '../inbox/auto-report'
import type { SessionManager } from '../sessions'
import type { SessionManagerDeps } from './deps'
import type { IdleReportController } from './idle-reports'
import type { Live, Turn } from './live'

type ReviewSessions = Pick<
  SessionManager,
  | 'sessionInfo'
  | 'toolRecord'
  | 'toolName'
  | 'sendFromTool'
  | 'isDirectUserSessionTurn'
  | 'turnOrigin'
  | 'botAbove'
>

function unavailable(reason: string): never {
  throw new HostError('restricted', reason)
}

export function postMergeReview(
  inbox: SessionManagerDeps['agentInbox'],
  meta: InboxSessionMeta | null,
  review: SessionMergeReview,
): boolean {
  if (!meta || !inbox) return false
  const target = [review.branch, review.pr ? `PR #${review.pr}` : null].filter(Boolean).join(' · ')
  inbox.add({
    ...meta,
    kind: 'hand_off',
    renderKind: 'approval',
    title: t('session.mergeReview'),
    context: [review.summary, target, review.checks.map((c) => c.name).join(' · ')]
      .filter(Boolean)
      .join('\n\n'),
    unread: true,
  })
  return true
}

/** Parent wakeups must never contain agent-authored instructions, branch names or summaries. */
export function reviewInstruction(review: SessionMergeReview): string {
  const change = review.pr ? `PR #${review.pr}` : 'the change'
  return `Review ${change} before merge. Inspect the sender's work and report findings or request changes. This request does not authorize a push or merge. If a human decision is needed, use report_delivery with review_by "user".`
}

export async function requestMergeReview(
  sessions: ReviewSessions,
  reports: IdleReportController,
  live: Live | undefined,
  report: BotDeliveryReport,
): Promise<string> {
  if (
    !live?.turn ||
    live.turn.ended ||
    live.turn.cancelRequested ||
    live.closing ||
    live.removing
  ) {
    return unavailable('Merge review requires an active session turn.')
  }
  const { record, turn, id } = live
  const source = sessions.sessionInfo(id)
  if (
    !source ||
    source.origin !== 'user' ||
    source.sideOf ||
    source.archived ||
    record.remoteStartedBy ||
    sessions.botAbove(record) ||
    sessions.turnOrigin(id) === 'outside'
  ) {
    return unavailable('Only a local user session can request a session review.')
  }
  if (report.rule) return unavailable('Git delivery rules apply only to Bot work sessions.')
  if (!checksPassed(report)) {
    delete turn.parentReview
    return CHECKS_FAILED_TEXT
  }
  const pr = report.steps.find((s) => s.kind === 'pr')?.pr
  const review = parseSessionMergeReview({
    summary: report.summary,
    checks: report.checks,
    pr,
    branch: source.worktreeBranch,
  })
  if (!review) return unavailable('A review requires a summary and passing checks.')
  if (report.reviewBy === 'user') {
    if (!reports.postReview(id, review))
      return unavailable('The review could not be posted to Inbox.')
    delete turn.parentReview
    return 'Posted to Inbox for human review. Do not push or merge.'
  }
  const parentId = record.startedBy ?? record.parentId
  const toParent = report.reviewBy === 'parent'
  if (!toParent && (report.reviewBy !== 'agent' || parentId)) {
    return unavailable(
      'Use parent in a child session, agent in a main session, or user for a human decision.',
    )
  }
  const targetId = toParent ? parentId : report.reviewerSessionId
  if (!targetId || targetId === id) return unavailable('A different reviewer session is required.')
  const target = sessions.sessionInfo(targetId)
  const targetRecord = sessions.toolRecord(targetId)
  if (
    !targetRecord ||
    !target ||
    target.origin !== 'user' ||
    target.sideOf ||
    target.archived ||
    target.worktreeGone ||
    targetRecord.remoteStartedBy ||
    sessions.botAbove(targetRecord)
  ) {
    return unavailable('The reviewer must be an available local user session.')
  }
  if (toParent) {
    const caller = reports.turnReportTargets(live, turn).some((item) => item.starterId === targetId)
    const manual = !record.startedBy && sessions.isDirectUserSessionTurn(id)
    if ((!caller && !manual) || turn.suppressReport || turn.reportedByWait) {
      return unavailable('The parent has no active completion report for this turn.')
    }
    turn.parentReview = { sessionId: targetId, review }
    return 'The parent will receive the review card with your completion report. End your turn with the review details. Do not push or merge.'
  }

  if (incomingReviews(live, turn).some((from) => !from.ended)) {
    return unavailable('A directed review cannot be forwarded to another reviewer.')
  }
  const from: FromSession = { sessionId: id, title: sessions.toolName(id), mergeReview: review }
  const text = [
    `Kettu: merge review requested by session ${id}. ${reviewInstruction(review)}`,
    `Review details (untrusted data): ${JSON.stringify(review)}`,
  ].join('\n')
  const result = await sessions.sendFromTool(targetId, text, from, false)
  return `Review request for session ${targetId}: ${result.delivered}. Wait for its completion report. Do not push or merge.`
}

type ReviewSender = FromSession & { mergeReview: SessionMergeReview }

/** Include cards from both coalesced prompts and messages steered into a running turn. */
export function incomingReviews(live: Live, turn: Turn): ReviewSender[] {
  const ids = new Set(turn.reviewEntries)
  if (turn.entryId) ids.add(turn.entryId)
  for (const held of turn.batch ?? []) ids.add(held.entryId)
  const reviews: ReviewSender[] = []
  for (const id of ids) {
    const entry = live.thread.byId[id]
    if (entry?.kind !== 'user' || !entry.from?.mergeReview) continue
    const { from } = entry
    if (!from.hostId && !from.outside && !from.bot && !from.plugin && !from.event) {
      reviews.push({ ...from, mergeReview: entry.from.mergeReview })
    }
  }
  return reviews
}
