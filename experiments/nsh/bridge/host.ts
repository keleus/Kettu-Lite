import { spawn, type ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { isAbsolute } from 'node:path'

export interface Open {
  type: 'open'
  kind: 'acp' | 'pi'
  executable: string
  cwd: string
  args: string[]
  session: string
  dir: string
}

export interface Adapter {
  prompt(text: string): Promise<'ok' | 'agent' | 'cancelled'>
  stop(): Promise<void>
}

export type Agent = ChildProcessByStdio<Writable, Readable, null>
export class Fault extends Error {}
let agent: Agent | undefined
let ended = false
let seq = 0
const pending = new Map<number, (allow: boolean) => void>()

export function emit(msg: object): void {
  if (ended) return
  if (process.stdout.writableLength > 4 * 1024 * 1024) return finish('failure', 'lost')
  process.stdout.write(JSON.stringify(msg) + '\n')
}

export function ask(
  command: string,
  reason: string,
  allow: boolean,
  signal: AbortSignal,
): Promise<boolean> {
  if (ended || signal.aborted || pending.size >= 16) return Promise.resolve(false)
  const id = ++seq
  return new Promise((resolve) => {
    const cancelled = () => {
      emit({ type: 'withdraw', id })
      settle(false)
    }
    function settle(choice: boolean) {
      pending.delete(id)
      signal.removeEventListener('abort', cancelled)
      resolve(choice && allow && !signal.aborted)
    }
    pending.set(id, settle)
    signal.addEventListener('abort', cancelled, { once: true })
    emit({ type: 'approval', id, command, reason, allow })
  })
}
export function choose(id: number, allow: boolean): void {
  pending.get(id)?.(allow)
}
export function rejectAll(): void {
  for (const settle of pending.values()) settle(false)
}

function shutdown() {
  rejectAll()
  if (!agent || agent.exitCode !== null || agent.signalCode !== null) return
  agent.stdin.end()
  setTimeout(() => agent?.kill('SIGTERM'), 100).unref()
  setTimeout(() => agent?.kill('SIGKILL'), 300).unref()
}
export function finish(type: 'failure' | 'end', code: string): void {
  if (ended) return
  ended = true
  const msg = type === 'end' ? { type, reason: code } : { type, code }
  process.stdout.write(JSON.stringify(msg) + '\n')
  process.stdin.pause()
  process.stdin.unref()
  shutdown()
  setTimeout(() => process.exit(0), 400).unref()
}
export function launch(spec: Open, args: string[]): Agent {
  if (agent || !isAbsolute(spec.executable) || !isAbsolute(spec.cwd)) throw new Fault('unavailable')
  agent = spawn(spec.executable, args, {
    cwd: spec.cwd,
    stdio: ['pipe', 'pipe', 'ignore'],
    shell: false,
    windowsHide: true,
  })
  agent.once('error', () => finish('failure', 'unavailable'))
  agent.stdin.on('error', () => {
    if (!ended) finish('failure', 'lost')
  })
  return agent
}
