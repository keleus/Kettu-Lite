import process from 'node:process'
// Minimal protocol peers for cases that a real CLI cannot be forced to emit.
import { createInterface } from 'node:readline'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const pi = process.argv.includes('--mode')
const kind = () => readFileSync('scenario', 'utf8')
const sessionId = 'f52c2f7c-8ccd-45bb-a80a-94ca0587fbbb'
const output = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
let permission
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const m = JSON.parse(line)
  const { id, method } = m
  const result = (data) => output({ id, jsonrpc: '2.0', result: data })
  const notify = (text, session = sessionId) =>
    output({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: session,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
      },
    })
  if (pi) {
    const respond = (data) => output({ type: 'response', id, command: m.type, success: true, data })
    if (m.type === 'get_state') respond({ sessionId, isStreaming: false })
    if (m.type === 'prompt') {
      const handled = m.message === 'handled'
      respond({ disposition: handled ? 'handled' : 'started' })
      if (handled) continue
      output({ type: 'agent_end', willRetry: false })
      await sleep(100)
      output({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'after compaction' }],
          stopReason: 'stop',
        },
      })
      output({ type: 'agent_settled' })
    }
    continue
  }
  if (!existsSync('scenario')) process.exit(42)
  appendFileSync('trace', String(method || 'answer') + '\n')
  if (method === 'initialize') {
    const cap =
      kind() === 'once'
        ? {}
        : kind() === 'resume'
          ? { sessionCapabilities: { resume: {} } }
          : { loadSession: true }
    result({ protocolVersion: 1, agentCapabilities: cap })
  } else if (method === 'session/new') result({ sessionId })
  else if (method === 'session/load' || method === 'session/resume') {
    if (m.params.sessionId !== sessionId || kind() === 'lost') {
      output({ id, jsonrpc: '2.0', error: { code: -32602, message: 'gone' } })
      continue
    }
    if (method === 'session/load') notify('history must not echo')
    result({})
  } else if (method === 'session/prompt') {
    const text = m.params.prompt[0].text
    if (text === 'drop') process.exit(42)
    if (text === 'hang') continue
    if (text === 'unsafe') {
      permission = id
      output({
        id: 'access',
        jsonrpc: '2.0',
        method: 'session/request_permission',
        params: {
          sessionId,
          options: [
            { optionId: 'yes', name: 'Yes', kind: 'allow_once' },
            { optionId: 'no', name: 'No', kind: 'reject_once' },
          ],
          toolCall: {
            toolCallId: 'cmd',
            title: 'Check',
            kind: 'execute',
            rawInput: { command: 'ls', extra: true },
          },
        },
      })
      continue
    }
    notify('wrong session', 'other')
    notify('new:' + text)
    result({ stopReason: 'end_turn' })
  } else if (id === 'access') {
    notify('decision:' + m.result.outcome.optionId)
    output({ id: permission, jsonrpc: '2.0', result: { stopReason: 'end_turn' } })
  }
}
