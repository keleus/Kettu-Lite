import { describe, expect, it } from 'vitest'
import {
  serializeSessionMentionsPrompt,
  splitSessionMentionsPrompt,
  type SessionMentionRef,
} from '@shared/bot-session-mentions'
import { splitPrompt } from '@shared/prompt-blocks'
import { promptBlocks } from './connection'

const ref: SessionMentionRef = {
  kind: 'session',
  id: 'b',
  sessionId: 'session-b',
  hostId: 'paired',
  title: 'Session B',
  projectName: 'demo',
  projectPath: '/demo',
}

describe('session references in agent prompts', () => {
  it('keeps the target available for lookup without adding a send instruction', () => {
    const prompt = serializeSessionMentionsPrompt('Summarize [[session:b]] here.', [ref])
    const { text, blocks } = splitPrompt(prompt)
    expect(text).toBe('Summarize "Session B" here.')
    expect(blocks).not.toContain('send_message')
    expect(splitSessionMentionsPrompt(prompt)?.sessions).toMatchObject([
      { sessionId: ref.sessionId, hostId: ref.hostId },
    ])
  })

  it('upgrades queued references on the wire without rewriting user text or stored content', () => {
    const header =
      'Referenced sessions (the user picked these; read them with get_session / read_session_history and message them with send_message, using the exact id):'
    const request = 'Send this to [[session:b]] using send_message.'
    const current = serializeSessionMentionsPrompt(request, [ref])
    const legacy = current.replace(/Referenced sessions .+/, header)
    const suffix = '\n\nAttached artifact (use `read_artifact` to inspect):\n- example'
    const item = { type: 'text' as const, text: legacy + suffix }
    expect(splitSessionMentionsPrompt(legacy)).toEqual(splitSessionMentionsPrompt(current))
    expect(promptBlocks([item])).toEqual([{ type: 'text', text: current + suffix }])
    expect(item.text).toBe(legacy + suffix)
    expect(promptBlocks([{ type: 'text', text: header }])).toEqual([{ type: 'text', text: header }])
  })
})
