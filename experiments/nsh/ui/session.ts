import { batch, computed, signal } from 'nsh'
import { FileDialog } from 'nsh/desktop'
import { spawn, type ChildProcess } from 'process'
import {
  type Entry,
  type Provider,
  type RecordedTool,
  describe,
  providerFor,
  recent,
  transcript,
  names,
} from './text'

export interface Row {
  id: string
  title: string
  agent: string
  cwd: string
  updated: number
  source: 'local' | 'codex' | 'kettu'
  mode: 'history' | 'new' | 'once' | 'load' | 'resume' | 'changed' | 'interrupted'
  archived: boolean
  writable: boolean
}
export interface Question {
  token: string
  command: string
  reason: string
  cwd: string
  allow: boolean
}
type Event =
  | { type: 'index'; workspace: string; providers: Provider[]; warnings: string[] }
  | { type: 'rows'; rows: Row[] }
  | { type: 'ready' }
  | { type: 'project'; cwd: string; directory: string | null; branch: string | null }
  | { type: 'fatal'; error: string }
  | { type: 'error'; error: string; req?: number }
  | ({ req: number } & (
      | { type: 'entry'; item: Entry }
      | { type: 'page'; id?: string; before?: number | null; error?: string }
      | { type: 'running'; bridge: boolean }
      | { type: 'bound'; row: Row }
      | { type: 'accepted' | 'skipped' }
      | { type: 'message'; part: number; text: string; replace: boolean }
      | { type: 'tool'; part: number; tool: RecordedTool }
      | ({ type: 'approval' } & Question)
      | { type: 'resolved'; token: string }
      | { type: 'done'; row?: Row | null; error: string | null; accepted: boolean }
    ))
