import { jsonLineReader } from '../../../src/agent-host/pi/jsonl'
import { type Open, type Adapter, choose, emit, finish, rejectAll, Fault } from './host'

let adapter: Adapter | undefined
let phase: 'start' | 'opening' | 'ready' | 'running' | 'stopping' = 'start'
async function handle(value: unknown) {
  const msg = value as Record<string, unknown>
  if (msg?.type === 'open' && phase === 'start') {
    phase = 'opening'
    const spec = value as Open
    if (spec.kind === 'acp') adapter = await (await import('./acp')).connect(spec)
    else if (spec.kind === 'pi') adapter = await (await import('./pi')).connect(spec)
    else throw new Fault('unsupported')
    phase = 'ready'
    return
  }
  if (msg?.type === 'prompt' && phase === 'ready' && adapter && typeof msg.text === 'string') {
    phase = 'running'
    const prompt = adapter.prompt(msg.text)
    emit({ type: 'accepted' })
    finish('end', await prompt)
    return
  }
  if (msg?.type === 'choose' && phase === 'running' && typeof msg.id === 'number') {
    choose(msg.id, msg.allow === true)
    return
  }
  if (msg?.type === 'stop') {
    phase = 'stopping'
    rejectAll()
    if (adapter) await adapter.stop()
    else finish('failure', 'cancelled')
    return
  }
  if (phase !== 'stopping') throw new Fault('unsupported')
}
function failed(e: unknown) {
  finish('failure', phase === 'stopping' ? 'cancelled' : e instanceof Fault ? e.message : 'lost')
}
const read = jsonLineReader(
  {
    record(v) {
      void handle(v).catch(failed)
    },
    garbage() {
      finish('failure', 'incompatible')
    },
  },
  1024 * 1024,
)
process.stdin.on('data', (chunk: Buffer) => read(chunk))
process.stdin.on('end', () => finish('failure', 'cancelled'))
process.on('SIGTERM', () => finish('failure', 'cancelled'))
process.on('unhandledRejection', failed)
process.on('uncaughtException', failed)
process.stdout.on('error', () => process.exit(1))
