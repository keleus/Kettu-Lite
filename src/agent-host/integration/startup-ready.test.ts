import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostToMain } from '@shared/host-control'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { hostSettings } from '../../main/settings-schema'
import { AgentHost } from '../host'
import type { ThreadWorker } from '../threads/store'

function raceTimeout<T>(promise: Promise<T>, ms: number): Promise<'timeout' | T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve('timeout'), ms)
    timer.unref?.()
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

function controllableThreadWorker(
  options: { stallOps?: ReadonlySet<string>; stallAll?: boolean } = {},
): {
  createWorker: () => ThreadWorker
  release: () => void
  ops: string[]
} {
  const ops: string[] = []
  let release = (): void => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })

  const answerFor = (req: {
    id: number
    op: string
    call?: { name?: string }
  }): { type: 'result'; id: number; value: unknown } => {
    if (req.op === 'task' && req.call?.name === 'all') {
      return { type: 'result', id: req.id, value: [] }
    }
    if (req.op === 'autofix' && req.call?.name === 'all') {
      return { type: 'result', id: req.id, value: [] }
    }
    if (req.op === 'routine' && req.call?.name === 'active') {
      return { type: 'result', id: req.id, value: [] }
    }
    if (req.op === 'artifact' && req.call?.name === 'claimOwners') {
      return { type: 'result', id: req.id, value: { changed: 1 } }
    }
    if (req.op === 'artifact' && req.call?.name === 'activeCommentBatches') {
      return { type: 'result', id: req.id, value: [] }
    }
    if (req.op === 'artifact' && req.call?.name === 'purge') {
      return { type: 'result', id: req.id, value: [] }
    }
    if (req.op === 'bots' && req.call?.name === 'requestWindow') {
      return { type: 'result', id: req.id, value: { rows: [], tails: {}, starts: [] } }
    }
    if (req.op === 'bots') {
      return { type: 'result', id: req.id, value: [] }
    }
    return { type: 'result', id: req.id, value: null }
  }

  const createWorker = (): ThreadWorker => {
    let messageListener: ((reply: unknown) => void) | null = null
    return {
      postMessage(message) {
        const req = message as { id: number; op: string; call?: { name?: string } }
        const key = req.call?.name ? `${req.op}.${req.call.name}` : req.op
        ops.push(key)
        const shouldStall =
          options.stallAll === true ||
          options.stallOps?.has(key) === true ||
          options.stallOps?.has(req.op) === true
        const reply = () => {
          messageListener?.(answerFor(req))
        }
        if (shouldStall) void gate.then(reply)
        else queueMicrotask(reply)
      },
      onMessage(listener) {
        messageListener = listener as (reply: unknown) => void
        const emitReady = () => {
          messageListener?.({ type: 'ready', status: 'ok' })
        }
        if (options.stallAll) void gate.then(emitReady)
        else queueMicrotask(emitReady)
      },
      onExit() {},
      async terminate() {},
    }
  }
  return { createWorker, release, ops }
}

describe('AgentHost startup non-blocking ready', () => {
  let dir: string
  let hosts: AgentHost[] = []

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kettu-startup-ready-'))
    hosts = []
  })

  afterEach(async () => {
    for (const host of hosts.splice(0)) {
      await host.shutdown()
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('skips legacy artifact ownership changes and defers autofix and routine SQLite reads', async () => {
    await writeFile(
      path.join(dir, 'published-artifacts.json'),
      JSON.stringify({
        version: 2,
        published: [
          {
            id: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3',
            target: 'kettu',
            accountId: 'acct-1',
          },
        ],
      }),
    )

    const slow = controllableThreadWorker({
      stallOps: new Set(['artifact.claimOwners', 'autofix.all', 'routine.active']),
    })
    const sent: HostToMain[] = []
    let readyAt: number | null = null

    const startPromise = AgentHost.start({
      userDataPath: dir,
      homeDir: dir,
      appVersion: '0.1.109',
      platform: process.platform,
      nodeRuntime: { command: process.execPath, env: {} },
      fakeAgentPath: null,
      settings: hostSettings(DEFAULT_SETTINGS, 'en'),
      baseEnv: { PATH: '', HOME: dir, USERPROFILE: dir },
      threadWorker: () => slow.createWorker(),
      send: (message) => {
        sent.push(message)
        if (message.type === 'host:ready') readyAt = Date.now()
      },
    })

    const outcome = await raceTimeout(startPromise, 1_500)
    expect(outcome).not.toBe('timeout')
    expect(readyAt).not.toBeNull()

    const host = outcome as AgentHost
    hosts.push(host)

    // Routine reconciliation starts after host:ready without blocking it.
    await vi.waitFor(() => {
      expect(slow.ops).not.toContain('artifact.claimOwners')
      expect(slow.ops).toContain('routine.active')
    })

    slow.release()
    await vi.waitFor(() => {
      expect(slow.ops).toContain('autofix.all')
      expect(sent.some((message) => message.type === 'host:artifacts-changed')).toBe(false)
    })
  })
})
