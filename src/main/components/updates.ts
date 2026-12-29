import type { BrowserWindow } from 'electron'
import type { CancellationToken, UpdateInfo } from 'electron-updater'
import { compareReleaseVersions, type UpdateChannel, type UpdateComponent } from '@shared/updates'
import { liveContents } from '../live-contents'
import { createLogger } from '../log'
import { reloadMainWindow } from '../window'
import { ComponentCache, type DownloadJob, type PreparedRelease } from './cache'
import { HostCode, type HostPackage } from './host-code'
import {
  componentPlan,
  readComponentRelease,
  type ComponentPlan,
  type ComponentSet,
  type ReleaseProof,
} from './manifest'
import { ComponentWindows } from './windows'

const log = createLogger('component-updates')

export interface ComponentServices {
  canRefresh(): boolean
  agent(next: HostPackage | null): Promise<boolean>
  remote(next: HostPackage | null): Promise<boolean>
}

export class ComponentUpdates {
  readonly windows = new ComponentWindows()
  readonly agent = new HostCode((code) => this.failed('agent', code.sha512)?.agent ?? null)
  readonly remote = new HostCode((code) => this.failed('remote', code.sha512)?.remote ?? null)
  private readonly proofs = new WeakMap<UpdateInfo, ReleaseProof>()
  private readonly refused = new Set<string>()
  private current: ComponentSet
  private installed: PreparedRelease | null = null
  private trial: PreparedRelease | null = null
  private prepared: PreparedRelease | null = null
  private switching = false
  private readonly cache: ComponentCache
  services?: ComponentServices
  onFallback?: () => void
  offer: ComponentPlan | null = null

  private constructor(cache: ComponentCache) {
    this.cache = cache
    this.current = { ...cache.builtin }
  }

  static async open(
    main: string,
    profile: string,
    version: string,
    channel: UpdateChannel,
  ): Promise<ComponentUpdates | undefined> {
    const cache = await ComponentCache.open(main, profile, version)
    if (!cache) return
    const updates = new ComponentUpdates(cache)
    const [active, pending] = await Promise.all([
      cache.read('active'),
      cache.read('pending', channel),
    ])
    updates.installed = active
    if (pending && compareReleaseVersions(pending.plan.version, updates.version) > 0)
      updates.trial = pending
    const chosen = updates.trial ?? active
    if (chosen) {
      updates.current = { ...chosen.plan.components }
      updates.agent.active = chosen.agent
      updates.remote.active = chosen.remote
      updates.windows.active = chosen.ui
    }
    const keep = [updates.current, active?.plan.components ?? cache.builtin]
    await cache.prune(keep).catch((error: unknown) => log.warn(String(error)))
    return updates
  }

  get version(): string {
    return this.trial?.plan.version ?? this.installed?.plan.version ?? this.cache.version
  }

  get shellVersion(): string {
    return this.cache.version
  }

  /** A replacement starts before the entire release has been confirmed. */
  launchVersion(kind: 'agent' | 'remote'): string {
    const next = this.prepared
    return next && this.switching && next[kind] === this[kind].active
      ? next.plan.version
      : this.version
  }

  get applying(): boolean {
    return this.switching
  }

  get remaining(): UpdateComponent[] {
    const plan = this.offer
    return plan
      ? plan.changed.filter((kind) => this.current[kind].sha512 !== plan.components[kind].sha512)
      : []
  }

  /** A pending install becomes durable only once a real renderer has completed its launch. */
  watchFirstWindow(window: BrowserWindow): void {
    const page = liveContents(window)
    const trial = this.trial
    if (!page || (!trial && !this.windows.active)) return
    const ui = this.current.ui.sha512
    void this.windows
      .watch(page)
      .then(async (ready) => {
        if (!ready) {
          if (window.isDestroyed()) return
          this.windows.active = this.failed('ui', ui)?.ui ?? null
          reloadMainWindow(window)
          return
        }
        // A disabled remote service need not be started (or read the keychain) just to update.
        if (trial) await Promise.all([this.agent.starting, this.remote.starting])
        if (trial && this.trial === trial) {
          await this.cache.write('active', trial.plan)
          this.installed = trial
          this.trial = null
        }
      })
      .catch((error: unknown) => log.error('Could not confirm startup', error))
  }

