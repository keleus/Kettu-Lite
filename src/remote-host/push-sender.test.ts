import { expect, it } from 'vitest'
import { withoutActions } from './push-sender'

it('retains only routing IDs when hiding archive completion details', () => {
  expect(
    withoutActions({
      kind: 'turn-ended',
      sessionId: 'session',
      inboxItemId: 'ibx-summary',
      project: 'private',
      agentId: 'agent',
      changedFiles: 3,
    }),
  ).toEqual({ kind: 'turn-ended', sessionId: 'session', inboxItemId: 'ibx-summary' })
})
