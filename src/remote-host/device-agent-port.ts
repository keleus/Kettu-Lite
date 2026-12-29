// Keep the authenticated transport, terminal and device ports during a planned agent restart.
// Only a marker from the old agent's own MessagePort allows a handoff. A crash still disconnects.
import type { PortChannel } from '@shared/port-channel'
import type { FromPort, ToPort } from '@shared/port-rpc'
import { otherAccount, type PairedDevice, type PortDevice } from '@shared/remote/device'
import { portDeviceFromHello, RESUME_VERSION, type Resync } from '@shared/remote/protocol'

const MAX_PENDING = 4096
const MAX_SNAPSHOTS = 32
const HANDOFF_MS = 20_000

interface AgentPortServer {
  readonly account: string | null
  holds(id: string): boolean
  options: {
    devices: { get(id: string): PairedDevice | null }
    openAgentPort(device: PortDevice): Promise<PortChannel | null>
  }
}

/** Main may have to wait for a new agent process. Recheck the binding on both sides of that wait. */
export async function openDeviceAgentPort(
  server: AgentPortServer,
  device: PairedDevice,
  features: readonly string[] | undefined,
  version: number,
): Promise<PortChannel | null> {
  const { id, publicKey } = device
  const allowed = (): PairedDevice | null => {
    const paired = server.options.devices.get(id)
    return paired &&
      paired.publicKey === publicKey &&
      !server.holds(id) &&
      !otherAccount(paired, server.account)
      ? paired
      : null
  }
  const open = async (): Promise<PortChannel | null> => {
    const known = allowed()
    if (!known) return null
    const next = await server.options.openAgentPort(portDeviceFromHello(known, features))
    if (allowed()) return next
    next?.close()
    return null
  }
  const first = await open()
  return !first || version < RESUME_VERSION ? first : new DeviceAgentPort(first, open)
}

export class DeviceAgentPort implements PortChannel {
  private readonly pending = new Set<number>()
  private readonly snapshots = new Map<number, ToPort>()
  private closed = false
  private renewing = false
  private current: PortChannel | null
  private message?: (data: unknown) => void
  private ended?: () => void

  constructor(
    first: PortChannel,
    private readonly reopen: () => Promise<PortChannel | null>,
  ) {
    this.current = first
  }

  onMessage(listener: (data: unknown) => void): void {
    this.message = listener
    if (this.current) this.attach(this.current)
  }

  onClose(listener: () => void): void {
    this.ended = listener
    if (this.closed) listener()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.snapshots.clear()
    this.pending.clear()
    this.current?.close()
    this.current = null
    this.ended?.()
  }

  send(data: unknown): void {
    if (this.closed) return
    const { type, id, method, params } = data as {
      type?: unknown
      id?: unknown
      method?: unknown
      params?: { sessionId?: unknown; from?: unknown }
    }
    if (type === 'request' && typeof id === 'number') {
      if (this.pending.size >= MAX_PENDING || this.pending.has(id)) return this.close()
      // A read can reach the old port just after its last idle check and before its marker
      // reaches us. Keep only the small read arguments until the port answers.
      if (method === 'sessions.snapshot' && this.snapshots.size < MAX_SNAPSHOTS) {
        const { sessionId, from } = params ?? {}
        if (
          typeof sessionId === 'string' &&
          sessionId.length <= 256 &&
          (from === undefined || Number.isSafeInteger(from))
        )
          this.snapshots.set(id, { type, id, method, params: { sessionId, from } })
      }
      if ((!this.current || this.renewing) && !this.snapshots.has(id)) return this.interrupted(id)
      this.pending.add(id)
    }
    if (!this.renewing) this.current?.send(data)
  }

  private interrupted(id: number): void {
    this.message?.({
      type: 'error',
      id,
      error: { code: 'host_restarted', message: 'The session service restarted.' },
    } satisfies FromPort<never>)
  }

  private attach(port: PortChannel): void {
    port.onMessage((data) => {
      if (port !== this.current || !data || typeof data !== 'object') return
      const { type, id } = data as { type?: unknown; id?: unknown }
      if (type === 'agent:renewing') {
        this.renewing = true
        return
      }
      if ((type === 'response' || type === 'error') && typeof id === 'number') {
        this.pending.delete(id)
        this.snapshots.delete(id)
      }
      this.message?.(data)
    })
    port.onClose(() => {
      if (port !== this.current) return
      this.current = null
      if (!this.renewing) return this.close()
      // A write may already have run. Only unanswered snapshot reads can cross the handoff.
      for (const id of this.pending) {
        if (this.snapshots.has(id)) continue
        this.pending.delete(id)
        this.interrupted(id)
      }
      void this.replace()
    })
  }

  private async replace(): Promise<void> {
    const timeout = setTimeout(() => this.close(), HANDOFF_MS)
    try {
      const next = await this.reopen()
      if (!next) return this.close()
      if (this.closed) return next.close()
      this.renewing = false
      this.current = next
      this.attach(next)
      for (const read of this.snapshots.values()) next.send(read)
      this.message?.({ type: 'resync' } satisfies Resync)
    } catch {
      this.close()
    } finally {
      clearTimeout(timeout)
    }
  }
}
