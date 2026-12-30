import { expect, it } from 'vitest'
import { parseFromSession } from '@shared/thread'
import { parseDeliveryReport } from '../bots/delivery'
import { botToolsForRole } from '../bots/tools'

it('keeps the merge review on a stored session message without accepting a forged reviewer or delivery action', () => {
  const from = { sessionId: 'child', title: 'Fix' }
  const review = { summary: 'Ready for review', checks: [{ name: 'unit', ok: true }], pr: 42 }
  expect(
    parseFromSession({ ...from, mergeReview: { ...review, choice: 'merge', sessionId: 'other' } }),
  ).toEqual({ ...from, mergeReview: review })
  expect(parseFromSession({ ...from, mergeReview: { summary: 42 } })).toEqual(from)
  expect(
    parseFromSession({ ...from, hostId: 'remote', mergeReview: review })?.mergeReview,
  ).toBeUndefined()
  expect(
    parseFromSession({
      ...from,
      mergeReview: { ...review, checks: [{ name: 'test', ok: false }] },
    }),
  ).toEqual(from)
})

it('requires a reviewer session only for a directed agent review', () => {
  const report = { summary: 'Ready' }
  expect(parseDeliveryReport({ ...report, review_by: 'parent' })).toMatchObject({
    reviewBy: 'parent',
  })
  expect(
    parseDeliveryReport({ ...report, review_by: 'agent', reviewer_session_id: 'reviewer' }),
  ).toMatchObject({ reviewBy: 'agent', reviewerSessionId: 'reviewer' })
  for (const input of [
    { review_by: 'agent' },
    { review_by: 'agent', reviewer_session_id: '  ' },
    { review_by: 'parent', reviewer_session_id: 'other' },
    { review_by: 'user', reviewer_session_id: 'other' },
    {
      review_by: 'agent',
      reviewer_session_id: 'reviewer',
      steps: [{ kind: 'merge', state: 'done' }],
    },
  ])
    expect(typeof parseDeliveryReport({ ...report, ...input })).toBe('string')
})

it('limits the delivery tool to reviewers appropriate to the session role', () => {
  function reviewers(
    origin: 'user' | 'bot_work' | 'bot_main' | 'routine' | 'subagent' | 'task',
    isDerived = false,
  ) {
    const tool = botToolsForRole({ origin, isDerived }).find((t) => t.name === 'report_delivery')
    return (tool?.inputSchema.properties?.review_by as { enum: string[] } | undefined)?.enum
  }
  expect(reviewers('user', true)).toEqual(['parent', 'user'])
  expect(reviewers('user')).toEqual(['agent', 'user'])
  expect(reviewers('bot_work')).toContain('parent')
  expect(reviewers('bot_work')).not.toContain('agent')
  for (const role of ['bot_main', 'routine', 'subagent', 'task'] as const)
    expect(reviewers(role)).toBeUndefined()
})
