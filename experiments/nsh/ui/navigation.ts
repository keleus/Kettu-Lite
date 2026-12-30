import { computed, signal, type InputRef } from 'nsh'
import { currentWindow } from 'nsh/desktop'
import type { Controller } from './session'

export const panels = {
  settings: '设置',
  activity: '活动',
  status: '本机',
  files: '工作目录',
  remote: '远程访问',
  bots: 'Bot',
  routines: '定时任务',
  board: '看板',
  usage: '用量',
  workflow: '工作流',
  attach: '添加附件',
  tray: '暂存箱',
  explain: '会话信息',
  assistant: '侧边提问',
}
export type Panel = keyof typeof panels
export function navigation(s: Controller) {
  const win = currentWindow()
  const sidebar = signal(true)
  const search = signal(false)
  const pinned = signal(false)
  const panel = signal<Panel | null>(null)
  const glow = signal<'motion' | 'drift' | 'still' | 'off'>('drift')
  const now = signal(Date.now())
  const last = signal('')
  const height = computed(() => win.state()?.contentBounds.size.height ?? 780)
  const width = computed(() => win.state()?.contentBounds.size.width ?? 1160)
  let searchRef: InputRef | undefined
  function show(panelName: Panel) {
    panel.update((open) => (open === panelName ? null : panelName))
  }
  function toggleSearch(force?: boolean) {
    panel.set(null)
    sidebar.set(true)
    search.set(force ?? !search())
    if (search())
      setTimeout(() => {
        if (search() && win.state()?.focused) searchRef?.focus()
      }, 20)
    else {
      s.query.set('')
      s.filter.set('active')
    }
  }
  function toggleSidebar() {
    if (search()) toggleSearch(false)
    sidebar.update((v) => !v)
  }
  function togglePin() {
    pinned.update((v) => !v)
    win.set({ level: pinned() ? 'floating' : 'normal' })
  }
  function create(path?: string) {
    if (s.disabled()) return
    panel.set(null)
    if (search()) toggleSearch(false)
    s.start()
    if (path) s.setProject(path)
  }
  const recent = computed(
    () => s.rows().find((r) => r.id === last()) ?? s.rows().find((r) => !r.archived),
  )
  function sessions() {
    if (s.disabled()) return
    panel.set(null)
    sidebar.set(true)
    const row = recent()
    if (!s.selected() && row) s.open(row)
    else toggleSearch()
  }
  function escape() {
    const q = s.question()
    if (panel()) panel.set(null)
    else if (search()) toggleSearch(false)
    else if (q) s.choose(q.token, false)
    else if (s.job()) s.stop()
  }
  return {
    sidebar,
    search,
    pinned,
    panel,
    glow,
    now,
    height,
    width,
    last,
    show,
    toggleSearch,
    toggleSidebar,
    togglePin,
    create,
    sessions,
    escape,
    bindSearch: (ref: InputRef) => {
      searchRef = ref
    },
    clearSearch: () => {
      searchRef = undefined
    },
  }
}
export type Navigation = ReturnType<typeof navigation>
export interface Page {
  controller: Controller
  nav: Navigation
}
