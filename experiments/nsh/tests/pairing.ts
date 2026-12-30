// Only in the transport harness. A real pairing link is kept in memory,
// never exported. There is no discovery, relay, LAN address or saved key.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, connect, type Socket } from 'node:net'
import type { KeyPair } from '@shared/remote/noise'
import { pair } from '@shared/remote/pair'
import { parsePairingLink, type PairingState } from '@shared/remote/pairing'
import { PROTOCOL_VERSION, type DirectAddress } from '@shared/remote/protocol'
import { PairingCodes } from '../../../src/remote-host/pairing'
import type { RemoteServer } from '../../../src/remote-host/server'
import { streamTransport } from '../../../src/remote-host/stream-transport'
import { memoryTransports } from '../../../src/remote-host/testing/memory'

export type Kind = 'desktop' | 'ios'
export function testNetwork(hostKey: Uint8Array, tcp: boolean) {
  let address: DirectAddress | undefined
  let owner: RemoteServer | undefined
  const active = new Set<Socket>()
  const listener = createServer((socket) => {
    if (socket.remoteAddress !== '127.0.0.1' || !owner) {
      socket.destroy()
      return
    }
    active.add(socket)
    socket.once('close', () => active.delete(socket))
    owner.accept(streamTransport(socket))
  })
  const updates = new Map<number, PairingState>()
  const pairing = new PairingCodes({
    hostKey,
    addresses: () => (address ? [address] : []),
    send: (id, state) => {
      updates.set(id, state)
    },
  })
  async function start(server: RemoteServer) {
    owner = server
    if (!tcp) return
    listener.listen({ host: '127.0.0.1', port: 0, exclusive: true })
    await once(listener, 'listening')
    const local = listener.address()
    assert(local && typeof local === 'object' && local.address === '127.0.0.1')
    address = { host: local.address, port: local.port }
  }
  async function dial() {
    if (!address) {
      assert(owner && !tcp)
      const [client, server] = memoryTransports()
      owner.accept(server)
      return client
    }
    const socket = connect(address)
    await once(socket, 'connect')
    return streamTransport(socket)
  }
  async function enroll(key: KeyPair, kind: Kind, id: number) {
    pairing.open(id)
    const link = updates.get(id)
    assert(link?.state === 'waiting')
    const payload = parsePairingLink(link.link)
    assert(payload)
    assert.deepEqual(payload.addresses, address ? [address] : [])
    const controller = new AbortController()
    let code = ''
    const result = pair(
      {
        key,
        payload,
        dial,
        signal: controller.signal,
        client: { kind, version: '0.1.0', platform: kind === 'desktop' ? 'macOS' : 'iOS' },
        device: { name: 'Test device ' + id, model: 'Local probe' },
      },
      (progress) => {
        if (progress.state === 'waiting') code = progress.code ?? ''
      },
    )
    try {
      const deadline = Date.now() + 4000
      while (Date.now() < deadline && (!code || updates.get(id)?.state !== 'confirm')) {
        await new Promise((r) => setTimeout(r, 5))
      }
      const request = updates.get(id)
      assert(request?.state === 'confirm' && request.attempt && !request.device.known)
      assert(request.device.kind === kind && /^[0-9]{6}$/.test(code) && request.code === code)
      assert(pairing.answer(id, { name: request.device.name, add: true, attempt: request.attempt }))
      const success = await result
      assert(success && success.welcome.protocol === PROTOCOL_VERSION)
      assert(updates.get(id)?.state === 'added' && !pairing.current())
      success.opened.channel.close()
      await success.opened.channel.closed
    } finally {
      controller.abort()
      pairing.close(id)
      updates.delete(id)
    }
  }
  async function stop() {
    pairing.stop()
    for (const socket of active) socket.destroy()
    if (listener.listening) await new Promise<void>((r) => listener.close(() => r()))
  }
  return { pairing, dial, start, enroll, stop }
}
