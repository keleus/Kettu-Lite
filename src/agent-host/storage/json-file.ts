// Shared by the agent and remote hosts. Keep record validators in the host that owns them.
import { copyFile, link, open, readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { inWriteTurn, replaceFile, writeTemporary } from '../../main/atomic-write'
import type { StorageWriteOutcome } from '../disk-full'
import type { UnreadableEntries, UnreadableEntry } from '../unreadable'

export type LogFn = (level: 'info' | 'warn' | 'error', message: string) => void

/** Upgrades data of version `n` to version `n + 1`. Pure, so it can be unit-tested. */
export type Migration = (data: Record<string, unknown>) => Record<string, unknown>

export type MigrationResult =
  | { kind: 'ok'; data: Record<string, unknown>; from: number }
  | { kind: 'newer'; version: number }
  | { kind: 'invalid'; reason: string }

/** Runs the migrations from the file's version up to `current`. */
export function migrate(
  raw: unknown,
  current: number,
  migrations: Readonly<Record<number, Migration>>,
): MigrationResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { kind: 'invalid', reason: 'not a JSON object' }
  }
  const version = (raw as { version?: unknown }).version
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return { kind: 'invalid', reason: 'missing or invalid version' }
  }
  if (version > current) return { kind: 'newer', version }
  let data = raw as Record<string, unknown>
  for (let v = version; v < current; v++) {
    const step = migrations[v]
    if (!step) return { kind: 'invalid', reason: `no migration from version ${v}` }
    data = { ...step(data), version: v + 1 }
  }
  return { kind: 'ok', data, from: version }
}

const RETRYABLE = new Set(['EPERM', 'EACCES', 'EBUSY'])
const HARDLINK_UNSUPPORTED = new Set([
  'EPERM',
  'EOPNOTSUPP',
  'ENOTSUP',
  'ENOSYS',
  'EXDEV',
  'EINVAL',
])

interface StorageWriteObserver {
  root: string
  listener: (outcome: StorageWriteOutcome) => void
}

const storageWriteObservers = new Set<StorageWriteObserver>()

function isWithinRoot(file: string, root: string): boolean {
  const resolved = path.resolve(file)
  const rel = path.relative(root, resolved)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/**
 * Observes atomic and state-file writes under `rootDir` (typically a host's `userDataPath`),
 * returning an unsubscribe callback. Scoped by root so concurrent test hosts never cross-talk.
 */
export function observeStorageWrites(
  rootDir: string,
  listener: (outcome: StorageWriteOutcome) => void,
): () => void {
  const observer: StorageWriteObserver = { root: path.resolve(rootDir), listener }
  storageWriteObservers.add(observer)
  return () => {
    storageWriteObservers.delete(observer)
  }
}

/** Reports a state-file write outcome to observers registered for its root folder. */
export function notifyStorageWrite(file: string, ok: boolean, error?: unknown): void {
  if (storageWriteObservers.size === 0) return
  const outcome: StorageWriteOutcome = ok ? { file, ok: true } : { file, ok: false, error }
  for (const observer of [...storageWriteObservers]) {
    if (isWithinRoot(file, observer.root)) observer.listener(outcome)
  }
}

/** Renames `from` to `to`, retrying briefly when Windows scanners or indexers hold a handle. */
export async function renameWithRetry(from: string, to: string): Promise<void> {
  // On Windows a scanner or indexer can hold the target open for a moment.
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? ''
      if (attempt >= 4 || !RETRYABLE.has(code)) throw error
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)))
    }
  }
}

/** Replaces `file` through a temporary file of its own, after the writes of it asked for before. */
export async function writeFileAtomic(file: string, contents: string): Promise<void> {
  try {
    await replaceFile(file, contents, renameWithRetry)
    notifyStorageWrite(file, true)
  } catch (error) {
    notifyStorageWrite(file, false, error)
    throw error
  }
}

/**
 * Atomically creates `file` with `contents`, refusing to overwrite any existing target (throwing
 * `EEXIST` when `file` already exists as a file, symlink, or directory).
 *
 * Writes and syncs a unique sibling temp file first, then publishes it with `link(tmp, file)` so
 * the target appears complete without replacing an existing entry. On filesystems that disallow
 * hard links, falls back to `open(file, 'wx')` (`O_CREAT | O_EXCL`), which still prevents
 * replacing an existing target at the kernel level.
 */
export async function writeFileAtomicExclusive(file: string, contents: string): Promise<void> {
  try {
    await inWriteTurn(file, () => createFile(file, contents))
    notifyStorageWrite(file, true)
  } catch (error) {
    notifyStorageWrite(file, false, error)
    throw error
  }
}

