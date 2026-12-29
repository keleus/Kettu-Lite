import { expect, it } from 'vitest'
import type { PortChannel } from '@shared/port-channel'
import { DeviceAgentPort, openDeviceAgentPort } from './device-agent-port'
import { memoryPorts } from './testing/memory'

function setup() {
  const [first, host] = memoryPorts()
  const [next, replacement] = memoryPorts()
  const gate = Promise.withResolvers<PortChannel | null>()
  const opening = Promise.withResolvers<void>()
  const seen: unknown[] = []
  const sent: unknown[] = []
  const closed = Promise.withResolvers<void>()
  const ready = Promise.withResolvers<void>()
  const port = new DeviceAgentPort(first, () => {
    opening.resolve()
    return gate.promise
  })
  port.onMessage((data) => {
    seen.push(data)
    if ((data as { type?: string }).type === 'resync') ready.resolve()
  })
  port.onClose(() => closed.resolve())
  replacement.onMessage((data) => {
    sent.push(data)
    replacement.send({ type: 'response', id: (data as { id: number }).id, result: {} })
  })
  const renew = () => {
    host.send({ type: 'agent:renewing' })
    host.close()
    return opening.promise
  }
  return { port, host, next, gate, seen, sent, ready, closed, renew, replacement }
}

it('resyncs a paired session without replaying writes or approvals across a planned change', async () => {
  const { port, next, gate, seen, sent, ready, renew } = setup()
  port.send({ type: 'request', id: 1, method: 'sessions.send', params: {} })
  await renew()
  port.send({ type: 'request', id: 2, method: 'permissions.respond', params: {} })
  gate.resolve(next)
  await ready.promise
  expect(seen).toMatchObject([
    { type: 'error', id: 1, error: { code: 'host_restarted' } },
    { type: 'error', id: 2, error: { code: 'host_restarted' } },
    { type: 'resync' },
  ])
  port.send({ type: 'request', id: 3, method: 'sessions.snapshot', params: {} })
  await expect.poll(() => seen.length).toBe(4)
  expect(sent).toEqual([{ type: 'request', id: 3, method: 'sessions.snapshot', params: {} }])
  port.close()
})

it('ends an unplanned disconnect and never retains a revoked device port', async () => {
  const crash = setup()
  crash.host.close()
  await crash.closed.promise
  const revoked = setup()
  await revoked.renew()
  revoked.gate.resolve(null)
  await revoked.closed.promise
  expect(revoked.seen).toEqual([])
  const removed = setup()
  await removed.renew()
  const detached = Promise.withResolvers<void>()
  removed.replacement.onClose(() => detached.resolve())
  removed.port.close()
  removed.gate.resolve(removed.next)
  await detached.promise
  expect(removed.seen).toEqual([])
})

it('recovers an unanswered snapshot racing the renewal marker without repeating other work', async () => {
  const { port, host, next, gate, seen, sent, ready, renew } = setup()
  const snapshot = {
    type: 'request',
    id: 1,
    method: 'sessions.snapshot',
    params: { sessionId: 'a', from: 12 },
  }
  port.send(snapshot)
  host.send({ type: 'response', id: 1, result: {} })
  port.send({ ...snapshot, id: 2 })
  port.send({ ...snapshot, id: 3, method: 'permissions.respond' })
  await renew()
  gate.resolve(next)
  await ready.promise
  await expect.poll(() => sent).toEqual([{ ...snapshot, id: 2 }])
  await expect
    .poll(() => seen)
    .toMatchObject([
      { type: 'response', id: 1 },
      { type: 'error', id: 3, error: { code: 'host_restarted' } },
      { type: 'resync' },
      { type: 'response', id: 2 },
    ])
  port.close()
})

it('holds only bounded snapshot reads until the authenticated port is ready', async () => {
  const { port, next, gate, seen, sent, ready, renew } = setup()
  await renew()
  const snapshot = {
    type: 'request',
    id: 4,
    method: 'sessions.snapshot',
    params: { sessionId: 'a' },
  }
  port.send(snapshot)
  port.send({ ...snapshot, id: 5, method: 'sessions.create' })
  expect(seen).toMatchObject([{ type: 'error', id: 5 }])
  gate.resolve(next)
  await ready.promise
  await expect.poll(() => sent).toMatchObject([snapshot])
  port.close()
})

it('rechecks the paired device after waiting for an agent port', async () => {
  const device = {
    id: 'phone',
    name: 'Phone',
    publicKey: 'bound-key',
    account: 'owner',
    kind: 'ios',
    platform: 'ios',
    model: '',
    addedAt: 1,
    lastConnectedAt: null,
  }
  for (const reason of ['removal', 'replacement', 'hold', 'account']) {
    const [port, other] = memoryPorts()
    const closed = Promise.withResolvers<void>()
    other.onClose(() => closed.resolve())
    let changed = false
    const server = {
      get account() {
        return changed && reason === 'account' ? 'other' : 'owner'
      },
      holds: () => changed && reason === 'hold',
      options: {
        devices: {
          get: () =>
            !changed
              ? device
              : reason === 'removal'
                ? null
                : reason === 'replacement'
                  ? { ...device, publicKey: 'new-key' }
                  : device,
        },
        openAgentPort: async () => {
          changed = true
          return port
        },
      },
    }
    expect(await openDeviceAgentPort(server, device, undefined, 2)).toBeNull()
    await closed.promise
  }
})
