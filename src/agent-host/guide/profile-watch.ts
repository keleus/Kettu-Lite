// Watch only the trusted host profile. Editors can replace a directory, a file or a symlink.
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { BUILTIN_SKILL_GROUP } from '@shared/kettu-builtin'
import { mapLimit } from '../map-limit'
import type { BuiltinProfile } from './profile'

const POLL_MS = 1200
const SETTLE_MS = 180

async function stamp(profile: BuiltinProfile): Promise<string> {
  const { directory, invalidFile } = profile.status()
  if (!path.isAbsolute(directory)) return ''
  const names = [
    'builtins.json',
    'mcp.json',
    'instructions.md',
    ...[...Object.keys(BUILTIN_SKILL_GROUP), ...profile.extraSkills].map(
      (name) => 'skills/' + name + '/SKILL.md',
    ),
    ...(invalidFile?.startsWith('skills/') ? [invalidFile] : []),
  ]
  async function metadata(file: string): Promise<string> {
    try {
      const { ino, ctimeMs, mtimeMs, size } = await stat(file)
      return [ino, ctimeMs, mtimeMs, size].join('/')
    } catch (error) {
      return (error as NodeJS.ErrnoException).code ?? 'error'
    }
  }
  const root = await metadata(directory)
  if (root === 'ENOENT') return root
  return [root, ...(await mapLimit(names, 6, (name) => metadata(path.join(directory, name))))].join(
    '|',
  )
}

/** Serialize automatic and manual reads. A save during a read is noticed on the next poll. */
export class ProfileWatch {
  private last?: string
  private timer?: NodeJS.Timeout
  private closed = false
  private tail = Promise.resolve()

  constructor(
    private current: BuiltinProfile,
    private readonly read: () => Promise<BuiltinProfile>,
    private readonly apply: (next: BuiltinProfile) => Promise<void>,
    private readonly warn: () => void,
  ) {}

  start(): void {
    this.schedule(POLL_MS)
  }

  private schedule(ms: number): void {
    if (this.closed) return
    this.timer = setTimeout(() => {
      void this.enqueue(false)
        .catch(this.warn)
        .finally(() => this.schedule(POLL_MS))
    }, ms)
    this.timer.unref()
  }

  reload(): Promise<void> {
    return this.enqueue(true)
  }

  private enqueue(force: boolean): Promise<void> {
    const run = this.tail.then(async () => {
      if (this.closed) return
      const before = await stamp(this.current)
      if (!force && before === this.last) return
      if (!force && this.last !== undefined)
        await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
      if (this.closed) return
      const next = await this.read()
      if (this.closed) return
      if (!isDeepStrictEqual(next, this.current)) {
        await this.apply(next)
        this.current = next
      }
      this.last = before
    })
    this.tail = run.catch(() => {})
    return run
  }

  dispose(): void {
    this.closed = true
    clearTimeout(this.timer)
  }
}
