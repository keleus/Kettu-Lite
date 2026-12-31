// What the Claude Code mapper makes of the SDK's messages, against the same thread model ACP fills.

import os from 'node:os'
import { describe, expect, it } from 'vitest'
import { applyPatches, threadFromSnapshot, type ThreadState } from '@shared/thread'
import { newTurnScope, type MapperContext, type MapperEffect } from '../session-updates'
import { ClaudeMapper } from './mapper'
import type { SdkMessage } from './sdk'

function run(
  messages: Record<string, unknown>[],
  usage: ThreadState['session']['usage'] = null,
  windowOf?: ConstructorParameters<typeof ClaudeMapper>[2],
) {
  let thread: ThreadState = threadFromSnapshot({
    session: {
      id: 's',
      agentId: 'claude-code',
      projectPath: os.tmpdir(),
      acpSessionId: 'claude-1',
      status: 'running',
      title: null,
      config: [],
      commands: [],
      usage,
      error: null,
      turnStartedAt: null,
      turnStartUsed: null,
      createdAt: 0,
      updatedAt: 0,
      parentId: null,
      origin: 'user',
      subagent: null,
      routine: null,
      queue: [],
      queuePaused: false,
    },
    entries: [],
    seq: 0,
  })
  const mapper = new ClaudeMapper('claude-1', os.tmpdir(), windowOf)
  const scope = newTurnScope()
  let n = 0
  const effects: MapperEffect[] = []
  for (const message of messages) {
    for (const delivery of mapper.live(message as unknown as SdkMessage) ?? []) {
      const ctx: MapperContext = {
        thread,
        replaying: false,
        cancelling: false,
        scope,
        now: 1_000,
        nextId: () => `e:${++n}`,
        sessionIdFor: () => null,
      }
      const out = delivery.map(ctx)
      effects.push(...out.effects)
      thread = applyPatches(thread, out.patches)
    }
  }
  return { thread, effects }
}

describe('streaming context usage', () => {
  const estimate = {
    id: 'msg',
    model: 'gateway-model',
    usage: { input_tokens: 400_000, output_tokens: 0 },
  }
  const startEstimate = {
    type: 'stream_event',
    uuid: 'start',
    event: { type: 'message_start', message: estimate },
  }
  const intermediate = {
    type: 'assistant',
    uuid: 'intermediate',
    message: {
      ...estimate,
      stop_reason: null,
      content: [{ type: 'thinking', thinking: 'Checking...' }],
    },
  }

  it('uses the compact limit before the model window is known', () => {
    const windowOf = () => ({ size: null, autoCompactWindow: 400_000 })
    const { thread } = run([startEstimate, intermediate], null, windowOf)
    expect(thread.session.usage).toMatchObject({ used: 0, size: 0 })
    expect(thread.session.lastRequest?.input).toBeNull()
  })

  it('does not confirm a matching intermediate assistant count at the compact limit', () => {
    const windowOf = () => ({ size: 1_000_000, autoCompactWindow: 400_000 })
    const previous = { used: 400_000, size: 1_000_000, cost: null, tokens: null }
    const { thread } = run([startEstimate, intermediate], previous, windowOf)
    expect(thread.session.lastRequest?.input).toBeNull()
  })

  it('records a request after compaction without settling usage on its estimate', () => {
    const windowOf = () => ({ size: 1_000_000, autoCompactWindow: 400_000 })
    const previous = { used: 0, size: 1_000_000, cost: null, tokens: null, pending: true }
    const { thread, effects } = run([startEstimate, intermediate], previous, windowOf)
    expect(thread.session.usage).toMatchObject(previous)
    expect(thread.session.lastRequest).toMatchObject({ input: null, cacheRead: null })
    expect(effects.filter((effect) => effect.kind === 'request')).toHaveLength(1)

    const final = {
      type: 'assistant',
      uuid: 'final',
      message: {
        ...estimate,
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Done.' }],
        usage: { input_tokens: 120, cache_read_input_tokens: 300, output_tokens: 12 },
      },
    }
    const result = run([startEstimate, intermediate, final], previous, windowOf)
    expect(result.thread.session.usage?.pending).toBeUndefined()
    expect(result.thread.session.usage?.used).toBe(432)
    expect(result.thread.session.lastRequest).toMatchObject({ input: 120, cacheRead: 300 })
    expect(result.effects.filter((effect) => effect.kind === 'request')).toHaveLength(1)
  })

  it.each([
    [400_000, 255_000],
    [450_000, 450_000],
  ])('defers an estimate of %i until the provider confirms %i tokens', (input, confirmed) => {
    const previous = {
      used: 250_000,
      size: 1_000_000,
      autoCompactWindow: 400_000,
      cost: null,
      tokens: null,
    }
    const start = {
      type: 'stream_event',
      uuid: 'start',
      event: {
        type: 'message_start',
        message: { id: 'msg', usage: { input_tokens: input, output_tokens: 0 } },
      },
    }
    const { thread } = run([start], previous)
    expect(thread.session.usage).toMatchObject(previous)
    expect(thread.session.lastRequest?.input).toBeNull()

    const final = {
      type: 'assistant',
      uuid: 'final',
      message: {
        id: 'msg',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Done.' }],
        usage: { input_tokens: confirmed, output_tokens: 12 },
      },
    }
    const { session } = run([start, final], previous).thread
    expect(session.usage?.used).toBe(confirmed + 12)
    expect(session.lastRequest?.input).toBe(confirmed)
  })
})
