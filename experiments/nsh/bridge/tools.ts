import { Buffer } from 'node:buffer'
import { isAbsolute, relative, resolve } from 'node:path'
import { diffLinesMyers } from '@shared/diff-hunks'
import { emit } from './host'

type Update = {
  toolCallId: string
  kind?: string | null
  status?: string | null
  locations?: ReadonlyArray<{ path: string }> | null
  rawInput?: unknown
  content?: ReadonlyArray<{
    type: string
    path?: string
    oldText?: string | null
    newText?: string
  }> | null
}

function preview(before: string, after: string) {
  if (before.length + after.length > 65536) return
  const lines = (text: string) =>
    text ? text.replaceAll('\r\n', '\n').replace(/\n$/, '').split('\n') : []
  const old = lines(before)
  const next = lines(after)
  if (old.length + next.length > 4096) return
  const ops = diffLinesMyers(old, next, { maxD: 450, maxLines: 4096 })
  if (!ops) return
  const add = ops.filter((o) => o.type === 'insert').length
  const remove = ops.filter((o) => o.type === 'delete').length
  const patch =
    ops.length <= 120 && before.length + after.length < 8192
      ? ops
          .map((op) => (op.type === 'delete' ? '-' : op.type === 'insert' ? '+' : ' ') + op.line)
          .join('\n')
      : ''
  return { add, remove, patch }
}

// The timeline contains summaries of finished calls only. Raw inputs, tool
// output and unbounded diffs never cross the bridge as display metadata.
export function completedTools(cwd: string) {
  const open = new Map<string, { kind: string; path: string; label: string }>()
  const seen = new Set<string>()
  let budget = 128 * 1024
  function pathOf(raw?: string) {
    if (!raw || raw.length > 2048) return ''
    const path = relative(cwd, resolve(cwd, raw))
    return !path || path === '..' || path.startsWith('../') || isAbsolute(path) ? '' : path
  }
  return (u: Update) => {
    const id = u.toolCallId
    if (seen.has(id) || !id || id.length > 512 || seen.size >= 256 || budget <= 0) return
    const item = open.get(id) ?? { kind: 'other', path: '', label: '' }
    const input = u.rawInput as Record<string, unknown> | undefined
    if (u.kind) item.kind = ['read', 'edit', 'execute'].includes(u.kind) ? u.kind : 'other'
    if (u.locations?.length) item.path = pathOf(u.locations[0]?.path)
    if (
      item.kind === 'execute' &&
      typeof input?.description === 'string' &&
      input.description.length <= 160
    )
      item.label = input.description
    if (u.status !== 'completed' && u.status !== 'failed') {
      if (open.size < 128) open.set(id, item)
      return
    }
    open.delete(id)
    seen.add(id)
    const failed = u.status === 'failed'
    const report = (tool: object) => {
      budget -= Buffer.byteLength(JSON.stringify(tool))
      if (budget >= 0) emit({ type: 'tool', tool })
    }
    if (item.kind === 'edit' && !failed) {
      let count = 0
      for (const d of u.content ?? []) {
        if (d.type !== 'diff' || typeof d.newText !== 'string' || d.oldText === undefined) continue
        const path = pathOf(d.path)
        if (!path) continue
        report({
          ...item,
          path,
          failed,
          create: d.oldText === null,
          ...preview(d.oldText ?? '', d.newText),
        })
        if (++count === 16 || budget <= 0) break
      }
      if (count) return
    }
    report({ ...item, failed })
  }
}
