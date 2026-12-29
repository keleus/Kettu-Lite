import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import type { HostMethod } from '@shared/agent-host'
import { generateKeyPair } from '@shared/remote/noise'
import { startTestHost } from '../agent-host/testing/harness'
import { tempFolder } from '../agent-host/testing/temp'
import { ActivityLog } from './activity'
import { DeviceStore } from './devices'
import { PairingCodes } from './pairing'
import { RemoteServer } from './server'
import { connectDevice, type TestDevice, type TestDeviceOptions } from './testing/device'
import { memoryPorts, memoryTransports } from './testing/memory'

async function pairedDevice(hello?: TestDeviceOptions['hello']) {
  const dir = await tempFolder('kettu-remote-')
  const agent = await startTestHost({ userDataPath: dir })
  onTestFinished(() => agent.stop())
  const log = () => {}
  const devices = await DeviceStore.load(dir, log)
  const hostKey = await generateKeyPair()
  const key = await generateKeyPair()
  await devices.add({
    publicKey: Buffer.from(key.publicKey).toString('base64'),
    name: 'Phone',
    kind: 'ios',
    platform: 'ios',
    model: 'iPhone 17 Pro',
  })
  const server = new RemoteServer({
    staticKey: hostKey,
    devices,
    activity: await ActivityLog.load(dir, log),
    pairing: new PairingCodes({
      hostKey: hostKey.publicKey,
      addresses: () => [],
      send: () => {},
    }),
    host: { name: 'Studio', platform: process.platform, version: '0.0.0-test' },
    uploads: path.join(dir, 'remote', 'uploads'),
    openAgentPort: async (device) => {
      const [remoteEnd, agentEnd] = memoryPorts()
      agent.host.connect(agentEnd as Parameters<typeof agent.host.connect>[0], device)
      return remoteEnd
    },
    changed: () => {},
    log,
  })
  onTestFinished(() => server.stop('stopping'))
  const [transport, hostEnd] = memoryTransports()
  server.accept(hostEnd)
  const device = await connectDevice({ transport, hostKey: hostKey.publicKey, key, hello })
  await device.first
  return { device, project: agent.project }
}

function call(device: TestDevice) {
  return (method: string, params?: unknown): Promise<unknown> =>
    device.port.request(method as HostMethod, params as never)
}

it('refuses legacy artifact frames and keeps raw content protected', async () => {
  const { device } = await pairedDevice()
  const id = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3'
  await expect(call(device)('artifacts.content', { id })).rejects.toMatchObject({
    code: 'forbidden',
  })
  for (const method of [
    'artifacts.list',
    'artifacts.openFrame',
    'artifacts.frameRuntime',
    'artifacts.closeFrame',
  ] as const) {
    await expect(call(device)(method, { id })).rejects.toMatchObject({ code: 'unavailable' })
  }
})

it('refuses legacy browser access on a paired desktop while serving sessions', async () => {
  const { device: app, project } = await pairedDevice({
    client: { kind: 'desktop', version: '1.0.0', platform: 'macOS 26.1' },
    features: ['browser'],
  })
  const created = await app.port.request('sessions.create', {
    agentId: 'fake-agent',
    projectPath: project,
    prompt: [{ type: 'text', text: 'Hello' }],
  })
  await app.port.untilStatus(created.id, 'ready')
  await expect(app.port.request('browser.tabs', { sessionId: created.id })).rejects.toMatchObject({
    code: 'unavailable',
  })
  await expect(
    app.port.request('browser.reportTabs', { sessionId: created.id, tabs: [] }),
  ).rejects.toMatchObject({ code: 'unavailable' })
  expect(app.port.events.some((event) => event.type === 'browser.call')).toBe(false)
  expect((await app.port.request('sessions.snapshot', { sessionId: created.id })).session.id).toBe(
    created.id,
  )
})

it('advertises summary support and validates it before archiving a remote session', async () => {
  const { device, project } = await pairedDevice({
    client: { kind: 'desktop', version: '0.2.0', platform: 'macOS 26.1' },
  })
  expect(await device.first).toMatchObject({
    features: expect.arrayContaining(['auto-archive-summary']),
  })
  const session = await device.port.request('sessions.create', {
    agentId: 'fake-agent',
    projectPath: project,
    prompt: [{ type: 'text', text: 'Hello' }],
  })
  const sessionId = session.id
  await device.port.untilStatus(sessionId, 'ready')
  await expect(
    call(device)('sessions.toolArchive', {
      sessionId,
      summary: { title: 'Finished', context: '  ' },
    }),
  ).rejects.toMatchObject({ code: 'invalid_params' })
  const before = await device.port.request('sessions.list', { excludeArchived: true })
  expect(before).toContainEqual(expect.objectContaining({ id: sessionId, archivedAt: null }))
  const summary = { title: 'Finished', context: 'All checks passed' }
  await device.port.request('sessions.toolArchive', { sessionId, summary })
  const after = await device.port.request('agentInbox.list', { status: 'all', finished: true })
  expect(after.items).toContainEqual(
    expect.objectContaining({
      ...summary,
      sessionId,
      autoArchiveSummary: true,
      sessionArchived: true,
    }),
  )
})
