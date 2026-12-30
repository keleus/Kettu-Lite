import { signal, type Signal } from 'nsh'
import { splitIntoChunks, type Chunks } from './generated/chunks'
import { splitUserMessageSegments } from './generated/sent-text-segments'
import { lastSent } from './generated/thread-items'

export interface RecordedTool {
  kind: 'read' | 'edit' | 'execute' | 'other'
  path: string
  label: string
  failed: boolean
  create: boolean
  add: number | null
  remove: number | null
  patch: string
}
export type Entry = {
  role: 'user' | 'agent' | 'status' | 'note' | 'tool'
  text: string
  tool?: RecordedTool
}
export type Block = {
  id: string
  role: Entry['role'] | 'quote' | 'code' | 'author' | 'changes'
  text: Signal<string>
  expanded?: Signal<boolean>
  file?: Signal<string>
  work?: Signal<RecordedTool[]>
}
export const names = { codex: 'Codex', pi: 'Pi', acp: 'ACP', demo: 'ACP Demo' }
export type Provider = keyof typeof names
export function providerFor(name: string): Provider | undefined {
  return (Object.keys(names) as Provider[]).find(
    (p) => p === name.toLowerCase() || names[p].toLowerCase() === name.toLowerCase(),
  )
}

export function describe(key: string) {
  const reasons: Record<string, string> = {
    agent: '代理没有正常完成。',
    cancelled: '本轮已停止。',
    busyProfile: '另一个窗口正在使用实验数据，请先退出它。',
    unsupported: '当前代理不支持恢复。请开启新会话。',
    missingAgent: '未找到本机命令。检查 CLI 或 Node 安装后重新打开。',
    incompatible: '这个代理版本不支持所需协议。',
    invalidPath: '工作目录不存在或路径无效。',
    storage: '实验数据读写失败，请检查权限和磁盘空间。',
    busy: '一轮只能运行一个任务。',
    input: '请输入 128 KiB 以内的内容。',
    unknown: '找不到这条会话。',
    login: '请先在终端登录代理，然后重试。',
    quota: '代理的额度或速率受限。',
    model: '当前模型不可用，请检查代理配置。',
    spawn: '无法启动代理。检查可执行文件和目录权限。',
    codex: 'Codex 返回错误，请检查 CLI 配置。',
    invalid: '指令无效。',
    worker: '未找到应用内的核心程序。',
    limitReply: '本轮输出超过实验上限。',
    timeout: '等待代理响应超时。',
    lost: '代理连接已中断。请先检查记录，避免重复提交。',
    wire: '代理消息格式不符，连接已关闭。',
    readOnly: '这条记录仅供查看。',
    mismatch: '工作区、权限或远端会话不匹配，已终止请求。',
    resume: '未能恢复原会话，未发送消息。',
    sqlite: '不能读取这个版本的历史数据库。',
    missingDb: '找不到历史数据库。',
    kettuHistory: '部分 Kettu 历史无法读取。',
    codexHistory: '部分 Codex 历史无法读取。',
    limitIndex: '仅载入最近 5,000 条 Codex 会话。',
    badAgent: '本地 ACP 配置无效。',
    badCursor: '历史页已失效，请刷新重试。',
    core: '核心已断开。请重新连接后核对记录。',
    picker: '未能打开系统文件夹选择器。',
  }
  return reasons[key] ?? '操作失败，请检查代理设置后重试。'
}

export function recent(entries: Entry[]) {
  return (
    lastSent(
      entries.map((e) => e.text),
      entries.map((e) => (e.role === 'user' ? 'u' : 'a')).join(''),
    ) ?? ''
  )
}