async function createFile(file: string, contents: string): Promise<void> {
  const tmp = await writeTemporary(file, contents)
  try {
    await link(tmp, file)
    return
  } catch (linkError) {
    const code = (linkError as NodeJS.ErrnoException).code ?? ''
    if (!HARDLINK_UNSUPPORTED.has(code)) throw linkError
  } finally {
    await rm(tmp, { force: true }).catch(() => {})
  }

  // Fallback for filesystems without hard-link support: O_CREAT | O_EXCL never overwrites.
  const handle = await open(file, 'wx')
  try {
    try {
      await handle.writeFile(contents, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch (error) {
    await rm(file, { force: true }).catch(() => {})
    throw error
  }
}

export type LoadStatus = 'missing' | 'ok' | 'migrated' | 'corrupt' | 'newer'

export interface JsonFileOptions<T> {
  file: string
  version: number
  migrations: Readonly<Record<number, Migration>>
  /**
   * Returns the parsed data, or an error message when the data is not valid. Entries it leaves out
   * go into `left`, for a file with `unreadable`.
   */
  parse(data: Record<string, unknown>, left: UnreadableEntry[]): T | string
  /** Keeps the original and what did not read of it before the file is written again. */
  unreadable?: UnreadableEntries
  empty(): T
  log: LogFn
  debounceMs?: number
  /** Written without indentation, for a large file that is rewritten often. */
  compact?: boolean
  /** What is written for the data, when the file keeps it in another shape than `parse` gives. */
  serialize?(data: T): unknown
  /** Serialize incrementally, skipping JSON.stringify. The writer still appends a newline. */
  serializeRaw?(data: T): string
  /** The first wait before a failed write is tried again; each failure after it doubles it. */
  retryMs?: number
  now?: () => number
  /** Overrides `writeFileAtomic` for tests that inject filesystem failures such as ENOSPC. */
  writeFile?: (file: string, contents: string) => Promise<void>
  /** Called after every write attempt with whether it reached disk or failed. */
  onWrite?: (outcome: StorageWriteOutcome) => void
}

/** The longest a failed write waits before it is tried again. */
const MAX_RETRY_MS = 60_000

/** The file name a corrupt file is moved to, safe on every platform. */
export function corruptName(file: string, at: number): string {
  const stamp = new Date(at).toISOString().replace(/[:.]/g, '-')
  return `${file}.corrupt-${stamp}.json`
}

export interface JsonFileSaveOptions {
  /** Override debounceMs for this save. */
  delayMs?: number
}

export class JsonFile<T> {
  private pending: T | null = null
  /** Monotonic generation incremented on every `save()` call to reject stale retries. */
  private generation = 0
  /** Generation of the snapshot currently waiting in `pending`. */
  private pendingGeneration = 0
  /** Highest generation confirmed written to disk. */
  private persistedGeneration = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  /** A later save may bring this deadline forward. */
  private timerDueAt = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  /** Writes that failed in a row. */
  private failures = 0
  /** The writes in turn; each settles to whether it reached the disk. */
  private writing: Promise<boolean> = Promise.resolve(true)
  private readonly writeListeners = new Set<(outcome: StorageWriteOutcome) => void>()
  /** Takes precedence over options.serializeRaw. */
  private serializeRawFn?: (data: T) => string
  /** A file from a newer version of the app is never overwritten. */
  readOnly = false
  status: LoadStatus = 'missing'
  backupPath: string | null = null

  constructor(private readonly options: JsonFileOptions<T>) {
    if (options.onWrite) this.writeListeners.add(options.onWrite)
  }

  get file(): string {
    return this.options.file
  }

  get unreadable(): UnreadableEntries | undefined {
    return this.options.unreadable
  }

  /** Set or clear the incremental serializer. */
  setSerializeRaw(fn: ((data: T) => string) | undefined): void {
    this.serializeRawFn = fn
  }

  /** Subscribes to write completions and failures for this file. */
  onWrite(listener: (outcome: StorageWriteOutcome) => void): () => void {
    this.writeListeners.add(listener)
    return () => {
      this.writeListeners.delete(listener)
    }
  }

  private emitWrite(outcome: StorageWriteOutcome): void {
    for (const listener of [...this.writeListeners]) listener(outcome)
  }

  async load(): Promise<T> {
    const { file, log, unreadable } = this.options
    await unreadable?.load()
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.status = 'missing'
        return this.options.empty()
      }
      throw error
    }
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      return this.recover('it is not valid JSON')
    }
    const migrated = migrate(raw, this.options.version, this.options.migrations)
    if (migrated.kind === 'newer') {
      this.readOnly = true
      this.status = 'newer'
      log(
        'warn',
        `${path.basename(file)} has version ${migrated.version}, newer than this app understands (${this.options.version}); it is left untouched and changes are not saved this run`,
      )
      return this.options.empty()
    }
    if (migrated.kind === 'invalid') return this.recover(migrated.reason)
    const left: UnreadableEntry[] = []
    const parsed = this.options.parse(unreadable?.join(migrated.data) ?? migrated.data, left)
    if (typeof parsed === 'string') return this.recover(parsed)
    this.status = migrated.from === this.options.version ? 'ok' : 'migrated'
    if (this.status === 'migrated') {
      log('info', `Migrated ${path.basename(file)} from version ${migrated.from}`)
      this.save(parsed)
    }
    const write = (): Promise<boolean> => {
      this.save(parsed)
      return this.flushWritten()
    }
    if (unreadable && !(await unreadable.settleWith(left, write))) this.readOnly = true
    return parsed
  }

  /** Keeps the file as it is on disk beside it, before `what` changes it; whether it could. */
  async keepCopy(what: string): Promise<boolean> {
    const { file, log } = this.options
    const stamp = new Date((this.options.now ?? Date.now)()).toISOString().replace(/[:.]/g, '-')
    // Not named as a JSON file, so nothing that goes over those changes the copy.
    const copy = `${file}.before-${what}-${stamp}`
    try {
      await copyFile(file, copy)
    } catch (error) {
      log('warn', `Could not keep a copy of ${path.basename(file)}: ${(error as Error).message}`)
      return false
    }
    log('info', `Kept ${path.basename(file)} as ${path.basename(copy)}`)
    return true
  }

  private async recover(reason: string): Promise<T> {
    const { file, log, unreadable } = this.options
    const backup = (await unreadable?.lose()) ?? corruptName(file, (this.options.now ?? Date.now)())
    if (!unreadable) await rename(file, backup)
    this.status = 'corrupt'
    this.backupPath = backup
    log(
      'error',
      `${path.basename(file)} could not be read (${reason}); it is kept as ${path.basename(backup)} and Kettu started from an empty state`,
    )
    return this.options.empty()
  }

  /**
   * Coalesce pending changes into one write.
   * A shorter delay moves a scheduled write earlier without ever postponing it.
   */
  save(data: T, options?: JsonFileSaveOptions): void {
    if (this.readOnly) return
    this.generation += 1
    this.pending = data
    this.pendingGeneration = this.generation
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    const delay = Math.max(0, options?.delayMs ?? this.options.debounceMs ?? 500)
    const dueAt = Date.now() + delay
    if (this.timer !== null) {
      if (dueAt >= this.timerDueAt) return
      clearTimeout(this.timer)
      this.timer = null
    }
    this.timerDueAt = dueAt
    this.timer = setTimeout(() => {
      this.timer = null
      this.timerDueAt = 0
      void this.writePending()
    }, delay)
  }

  private writePending(): Promise<boolean> {
    const data = this.pending
    if (data === null) return this.writing
    const writeGen = this.pendingGeneration
    this.pending = null
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    const { serialize, compact } = this.options
    const serializeRaw = this.serializeRawFn ?? this.options.serializeRaw
    const json = serializeRaw
      ? serializeRaw(data)
      : JSON.stringify(serialize ? serialize(data) : data, null, compact ? undefined : 2)
    const contents = `${json}\n`
    const writer = this.options.writeFile ?? writeFileAtomic
    const customWriter = this.options.writeFile !== undefined
    this.writing = this.writing
      .then(() => writer(this.options.file, contents))
      .then(
        () => {
          if (writeGen > this.persistedGeneration) {
            this.persistedGeneration = writeGen
          }
          this.failures = 0
          if (this.pending !== null && this.pendingGeneration <= this.persistedGeneration) {
            this.pending = null
          }
          if (this.retryTimer && this.pending === null) {
            clearTimeout(this.retryTimer)
            this.retryTimer = null
          }
          if (customWriter) notifyStorageWrite(this.options.file, true)
          this.emitWrite({ file: this.options.file, ok: true })
          return true
        },
        (error: unknown) => {
          this.options.log(
            'error',
            `Could not write ${this.options.file}: ${(error as Error).message}`,
          )
          if (customWriter) notifyStorageWrite(this.options.file, false, error)
          this.emitWrite({ file: this.options.file, ok: false, error })
          // Only retry if this failed write is still the latest snapshot and has not been
          // superseded by a newer queued or persisted save.
          if (writeGen === this.generation && writeGen > this.persistedGeneration) {
            this.pending = data
            this.pendingGeneration = writeGen
            this.retryLater()
          }
          return false
        },
      )
    return this.writing
  }

  private retryLater(): void {
    if (this.timer || this.retryTimer) return
    const delay = Math.min((this.options.retryMs ?? 5_000) * 2 ** this.failures, MAX_RETRY_MS)
    this.failures++
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.writePending()
    }, delay)
    this.retryTimer.unref?.()
  }

  /** Writes what is pending now, and waits for writes in flight. */
  async flush(): Promise<void> {
    await this.flushWritten()
  }

  /** `flush`, resolving to whether the last write reached the disk. */
  flushWritten(): Promise<boolean> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
      this.timerDueAt = 0
    }
    return this.writePending()
  }
}