const modeText: Record<Row['mode'], string> = {
  history: '旧会话只读。可以把最近一条提问带到新会话。',
  changed: '代理配置已经变化，暂时只能查看。',
  interrupted: '上次提交的结果不确定，已锁定为只读，避免重复发送。',
  once: '这个代理不支持恢复。记录已保留，请新建会话继续。',
  resume: '已恢复会话',
  load: '已载入会话',
  new: '本机会话',
}
export function session(focus: () => void, toEnd: () => void) {
  const thread = transcript()
  const visible = signal(true)
  const agent = signal<Provider>('codex')
  const agents = signal<Provider[]>([])
  const rows = signal<Row[]>([])
  const selected = signal<Row | null>(null)
  const filter = signal<'active' | 'local' | 'archive'>('active')
  const query = signal('')
  const draft = signal('')
  const latest = signal('')
  const workspace = signal('')
  const homeWorkspace = signal('')
  const back = signal<string[]>([])
  const forward = signal<string[]>([])
  const cwd = computed(() => selected()?.cwd ?? workspace())
  const projects = signal(new Map<string, string>())
  const aliases = signal(new Map<string, string>())
  const projectKey = (path: string) => aliases().get(path) ?? path
  const branch = computed(() => projects().get(cwd()) ?? '')
  const questions = signal<Question[]>([])
  const question = computed(() => questions()[0])
  const status = signal<'offline' | 'starting' | 'ready'>('starting')
  const job = signal(0)
  const startedAt = signal(0)
  const bridge = signal(false)
  const running = signal(false)
  const stopping = signal(false)
  const accepted = signal(false)
  const fetching = signal(0)
  const before = signal<number | null>(null)
  const notice = signal('')
  const issue = signal('')
  const hidden = signal(false)
  const detached = signal(false)
  const writable = computed(() => !selected() || Boolean(selected()?.writable))
  const disabled = computed(() => status() !== 'ready' || !!fetching() || !!job())
  const enabled = computed(() => !disabled() && writable() && agents().includes(agent()))
  const shown = computed(() => {
    const term = query().trim().toLowerCase()
    const scope = filter()
    return rows().filter(
      (v) =>
        (scope === 'archive'
          ? v.archived
          : scope === 'local'
            ? v.source === 'local'
            : !v.archived) &&
        (!term || [v.title, v.agent, v.cwd].some((t) => t.toLowerCase().includes(term))),
    )
  })
  const phase = computed(() =>
    status() === 'offline'
      ? '核心离线'
      : status() === 'starting'
        ? '正在读取会话'
        : fetching()
          ? '正在加载消息'
          : stopping()
            ? '正在停止'
            : question()
              ? '等待审批'
              : accepted()
                ? '正在回复'
                : job()
                  ? '正在连接代理'
                  : selected()
                    ? modeText[selected()!.mode]
                    : '新会话',
  )
  let child: ChildProcess | undefined
  let seq = 0
  let pending: Entry[] = []
  let index: Row[] = []
  const drafts = new Map<string, string>()
  let prompt = ''
  let timer: number | undefined
  let release: number | undefined
  let tail = false
  let lost = ''
  let quitting = false
  function remember() {
    const key = selected()?.id ?? ''
    if (draft()) drafts.set(key, draft())
    else drafts.delete(key)
  }
  function assign(row: Row) {
    selected.set(row)
    rows.set([row, ...rows().filter((r) => r.id !== row.id)])
  }
  function clearJob() {
    job.set(0)
    running.set(false)
    bridge.set(false)
    accepted.set(false)
    stopping.set(false)
    questions.set([])
    prompt = ''
  }
  function fail(key: string) {
    clearTimeout(timer)
    timer = undefined
    lost = key
    if (job() && prompt && !accepted() && !selected()?.id) draft.set(prompt)
    if (job()) thread.settle('core')
    clearJob()
    fetching.set(0)
    status.set('offline')
    issue.set(describe(key))
  }
  function send(value: object) {
    try {
      if (!child) throw new Error('offline')
      child.write(JSON.stringify(value) + '\n')
    } catch {
      fail('core')
    }
  }
  function paint() {
    timer = undefined
    if (!visible()) return
    thread.flush()
    if (tail) {
      tail = false
      toEnd()
    }
  }
  function schedule() {
    if (visible() && timer === undefined) timer = setTimeout(paint, 25)
  }
  function visibility(show: boolean) {
    if (show === visible()) return
    visible.set(show)
    clearTimeout(release)
    if (!show) {
      clearTimeout(timer)
      timer = undefined
      hidden.set(true)
      // Briefly closing the lid or switching windows should not rebuild a
      // transcript. A hidden agent turn must never update a mounted list.
      if (job() || fetching()) detached.set(true)
      else
        release = setTimeout(() => {
          if (hidden()) detached.set(true)
        }, 3000)
    } else if (hidden()) {
      hidden.set(false)
      detached.set(false)
      paint()
    }
  }
  function consume(m: Event) {
    switch (m.type) {
      case 'project': {
        const next = new Map(projects())
        const locations = new Map(aliases())
        locations.delete(m.cwd)
        if (m.directory && m.directory !== m.cwd) locations.set(m.cwd, m.directory)
        aliases.set(locations)
        for (const path of [m.cwd, m.directory]) {
          if (!path) continue
          next.delete(path)
          if (m.branch) next.set(path, m.branch)
        }
        projects.set(next)
        return
      }
      case 'index':
        index = []
        homeWorkspace.set(m.workspace)
        if (!workspace()) workspace.set(m.workspace)
        agents.set(m.providers)
        if (!m.providers.includes(agent())) agent.set(m.providers[0] ?? 'codex')
        notice.set(m.warnings.map(describe).join(' '))
        return
      case 'rows':
        index.push(...m.rows)
        return
      case 'ready': {
        rows.set(index)
        index = []
        status.set('ready')
        const current = selected()
        if (current) {
          const found = rows().find((x) => x.id === current.id)
          if (found) open(found)
          else start()
        }
        return
      }
      case 'fatal':
        fail(m.error)
        return
      case 'error':
        if (m.req === job()) clearJob()
        if (!lost) status.set('ready')
        issue.set(describe(m.error))
        return
      case 'entry':
        if (m.req === fetching()) pending.push(m.item)
        return
      case 'page':
        if (m.req !== fetching()) return
        fetching.set(0)
        if (m.error) {
          issue.set(describe(m.error))
          if (!before() && selected()?.writable) selected.set({ ...selected()!, writable: false })
        } else if (m.id === selected()?.id) {
          if (!latest()) latest.set(recent(pending))
          const name = selected()!.agent
          const known = providerFor(name)
          thread.prepend(pending, known ? names[known] : name)
          if (!before()) toEnd()
          before.set(m.before ?? null)
        }
        pending = []
        return
    }
    if (!job() || m.req !== job()) return
    switch (m.type) {
      case 'running':
        running.set(true)
        bridge.set(m.bridge)
        break
      case 'bound':
        assign(m.row)
        thread.begin(prompt, m.row.agent)
        latest.set(prompt)
        tail = true
        toEnd()
        break
      case 'accepted':
        accepted.set(true)
        break
      case 'approval':
        questions.update((q) => q.concat(m))
        if (visible()) toEnd()
        break
      case 'resolved':
        questions.update((q) => q.filter((v) => v.token !== m.token))
        break
      case 'tool':
        thread.record(m.part, m.tool)
        schedule()
        break
      case 'message':
        thread.update(m.part, m.text, m.replace)
        schedule()
        break
      case 'skipped':
        notice.set('已拒绝当前版本不支持的请求。')
        break
      case 'done':
        clearTimeout(timer)
        timer = undefined
        if (m.row) {
          assign(m.row)
          thread.settle(m.error)
          if (tail && visible()) toEnd()
        } else {
          if (!m.accepted) draft.set(prompt)
          if (m.error) issue.set(describe(m.error))
        }
        tail = false
        clearJob()
        if (visible() && writable()) focus()
        break
    }
  }
  function connect() {
    if (child || quitting) return
    lost = ''
    status.set('starting')
    issue.set('')
    try {
      const peer = spawn('asset:/worker/kettu-nsh-core', [], { lines: true, stdin: 'pipe' })
      child = peer
      peer.on('stdout', (line) => {
        if (child !== peer || quitting || lost) return
        try {
          const event = JSON.parse(line) as Event
          batch(() => consume(event))
        } catch {
          fail('wire')
          peer.end()
        }
      })
      peer.on('exit', () => {
        if (peer !== child) return
        child = undefined
        if (!quitting && !lost) fail('core')
      })
    } catch {
      fail('worker')
    }
  }
  function close() {
    quitting = true
    clearTimeout(timer)
    clearTimeout(release)
    if (child) {
      try {
        child.write('{"type":"quit"}\n')
        child.end()
      } catch {
        // The sidecar may have already closed its input while quitting.
      }
    }
  }
  function reload() {
    if (status() === 'offline') {
      connect()
      return
    }
    if (disabled()) return
    issue.set('')
    status.set('starting')
    send({ type: 'list' })
  }
  function page() {
    const key = selected()?.id
    if (!key || disabled()) return
    fetching.set(++seq)
    issue.set('')
    pending = []
    send({ type: 'page', req: seq, id: key, before: before() })
  }
  function visit(next: string) {
    const here = selected()?.id ?? ''
    if (next === here) return
    back.update((path) => [...path.slice(-49), here])
    forward.set([])
  }
  function navigate(reverse: boolean) {
    if (disabled()) return
    const from = reverse ? back : forward
    const to = reverse ? forward : back
    while (from().length) {
      const id = from().at(-1)!
      from.update((path) => path.slice(0, -1))
      const row = rows().find((item) => item.id === id)
      if (id && !row) continue
      to.update((path) => [...path.slice(-49), selected()?.id ?? ''])
      if (row) open(row, true)
      else start(false, true)
      return
    }
  }
  function open(row: Row, travelling = false) {
    if (disabled()) return
    if (!travelling) visit(row.id)
    remember()
    thread.reset()
    before.set(null)
    selected.set(row)
    latest.set('')
    draft.set(drafts.get(row.id) ?? '')
    const kind = providerFor(row.agent)
    if (kind && agents().includes(kind)) agent.set(kind)
    if (row.source === 'local' && row.cwd !== homeWorkspace())
      send({ type: 'project', cwd: row.cwd })
    page()
  }
  function start(copy = false, travelling = false) {
    if (disabled()) return
    if (!travelling) visit('')
    remember()
    const previous = latest()
    thread.reset()
    latest.set('')
    selected.set(null)
    before.set(null)
    draft.set(copy ? previous : (drafts.get('') ?? ''))
    filter.set('active')
    query.set('')
    issue.set('')
    focus()
  }
  function setProject(path: string) {
    if (disabled() || selected() || !path) return
    workspace.set(path)
    if (path !== homeWorkspace()) send({ type: 'project', cwd: path })
  }
  async function folder() {
    if (disabled() || selected()) return
    try {
      const path = await FileDialog.openFolder({ title: '选择工作目录' })
      if (path) setProject(path)
    } catch {
      issue.set(describe('picker'))
    }
  }
  function resetFolder() {
    if (!disabled() && !selected()) workspace.set(homeWorkspace())
  }
  function submit(text: string) {
    if (!enabled() || !text.trim()) return
    if (text.length > 131072) {
      issue.set(describe('input'))
      return
    }
    const row = selected()
    if (row && providerFor(row.agent) !== agent()) return
    issue.set('')
    prompt = text
    drafts.delete(row?.id ?? '')
    draft.set('')
    if (hidden()) detached.set(true)
    startedAt.set(Date.now())
    job.set(++seq)
    query.set('')
    filter.set('active')
    send({ type: 'send', req: seq, provider: agent(), cwd: cwd(), id: row?.id, text })
  }
  function stop() {
    if (!job() || stopping()) return
    stopping.set(true)
    questions.set([])
    send({ type: 'stop', req: job() })
  }
  function choose(token: string, allow: boolean) {
    const q = question()
    if (q?.token !== token || !job() || stopping()) return
    questions.update((items) => items.filter((v) => v.token !== token))
    send({ type: 'choose', req: job(), token, allow: allow && q.allow })
  }
  return {
    agent,
    agents,
    rows,
    selected,
    filter,
    query,
    draft,
    latest,
    workspace,
    cwd,
    question,
    questions,
    status,
    job,
    startedAt,
    bridge,
    running,
    stopping,
    fetching,
    before,
    notice,
    issue,
    writable,
    disabled,
    enabled,
    shown,
    phase,
    hidden,
    detached,
    blocks: thread.blocks,
    visibility,
    connect,
    close,
    reload,
    page,
    open,
    start,
    folder,
    resetFolder,
    homeWorkspace,
    setProject,
    projectKey,
    projects,
    branch,
    back,
    forward,
    navigate,
    submit,
    stop,
    choose,
  }
}
export type Controller = ReturnType<typeof session>