interface Part {
  body: string
  group?: Block
  previous?: Chunks
  rows: Block[]
  dirty: boolean
}
export function transcript() {
  const blocks = signal<Block[]>([])
  let uid = 0
  let base: Block[] = []
  const current = new Map<number, Part>()
  let added = false
  const block = (role: Block['role'], text: string): Block => ({
    role,
    id: String(++uid),
    text: signal(text),
  })
  function render(e: Entry) {
    if (e.role === 'user') {
      return splitUserMessageSegments(e.text).map((seg) => ({
        ...(seg.kind === 'code'
          ? block('code', seg.code)
          : block(seg.kind === 'text' ? 'user' : 'quote', seg.text)),
        expanded: signal(false),
      }))
    }
    if (e.role === 'agent') {
      return splitIntoChunks(e.text).chunks.map((t) => block('agent', t))
    }
    return [block(e.role, e.role === 'status' ? describe(e.text) : e.text)]
  }
  function group(item: RecordedTool) {
    return { ...block('tool', ''), work: signal([item]), expanded: signal(false) }
  }
  function changes(rows: Block[], start: number) {
    const files: RecordedTool[] = []
    for (let i = start; i < rows.length; i++) {
      const row = rows[i]!
      if (row.role !== 'tool') continue
      for (const tool of row.work?.() ?? []) {
        if (
          tool.kind === 'edit' &&
          !tool.failed &&
          tool.path &&
          tool.add !== null &&
          tool.remove !== null
        )
          files.push(tool)
      }
    }
    if (files.length)
      rows.push({
        ...block('changes', ''),
        work: signal(files),
        expanded: signal(true),
        file: signal(''),
      })
  }
  function reset() {
    added = false
    base = []
    current.clear()
    blocks.set([])
  }
  function prepend(entries: Entry[], agent: string) {
    const page: Block[] = []
    let start = -1
    for (const entry of entries) {
      if (entry.role === 'user') {
        if (start >= 0) changes(page, start)
        start = -1
      }
      if (start === -1 && (entry.role === 'agent' || entry.role === 'tool')) {
        start = page.length
        page.push(block('author', agent))
      }
      if (entry.role === 'tool') {
        const tool = entry.tool
        if (!tool) continue
        const last = page.at(-1)
        if (last?.role === 'tool') last.work!.update((v) => v.concat(tool))
        else page.push(group(tool))
      } else page.push(...render(entry))
    }
    if (start >= 0) changes(page, start)
    base = [...page, ...base]
    blocks.set(base)
  }
  function begin(text: string, agent: string) {
    base = [...base, ...render({ role: 'user', text }), block('author', agent)]
    blocks.set(base)
  }
  function record(part: number, tool: RecordedTool) {
    const previous = current.get(part - 1)?.group
    const row = previous ?? group(tool)
    if (previous) previous.work!.update((v) => v.concat(tool))
    else added = true
    current.set(part, { body: '', rows: previous ? [] : [row], dirty: false, group: row })
  }
  function update(part: number, text: string, replace: boolean) {
    const p = current.get(part) ?? { body: '', rows: [], dirty: false }
    if (replace) p.previous = undefined
    p.body = replace ? text : p.body + text
    p.dirty = true
    current.set(part, p)
  }
  function flush() {
    let changed = added
    added = false
    for (const p of current.values()) {
      if (!p.dirty) continue
      p.dirty = false
      const next = splitIntoChunks(p.body, p.previous, true)
      const start = p.previous ? Math.max(0, p.previous.chunks.length - 1) : 0
      for (let i = start; i < next.chunks.length; i++) {
        const str = next.chunks[i]!
        const row = p.rows[i]
        if (row) row.text.set(str)
        else {
          p.rows.push(block('agent', str))
          changed = true
        }
      }
      if (p.rows.length > next.chunks.length) {
        p.rows.length = next.chunks.length
        changed = true
      }
      p.previous = next
    }
    if (changed) blocks.set([...base, ...Array.from(current.values()).flatMap((p) => p.rows)])
  }
  function settle(error: string | null) {
    flush()
    const start = base.length
    base = [...blocks()]
    changes(base, start)
    if (!current.size && base.at(-1)?.role === 'author') base = base.slice(0, -1)
    if (error) base = [...base, block('status', describe(error))]
    current.clear()
    blocks.set(base)
  }
  return { blocks, reset, prepend, begin, record, update, flush, settle }
}
