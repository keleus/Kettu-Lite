// Only authenticated release metadata chooses bytes to execute. The cache is disposable and
// contains compressed code and public signatures, never device identity or session state.
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { UpdateChannel, UpdateComponent } from '@shared/updates'
import { createLogger } from '../log'
import { downloadDiskImage, type DownloadFile } from '../update-dmg'
import type { SourceRun } from '../update-sources'
import { openArchive, readRegularFile, readVerified, type ComponentArchive } from './archive.mts'
import type { HostPackage } from './host-code'
import {
  COMPONENTS,
  componentPlan,
  readComponentRelease,
  uiPlan,
  validComponents,
  type ComponentPlan,
  type ComponentRelease,
  type ComponentSet,
} from './manifest'

const log = createLogger('component-cache')
const MAX_PROOF = 384 * 1024
type CacheEntry = 'active' | 'pending' | 'ui' | 'pending-ui'

export interface PreparedRelease {
  plan: ComponentPlan
  ui: ComponentArchive | null
  agent: HostPackage | null
  remote: HostPackage | null
}

export interface DownloadJob {
  run: SourceRun
  download: DownloadFile
  signal: AbortSignal
  progress(percent: number): void
}

export class ComponentCache {
  private constructor(
    readonly root: string,
    readonly builtin: ComponentSet,
    readonly version: string,
  ) {}

  static async open(
    main: string,
    profile: string,
    version: string,
  ): Promise<ComponentCache | null> {
    try {
      const builtin: unknown = JSON.parse(
        await readFile(join(main, 'lite-components.json'), 'utf8'),
      )
      if (!validComponents(builtin)) throw new Error('Invalid built-in component manifest')
      const root = join(profile, 'lite-components')
      await mkdir(root, { recursive: true, mode: 0o700 })
      if (!(await lstat(root)).isDirectory()) throw new Error('Invalid component cache')
      return new ComponentCache(root, builtin, version)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(String(error))
      return null
    }
  }

  private path(kind: UpdateComponent, set: ComponentSet): string {
    const digest = Buffer.from(set[kind].sha512, 'base64').toString('hex')
    return join(this.root, `${kind}-${digest}.pack`)
  }

  private embedded(kind: UpdateComponent, set: ComponentSet): boolean {
    return set[kind].sha512 === this.builtin[kind].sha512
  }

  async read(
    name: CacheEntry,
    channel?: UpdateChannel,
    current = this.builtin,
    version = this.version,
  ): Promise<PreparedRelease | null> {
    const path = join(this.root, name + '.json')
    try {
      const data = await readRegularFile(path, MAX_PROOF)
      // A quit-time candidate is tried once. A crash before confirmation leaves active intact.
      const pending = name === 'pending' || name === 'pending-ui'
      if (pending) await rm(path)
      const release = readComponentRelease(JSON.parse(data.toString('utf8')))
      if (!release) throw new Error('Invalid signed component metadata')
      const plan =
        name === 'ui' || name === 'pending-ui'
          ? uiPlan(current, version, channel ?? release.channel, release)
          : componentPlan(this.builtin, this.version, channel ?? release.channel, release)
      if (!plan) {
        if (!pending) await rm(path, { force: true })
        return null
      }
      return await this.prepare(plan)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        log.warn(`Ignoring ${name} components: ${String(error)}`)
      await rm(path, { force: true }).catch((error: unknown) => log.warn(String(error)))
      return null
    }
  }

  async write(name: CacheEntry, release: ComponentRelease | null): Promise<void> {
    const path = join(this.root, name + '.json')
    if (!release) return rm(path, { force: true })
    const temp = join(this.root, randomUUID() + '.tmp')
    try {
      await writeFile(temp, JSON.stringify(release.proof), { flag: 'wx', mode: 0o600, flush: true })
      await rename(temp, path)
    } finally {
      await rm(temp, { force: true })
    }
  }

  async prune(keep: ComponentSet[]): Promise<void> {
    const retained = new Set(keep.flatMap((set) => COMPONENTS.map((kind) => this.path(kind, set))))
    for (const entry of await readdir(this.root, { withFileTypes: true })) {
      if (!entry.isFile() || !/^(ui|agent|remote)-[a-f0-9]{128}\.pack$/.test(entry.name)) continue
      const path = join(this.root, entry.name)
      if (!retained.has(path)) await rm(path, { force: true })
    }
  }

  private async fetch(
    plan: ComponentPlan,
    kind: UpdateComponent,
    job: DownloadJob,
  ): Promise<ComponentArchive> {
    const { components, version } = plan
    const asset = components[kind]
    // Give the downloader a fresh directory so a pre-existing .part cannot be a symlink.
    const folder = await mkdtemp(join(this.root, 'getting-'))
    try {
      const file = await downloadDiskImage({
        run: job.run.again(),
        version,
        image: { name: `Kettu-Lite-${version}-arm64-${kind}.pack`, sha512: asset.sha512 },
        folder,
        download: job.download,
        signal: job.signal,
        githubOnly: () => true,
        setLeave: () => {},
        progress: job.progress,
        log,
      })
      job.signal.throwIfAborted()
      const archive = openArchive(kind, await readVerified(file, asset))
      await rename(file, this.path(kind, components))
      return archive
    } finally {
      await rm(folder, { force: true, recursive: true })
    }
  }

  /** Startup only reads the cache. A download can also repair a missing or corrupted file. */
  async prepare(plan: ComponentPlan, job?: DownloadJob): Promise<PreparedRelease> {
    const result: PreparedRelease = { plan, ui: null, agent: null, remote: null }
    const needed = COMPONENTS.filter(
      (kind) => (!plan.uiOnly || kind === 'ui') && !this.embedded(kind, plan.components),
    )
    const total = needed.reduce((sum, kind) => sum + plan.components[kind].size, 0)
    let done = 0
    for (const kind of needed) {
      job?.signal.throwIfAborted()
      const file = this.path(kind, plan.components)
      const { sha512, size } = plan.components[kind]
      let archive: ComponentArchive
      try {
        archive = openArchive(kind, await readVerified(file, { size, sha512 }))
      } catch (error) {
        if (!job) throw error
        job.signal.throwIfAborted()
        archive = await this.fetch(plan, kind, {
          ...job,
          progress: (percent) => job.progress((done * 100 + percent * size) / total),
        })
      }
      if (kind === 'ui') {
        await archive.read('index.html')
        result.ui = archive
      } else {
        result[kind] = { kind, file, sha512, size }
      }
      done += size
      job?.progress((100 * done) / total)
    }
    return result
  }
}
