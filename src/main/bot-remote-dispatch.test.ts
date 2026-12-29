import { expect, it, vi } from 'vitest'
import { archiveRemoteBotSession, type BotArchiveRemoteCall } from './bot-remote-dispatch'

const call: BotArchiveRemoteCall = {
  kind: 'archive_session',
  hostId: 'host',
  sessionId: 'work',
  summary: { title: 'Finished', context: 'Done' },
}

it('keeps Bot work when the host would silently ignore the summary', async () => {
  const callHost = vi.fn(async () => null)
  const result = await archiveRemoteBotSession({
    call,
    callHost,
    host: { version: '0.1.112', connection: { state: 'online', peer: true } },
  })
  expect(callHost).not.toHaveBeenCalled()
  expect(result).toMatchObject({ ok: false, code: 'outdated' })
})

it('never retries a summary archive as a plain user archive', async () => {
  const callHost = vi.fn(async () => {
    throw new Error('Unknown method')
  })
  const result = await archiveRemoteBotSession({
    call,
    callHost,
    host: { version: '0.2.0', connection: { state: 'online', peer: true } },
  })
  expect(callHost).toHaveBeenCalledTimes(1)
  expect(result).toMatchObject({ ok: false, code: 'outdated' })
})

it('forwards the summary to a Lite host advertising support', async () => {
  const callHost = vi.fn(async () => null)
  const result = await archiveRemoteBotSession({
    call,
    callHost,
    host: {
      version: '0.1.113-beta.8.lite',
      connection: { state: 'online', peer: true, features: ['auto-archive-summary'] },
    },
  })
  expect(callHost).toHaveBeenCalledWith('host', 'sessions.toolArchive', {
    sessionId: 'work',
    subSessions: true,
    summary: call.summary,
  })
  expect(result.ok).toBe(true)
})

it('retains the plain archive fallback on older hosts without a summary', async () => {
  const callHost = vi
    .fn()
    .mockRejectedValueOnce(new Error('Unknown method'))
    .mockResolvedValueOnce(null)
  const result = await archiveRemoteBotSession({
    call: { kind: 'archive_session', hostId: 'host', sessionId: 'work' },
    callHost,
  })
  expect(callHost).toHaveBeenLastCalledWith('host', 'sessions.archive', {
    sessionId: 'work',
    subSessions: true,
  })
  expect(result.ok).toBe(true)
})
