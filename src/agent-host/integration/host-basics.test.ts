import { describe, expect, it, vi } from 'vitest'
import { startTestHost } from '../testing/harness'
import type { Diagnostics } from '../diagnostics'
import type { PortDevice } from '@shared/remote/device'

vi.setConfig({ testTimeout: 60_000 })

describe('the last used agent (#8054, #6874)', () => {
  it('follows the sessions the user starts or switches, from any device, and no others', async () => {
    const host = await startTestHost({ fakeAs: ['pi', 'opencode'] })
    try {
      const window = host.connect()
      const phone = host.connect({
        id: 'd'.repeat(32),
        name: 'Phone',
        platform: 'ios',
      } as PortDevice)
      const used = () =>
        host.sent.flatMap((message) =>
          message.type === 'host:agent-used' ? [message.agentId] : [],
        )
      const content = [{ type: 'text' as const, text: 'hello' }]
      const start = { projectPath: host.project, prompt: content }

      const projectAgent = async () =>
        (await window.request('projects.list', undefined)).find((p) => p.path === host.project)
          ?.lastUsedAgent
      const own = await window.request('sessions.create', { ...start, agentId: 'pi' })
      expect(await projectAgent()).toBe('pi')
      expect(used()).toEqual(['pi'])
      await phone.request('sessions.create', { ...start, agentId: 'opencode' })
      expect(used()).toEqual(['pi', 'opencode'])

      const child = await window.request('sessions.create', {
        ...start,
        agentId: 'pi',
        parentId: own.id,
      })
      await window.request('sessions.create', {
        ...start,
        agentId: 'pi',
        remoteStartedBy: { hostId: 'e'.repeat(32), sessionId: 's-elsewhere' },
      })
      expect(used()).toEqual(['pi', 'opencode'])
      expect(await projectAgent()).toBe('opencode')

      await window.open(own.id)
      await window.open(child.id)
      await window.untilStatus(own.id, 'ready')
      await window.untilStatus(child.id, 'ready')
      await window.request('sessions.switchAgent', {
        sessionId: child.id,
        agentId: 'opencode',
        content,
      })
      expect(used()).toEqual(['pi', 'opencode'])
      await window.request('sessions.switchAgent', {
        sessionId: own.id,
        agentId: 'opencode',
        content,
      })
      expect(used()).toEqual(['pi', 'opencode', 'opencode'])
    } finally {
      await host.stop()
    }
  })
})

it('defers host renewal between turns without dropping an attached agent', async () => {
  const exit = vi.fn()
  const host = await startTestHost({ fakeAs: ['pi'], onExit: exit })
  try {
    const window = host.connect()
    const session = await window.request('sessions.create', {
      projectPath: host.project,
      agentId: 'pi',
      prompt: [{ type: 'text', text: 'hello' }],
    })
    await window.open(session.id)
    await window.untilStatus(session.id, 'ready')
    const runtime = host.host.agents.runtime('pi')
    expect(runtime).toBeTruthy()
    await host.host.renewForUpdate(false)
    expect(host.sent.at(-1)?.type).toBe('host:renew-deferred')
    expect(exit).not.toHaveBeenCalled()
    expect(host.host.agents.runtime('pi')).toBe(runtime)
    expect(runtime?.connection.isClosed).toBe(false)

    await host.host.renewForUpdate(true)
    expect(host.sent.some((message) => message.type === 'host:updating')).toBe(true)
    expect(exit).toHaveBeenCalledOnce()
    expect(runtime?.connection.isClosed).toBe(true)
  } finally {
    await host.stop()
  }
})

describe('listing translation', () => {
  it('says that no agent can translate, and logs it without the text', async () => {
    // Without deletion no session can be hidden, so nothing may run in the background.
    const host = await startTestHost({ agentEnv: { FAKE_AGENT_WITHOUT: 'delete,close' } })
    try {
      const text = 'Builds the private quarterly numbers page.'
      await expect(
        host.connect().request('market.translateListing', { text, language: 'zh-CN' }),
      ).rejects.toMatchObject({
        code: 'unavailable',
        message: expect.stringContaining('lightweight tasks') as string,
      })
      const { diagnostics } = host.host as unknown as { diagnostics: Diagnostics }
      const logged = diagnostics.logEntries().filter((entry) => entry.level === 'warn')
      expect(logged.map((entry) => entry.message)).toContainEqual(
        expect.stringMatching(/could not translate a listing: no-(?:hidden-)?agent/),
      )
      expect(JSON.stringify(diagnostics.logEntries())).not.toContain('quarterly')
    } finally {
      await host.stop()
    }
  })
})

it('keeps a routine disabled when its creator requests it over RPC', async () => {
  const host = await startTestHost({ fakeAs: ['claude-code'] })
  try {
    const routine = await host.connect().request('routines.create', {
      name: 'Morning check',
      prompt: 'What is due?',
      agentId: 'claude-code',
      projectPath: host.project,
      options: [],
      enabled: false,
      trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
      scope: { level: 'read', web: false },
      timeLimitMinutes: 60,
      keptRunSessions: 10,
    })
    expect(routine).toMatchObject({ enabled: false, state: 'off', nextRunAt: null })
  } finally {
    await host.stop()
  }
})
