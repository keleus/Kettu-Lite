import { describe, expect, it, vi } from 'vitest'
import type { UserContent } from '@shared/thread'
import type { PromptBlock, RequeuedMessage } from '../connection'
import {
  createForegroundSteerState,
  dispatchSteer,
  promoteQuickReply,
  settleTurnSteers,
  type QuickReplySession,
} from './quick-reply'
import type { Query } from './sdk'

function makeSession(cancelAsyncMessage?: (uuid: string) => Promise<boolean>) {
  const query = {
    cancelAsyncMessage,
    backgroundTasks: vi.fn(async () => {}),
  } as unknown as Query
  const session: QuickReplySession & { capabilities: Set<string> } = {
    query,
    input: {},
    process: null,
    stale: false,
    turn: {
      cancelled: false,
      texts: null,
      resultSettling: false,
      awaitingSteer: false,
      pendingSteers: new Set(),
    },
    quickReplies: new Map(),
    foregroundSteer: createForegroundSteerState(),
    capabilities: new Set(['quick_reply_v1']),
  }
  return session
}

describe('promoteQuickReply unread-steer ordering and race handling (#13214)', () => {
  it.each(['idle', 'finished', 'cancelled'])('requeues across turns (%s)', async (state) => {
    const cancelGate = Promise.withResolvers<boolean>()
    const session = makeSession(() => cancelGate.promise)
    const prompt: PromptBlock[] = [{ type: 'text', text: 'do not drop me' }]
    const requeueContent: UserContent[] = [
      { type: 'text', text: 'do not drop me' },
      { type: 'ref', ref: { kind: 'image', mimeType: 'image/png', blob: 'abc123' } },
    ]
    let readState: 'pending' | boolean = 'pending'

    dispatchSteer(
      session,
      prompt,
      {
        quickReply: true,
        requeueContent,
        read: (promise) => {
          void promise.then((value) => {
            readState = value
          })
        },
      },
      () => 'qr-race',
    )

    const send = vi.fn(() => 'now-unused')
    const requeued: RequeuedMessage[] = []
    const promoting = promoteQuickReply(
      () => false,
      session,
      'qr-race',
      send,
      (item) => requeued.push(item),
    )

    // Turn settles while cancelAsyncMessage is in flight: must NOT prematurely mark read.
    const endedTurn = session.turn!
    endedTurn.cancelled = state === 'cancelled'
    session.turn = null
    settleTurnSteers(session, endedTurn)
    const nextRead = vi.fn()
    if (state !== 'idle') {
      session.turn = makeSession().turn!
      const read = (p: Promise<boolean>) => void p.then(nextRead)
      dispatchSteer(session, [], { quickReply: true, read }, () => 'qr-race')
    }
    const next = session.quickReplies.get('qr-race')
    await Promise.resolve()
    expect(readState).toBe('pending')

    // Now cancelAsyncMessage reports cancellation succeeded: message must resolve unread & requeue.
    cancelGate.resolve(true)
    await expect(promoting).resolves.toEqual({ interrupted: false })
    await Promise.resolve()

    expect(readState).toBe(false)
    expect(nextRead).not.toHaveBeenCalled()
    expect(session.quickReplies.get('qr-race')).toBe(next)
    if (session.turn) expect(session.turn.pendingSteers).toEqual(new Set(['qr-race']))
    expect(send).not.toHaveBeenCalled()
    expect(requeued).toEqual([{ text: 'do not drop me', content: requeueContent }])
  })
})
