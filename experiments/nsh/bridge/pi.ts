import { join } from 'node:path'
import { readdir } from 'node:fs/promises'
import { PiRpc } from '../../../src/agent-host/pi/rpc'
import type { PiState } from '../../../src/agent-host/pi/protocol'
import { type Adapter, type Open, emit, finish, launch, Fault } from './host'

export async function connect(spec: Open): Promise<Adapter> {
  const args = [
    '--mode',
    'rpc',
    '--offline',
    '--no-extensions',
    '--no-mcp',
    '--no-tools',
    '--no-context-files',
    '--no-skills',
    '--no-prompt-templates',
    '--no-themes',
    '--no-approve',
    '--session-dir',
    spec.dir,
  ]
  if (spec.session) {
    if (!/^[a-f0-9-]{36}$/i.test(spec.session)) throw new Fault('resume')
    const files = (await readdir(spec.dir, { withFileTypes: true })).filter(
      (f) => f.isFile() && f.name.endsWith(spec.session + '.jsonl'),
    )
    if (files.length !== 1) throw new Fault('resume')
    args.push('--session', join(spec.dir, files[0]!.name))
  }
  const child = launch(spec, args)
  let active = false
  let index = 0
  let failed = false
  let stopped = false
  let finishTurn: (outcome: 'ok' | 'agent' | 'cancelled') => void = () => {}
  const end = new Promise<'ok' | 'agent' | 'cancelled'>((resolve) => {
    finishTurn = resolve
  })
  const rpc = new PiRpc(child.stdin, child.stdout, {
    traffic() {},
    garbage() {},
    event(e) {
      if (e.type === 'extension_ui_request' && e.id) rpc.answer(e.id, { cancelled: true })
      if (!active) return
      if (e.type === 'message_update' && e.assistantMessageEvent.type === 'text_delta') {
        emit({ type: 'delta', part: String(index), text: e.assistantMessageEvent.delta || '' })
      }
      if (e.type === 'message_end' && e.message.role === 'assistant') {
        const m = e.message
        const text =
          typeof m.content === 'string'
            ? m.content
            : (m.content ?? []).map((p) => (p.type === 'text' ? p.text : '')).join('')
        if (text) emit({ type: 'replace', part: String(index), text })
        index++
        if (m.stopReason === 'aborted') stopped = true
        failed = m.stopReason === 'error'
      }
      // A single prompt can span several runs after compaction or retry.
      if (e.type === 'agent_settled') {
        active = false
        finishTurn(stopped || e.aborted ? 'cancelled' : failed ? 'agent' : 'ok')
      }
    },
  })
  void rpc.closed.then(() => finish('failure', 'lost'))
  const state = await rpc.request<PiState>({ type: 'get_state' }, 15000)
  if (!state.sessionId || state.isStreaming || (spec.session && spec.session !== state.sessionId)) {
    throw new Fault('resume')
  }
  emit({
    type: 'bound',
    mode: spec.session ? 'resume' : 'new',
    session: state.sessionId,
    resumable: true,
  })
  return {
    async prompt(text) {
      active = true
      const answer = await rpc.request<{ disposition?: string } | undefined>(
        { type: 'prompt', message: text },
        30000,
      )
      if (answer?.disposition === 'handled') {
        active = false
        return 'ok'
      }
      if (!answer?.disposition) throw new Fault('incompatible')
      return end
    },
    async stop() {
      stopped = true
      await rpc.request({ type: 'abort' }, 1200)
    },
  }
}
