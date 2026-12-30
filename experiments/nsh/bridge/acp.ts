import { Readable, Writable } from 'node:stream'
import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type RequestPermissionResponse,
} from '@agentclientprotocol/sdk/unstable'
import { type Adapter, type Open, ask, emit, finish, launch, Fault } from './host'
import { completedTools } from './tools'

export async function connect(spec: Open): Promise<Adapter> {
  const agent = launch(spec, spec.args)
  let session = spec.session
  let active = false
  const record = completedTools(spec.cwd)
  let segment = 0
  // A tool update can supply a description, never a missing permission argument.
  const descriptions = new Map<string, { command: string; reason: string }>()
  const app = client({ name: 'Kettu NSH Lab' })
    .onNotification(methods.client.session.update, (ctx) => {
      // session/load may replay the entire conversation before replying.
      if (!active || ctx.params.sessionId !== session) return
      const u = ctx.params.update
      if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
        record(u)
        // ACP permits anonymous chunks. A completed tool separates two replies.
        if (u.status === 'completed' || u.status === 'failed') segment++
        const raw = u.rawInput as Record<string, unknown> | undefined
        if (
          u.sessionUpdate === 'tool_call' ||
          raw != null ||
          u.status === 'completed' ||
          u.status === 'failed'
        )
          descriptions.delete(u.toolCallId)
        if (
          u.kind === 'execute' &&
          typeof raw?.command === 'string' &&
          typeof raw.description === 'string' &&
          raw.command.length <= 6000 &&
          raw.description.length <= 6000 &&
          descriptions.size < 32
        ) {
          descriptions.set(u.toolCallId, { command: raw.command, reason: raw.description })
        }
      }
      if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text') {
        const part = u.messageId ? 'id:' + u.messageId : 'reply:' + segment
        emit({ type: 'delta', part, text: u.content.text })
      }
    })
    .onRequest(
      methods.client.session.requestPermission,
      async (ctx): Promise<RequestPermissionResponse> => {
        const { toolCall, options, sessionId } = ctx.params
        const deny = options.find((o) => o.kind === 'reject_once')
        const grant = options.find((o) => o.kind === 'allow_once')
        if (!active || sessionId !== session || ctx.signal.aborted)
          return { outcome: { outcome: 'cancelled' } }
        const raw = toolCall.rawInput as Record<string, unknown> | undefined
        const cmd = typeof raw?.command === 'string' ? raw.command : ''
        const unique = new Set(options.map((o) => o.optionId)).size === options.length
        const canGrant = Boolean(
          unique &&
          grant &&
          cmd.trim() &&
          toolCall.kind === 'execute' &&
          Object.keys(raw ?? {}).every((k) => k === 'command'),
        )
        const detail = descriptions.get(toolCall.toolCallId)
        const description = detail && cmd && detail.command === cmd ? detail.reason : ''
        const title =
          toolCall.title === cmd || toolCall.title === 'Run ' + cmd ? '' : toolCall.title
        const reason = [title, description].filter(Boolean).join('\n')
        const allowed = await ask(cmd, reason, canGrant, ctx.signal)
        const result = allowed ? grant : deny
        if (!unique || !result || ctx.signal.aborted) return { outcome: { outcome: 'cancelled' } }
        return { outcome: { outcome: 'selected', optionId: result.optionId } }
      },
    )
  const connection = app.connect(
    ndJsonStream(
      Writable.toWeb(agent.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(agent.stdout) as ReadableStream<Uint8Array>,
    ),
  )
  void connection.closed.then(() => finish('failure', 'lost'))
  const peer = connection.agent
  const init = await peer.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    clientInfo: { name: 'kettu-nsh-lab', version: '0.1.0' },
    clientCapabilities: {},
  })
  if (init.protocolVersion !== 1) throw new Fault('incompatible')
  const resume = init.agentCapabilities?.sessionCapabilities?.resume != null
  const load = init.agentCapabilities?.loadSession === true
  const base = { cwd: spec.cwd, mcpServers: [] }
  let mode = 'new'
  if (!session) {
    const result = await peer.request(methods.agent.session.new, base)
    if (
      !result ||
      typeof result !== 'object' ||
      !('sessionId' in result) ||
      typeof result.sessionId !== 'string'
    )
      throw new Fault('incompatible')
    session = result.sessionId
  } else {
    try {
      if (resume) {
        await peer.request(methods.agent.session.resume, { ...base, sessionId: session })
        mode = 'resume'
      } else if (load) {
        await peer.request(methods.agent.session.load, { ...base, sessionId: session })
        mode = 'load'
      } else throw new Fault('unsupported')
    } catch (error) {
      throw error instanceof Fault ? error : new Fault('resume')
    }
  }
  emit({ type: 'bound', session, mode, resumable: load || resume })
  return {
    async prompt(text) {
      active = true
      try {
        const r = await peer.request(methods.agent.session.prompt, {
          sessionId: session,
          prompt: [{ type: 'text', text }],
        })
        return r.stopReason === 'cancelled'
          ? 'cancelled'
          : r.stopReason === 'end_turn'
            ? 'ok'
            : 'agent'
      } finally {
        active = false
      }
    },
    async stop() {
      active = false
      await peer.notify(methods.agent.session.cancel, { sessionId: session })
    },
  }
}
