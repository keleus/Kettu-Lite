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
  nextComponentPlan,
  readComponentRelease,
  type ComponentPlan,
  type ComponentSet,
  type ReleaseProof,
} from './manifest'
import { ComponentWindows } from './windows'

const log = createLogger('component-updates')

export interface ComponentServices {
  canRefresh(): boolean
  agent(next: HostPackage | null, confirmed: boolean): Promise<boolean>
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
  private overlay: PreparedRelease | null = null
  private pendingUi: PreparedRelease | null = null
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
    }
    updates.overlay = await cache.read('ui', channel, updates.current, updates.version)
    if (updates.overlay) updates.current.ui = updates.overlay.plan.components.ui
    updates.pendingUi = await cache.read(
      'pending-ui',
      channel,
      updates.current,
      updates.uiVersion ?? updates.version,
    )
    updates.restoreWindowCode()
    const keep = [updates.current, active?.plan.components ?? cache.builtin]
    if (updates.trial) keep.push(updates.trial.plan.components)
    if (updates.overlay) keep.push(updates.overlay.plan.components)
    await cache.prune(keep).catch((error: unknown) => log.warn(String(error)))
    return updates
  }

  private restoreWindowCode(): void {
    const source = this.pendingUi ?? this.overlay ?? this.trial ?? this.installed
    this.current.ui = (source?.plan.components ?? this.cache.builtin).ui
    this.windows.active = source?.ui ?? null
  }

  get version(): string {
    return this.trial?.plan.version ?? this.installed?.plan.version ?? this.cache.version
  }

  get uiVersion(): string | undefined {
    return (this.pendingUi ?? this.overlay)?.plan.version
  }

  get shellVersion(): string {
    return this.cache.version
  }

  /** A replacement starts before the entire release has been confirmed. */
  launchVersion(kind: 'agent' | 'remote'): string {
    const next = this.prepared
    return next && !next.plan.uiOnly && this.switching && next[kind] === this[kind].active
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
    const pendingUi = this.pendingUi
    if (!page || (!trial && !this.windows.active && !this.uiVersion)) return
    const ui = this.current.ui.sha512
    void this.windows
      .watch(page)
      .then(async (ready) => {
        if (!ready) {
          if (window.isDestroyed()) return
          if (this.uiVersion) {
            this.refused.add(this.uiVersion)
            this.pendingUi = null
            if (!pendingUi) {
              this.overlay = null
              void this.cache.write('ui', null).catch((error: unknown) => log.warn(String(error)))
            }
            this.restoreWindowCode()
            this.onFallback?.()
            this.watchFirstWindow(window)
          } else {
            this.windows.active = this.failed('ui', ui)?.ui ?? null
          }
          reloadMainWindow(window)
          return
        }
        if (pendingUi && this.pendingUi === pendingUi) {
          await this.cache.write('ui', pendingUi.plan)
          this.overlay = pendingUi
          this.pendingUi = null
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
    const installing =
      this.offer?.changed.includes(kind) && this.offer.components[kind].sha512 === digest
        ? this.offer
        : null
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
      allowed &&
      !this.trial &&
      !this.pendingUi &&
      !this.refused.has(info.version) &&
      release?.version === info.version
        ? nextComponentPlan(this.current, this.version, channel, release)
        : null
    if (this.offer) {
      log.info(
        `Selected ${info.version} components: ${this.offer.changed.join(', ') || 'metadata'}`,
      )
    } else if (allowed && release && release.components.shell !== this.current.shell) {
      log.info(`Full update for ${info.version}: desktop shell changed`)
    }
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
    const plan = this.prepared?.plan
    if (plan) await this.cache.write(plan.uiOnly ? 'pending-ui' : 'pending', plan)
  }

  /** A UI-only step cannot activate either host. Remember each successful service switch
   * while another service waits for its work to finish. */
  async apply(plan: ComponentPlan, allowed: () => boolean, agentNow = false): Promise<boolean> {
    const next = this.prepared
    const services = this.services
    if (this.switching || !services || next?.plan !== plan) return false
    const valid = (): boolean => this.prepared === next && allowed()
    this.switching = true
    try {
      let waiting = false
      const order: UpdateComponent[] = agentNow
        ? ['agent', 'remote', 'ui']
        : ['ui', 'remote', 'agent']
      for (const kind of order) {
        if (!valid()) return false
        if (plan.uiOnly && kind !== 'ui') continue
        if (this.current[kind].sha512 === plan.components[kind].sha512) continue
        const applied =
          kind === 'ui'
            ? await this.windows.apply(next.ui, () => valid() && services.canRefresh())
            : kind === 'agent'
              ? await services.agent(next.agent, agentNow)
              : await services.remote(next.remote)
        if (!applied) waiting = true
        else this.current[kind] = plan.components[kind]
      }
      if (waiting || !valid()) return false
      if (plan.uiOnly) {
        await this.cache.write('ui', plan)
        if (!valid()) {
          await this.cache.write('ui', this.overlay?.plan ?? null)
          return false
        }
        this.overlay = next
        this.prepared = null
        this.offer = componentPlan(this.current, this.version, plan.channel, plan)
        return true
      }
      await this.cache.write('active', plan)
      if (!valid()) {
        await this.cache.write('active', this.installed?.plan ?? null)
        return false
      }
      this.installed = { ...next, ui: this.windows.active }
      this.overlay = null
      this.discard()
      void this.cache.write('ui', null).catch((error: unknown) => log.warn(String(error)))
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