  private failed(kind: UpdateComponent, digest: string): PreparedRelease | null {
    const previous = this.installed
    const installing = this.offer?.components[kind].sha512 === digest ? this.offer : null
    this.refused.add(installing?.version ?? this.version)
    // Keep a known-good version when a replacement fails before it reports ready. If the
    // installed code itself failed, the next fork must use the built-in entry.
    if (previous?.plan.components[kind].sha512 === digest) {
      this.installed = null
      void this.cache.write('active', null).catch((error: unknown) => log.warn(String(error)))
    }
    this.current[kind] = (this.installed?.plan.components ?? this.cache.builtin)[kind]
    this.trial = null
    if (!installing) this.onFallback?.()
    return this.installed
  }

  checked(info: UpdateInfo, proof: ReleaseProof): void {
    this.proofs.set(info, proof)
  }

  select(info: UpdateInfo, channel: UpdateChannel, allowed: boolean): void {
    const release = readComponentRelease(this.proofs.get(info))
    this.prepared = null
    this.offer =
      allowed && !this.trial && !this.refused.has(info.version) && release?.version === info.version
        ? componentPlan(this.current, this.version, channel, release)
        : null
  }

  discard(): void {
    this.prepared = null
    this.offer = null
  }

  async download(
    plan: ComponentPlan,
    job: Omit<DownloadJob, 'signal'>,
    token: CancellationToken | null,
  ): Promise<void> {
    const abort = new AbortController()
    const cancel = (): void => abort.abort()
    token?.once('cancel', cancel)
    if (token?.cancelled) cancel()
    try {
      // Keep the running set and the last confirmed release until a later download.
      await this.cache
        .prune([
          plan.components,
          this.current,
          this.installed?.plan.components ?? this.cache.builtin,
        ])
        .catch((error: unknown) => log.warn(String(error)))
      const prepared = await this.cache.prepare(plan, {
        ...job,
        signal: abort.signal,
        progress: (percent) => {
          if (!abort.signal.aborted && this.offer === plan) job.progress(percent)
        },
      })
      abort.signal.throwIfAborted()
      if (this.offer !== plan) throw new Error('Component update superseded')
      this.prepared = prepared
    } finally {
      token?.off('cancel', cancel)
    }
  }

  async installOnQuit(): Promise<void> {
    if (this.prepared) await this.cache.write('pending', this.prepared.plan)
  }

  /** A mixed release can refresh the window and connection while the old agent finishes work.
   * Do not repeat an already successful switch when a later service asks to wait. */
  async apply(plan: ComponentPlan, allowed: () => boolean): Promise<boolean> {
    const next = this.prepared
    const services = this.services
    if (this.switching || !services || next?.plan !== plan) return false
    const valid = (): boolean => this.prepared === next && allowed()
    this.switching = true
    try {
      let waiting = false
      for (const kind of ['ui', 'remote', 'agent'] as const) {
        if (!valid()) return false
        if (this.current[kind].sha512 === plan.components[kind].sha512) continue
        const applied =
          kind === 'ui'
            ? await this.windows.apply(next.ui, () => valid() && services.canRefresh())
            : await services[kind](next[kind])
        if (!applied) waiting = true
        else this.current[kind] = plan.components[kind]
      }
      if (waiting || !valid()) return false
      await this.cache.write('active', plan)
      if (!valid()) {
        await this.cache.write('active', this.installed?.plan ?? null)
        return false
      }
      this.installed = { ...next, ui: this.windows.active }
      this.discard()
      return true
    } catch (error) {
      this.refused.add(plan.version)
      if (valid()) this.discard()
      throw error
    } finally {
      this.switching = false
    }
  }
}
