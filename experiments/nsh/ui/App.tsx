import {
  mount,
  View,
  Text,
  cleanup,
  effect,
  keymap,
  computed,
  untracked,
  type InputRef,
  type ListRef,
} from 'nsh'
import { Application, currentWindow, Window } from 'nsh/desktop'
import { TitleBar } from 'nsh/base'
import { Icon, Mark, Press, single, Tool } from './Controls'
import { Thread } from './Chat'
import { Sidebar } from './Sidebar'
import { PanelView } from './Panels'
import { session } from './session'
import { navigation, type Page } from './navigation'
import { ink, radius, size } from './theme'

function Bar(p: Page) {
  const win = currentWindow()
  const s = p.controller
  const n = p.nav
  const selected = computed(() => s.selected() !== null)
  return (
    <TitleBar class="h-[44px] flex-row items-center">
      <View
        class="h-[44px] flex-row items-center pr-2"
        style={{
          paddingLeft: Math.max(0, 94 - win.titleBar().left),
          width: Math.max(224, 324 - win.titleBar().left),
        }}
      >
        <Tool
          id="sidebar"
          icon="sidebar"
          label={n.sidebar() ? '隐藏侧边栏' : '显示侧边栏'}
          onPress={n.toggleSidebar}
        />
        <Tool
          id="back"
          icon="previous"
          label="后退"
          disabled={s.disabled() || !s.back().length}
          onPress={() => s.navigate(true)}
        />
        <Tool
          id="forward"
          icon="next"
          label="前进"
          disabled={s.disabled() || !s.forward().length}
          onPress={() => s.navigate(false)}
          extent={24}
        />
        <Tool
          id="pin"
          icon={n.pinned() ? 'unpin' : 'pin'}
          label={n.pinned() ? '取消置顶' : '窗口置顶'}
          active={n.pinned()}
          onPress={n.togglePin}
        />
        <View class="flex-1" />
        <Tool
          id="find"
          icon="search"
          label="搜索 ⌘K"
          active={n.search()}
          onPress={() => n.toggleSearch()}
        />
        <View class="w-0.5" />
        <View>
          <Tool
            id="activity"
            icon="activity"
            label="活动"
            active={n.panel() === 'activity'}
            onPress={() => n.show('activity')}
          />
          {s.job() || s.issue() ? (
            <View
              style={{
                position: 'absolute',
                pointerEvents: 'none',
                right: 3,
                top: 3,
                width: 7,
                height: 7,
                borderRadius: 4,
                borderWidth: 1,
                borderColor: ink('bg-sidebar'),
                backgroundColor: ink(s.question() || s.issue() ? 'send' : 'control-on'),
              }}
            />
          ) : null}
        </View>
      </View>
      <View class="flex-1 pl-4 pr-2 flex-row items-center">
        {selected() ? (
          <Press
            class="flex-row items-center pl-1.5 pr-2 h-[26px] gap-1.5"
            id="title"
            label="会话信息"
            style={{ maxWidth: '100%' }}
            onPress={() => n.show('explain')}
          >
            <Mark name={s.selected()?.agent ?? ''} />
            <Text
              class="font-medium"
              style={{ ...single, fontSize: size, color: ink('tab-active-fg'), flexShrink: 1 }}
            >
              {s.selected()?.title || '未命名会话'}
            </Text>
            <Icon name="down" width={12} />
          </Press>
        ) : null}
      </View>
      <View class="flex-row gap-0.5 items-center pr-[21px]">
        <Tool id="board" icon="board" label="看板" onPress={() => n.show('board')} />
        <Tool id="files" icon="folder" label="工作目录" onPress={() => n.show('files')} />
        {selected() ? (
          <Tool
            id="side-question"
            icon="question"
            label="侧边提问"
            onPress={() => n.show('assistant')}
          />
        ) : null}
        <Tool
          id="pane"
          icon="pane"
          label="本机状态"
          active={n.panel() === 'status'}
          onPress={() => n.show('status')}
        />
      </View>
    </TitleBar>
  )
}

function Shell() {
  const win = currentWindow()
  let composer: InputRef | undefined
  let list: ListRef | undefined
  const focus = () =>
    setTimeout(() => {
      if (win.state()?.focused) composer?.focus()
    }, 30)
  const toEnd = () =>
    setTimeout(() => {
      if (win.state()?.visible) list?.scrollToEnd({ animated: false })
    }, 35)
  const s = session(focus, toEnd)
  const n = navigation(s)
  cleanup(
    Application.on('reopen', () => {
      win.show()
      if (win.state()?.minimized) win.restore()
      win.focus()
    }),
  )
  cleanup(win.on('closePress', () => win.hide()))
  cleanup(Application.on('quit', s.close))
  cleanup(s.close)
  effect(() => {
    if (s.hidden()) return
    n.now.set(Date.now())
    const timer = setInterval(() => n.now.set(Date.now()), 60_000)
    cleanup(() => clearInterval(timer))
  })
  effect(() => {
    const id = s.selected()?.id
    if (id) n.last.set(id)
  })
  effect(() => {
    const state = win.state()
    if (state && (!state.visible || state.minimized)) n.panel.set(null)
    untracked(() => s.visibility(state?.visible !== false && !state?.minimized))
  })
  effect(() => {
    if (s.detached()) {
      n.clearSearch()
      composer = undefined
      list = undefined
    }
  })
  keymap.bind({
    'mod+n': () => n.create(),
    'mod+f': () => n.toggleSearch(true),
    'mod+k': () => n.toggleSearch(true),
    'mod+b': n.toggleSidebar,
    'mod+,': () => n.show('settings'),
    'mod+[': () => s.navigate(true),
    'mod+]': () => s.navigate(false),
    'mod+w': () => win.hide(),
  })
  setTimeout(s.connect, 0)
  return (
    <View
      class="flex-1"
      style={{ backgroundColor: ink('bg-sidebar') }}
      onKeyDown={(e) => {
        if (e.isComposing || e.repeat) return
        if (e.key === 'Escape') n.escape()
      }}
    >
      <Bar controller={s} nav={n} />
      {s.detached() ? null : (
        <View class="flex-1 flex-row">
          {n.sidebar() ? <Sidebar controller={s} nav={n} /> : null}
          <View
            testID="sheet"
            class="flex-1 mb-2 mr-2"
            style={{
              marginLeft: n.sidebar() ? 0 : 8,
              backgroundColor: ink('bg-app'),
              borderRadius: radius * 2,
              borderColor: ink('border-subtle'),
              borderWidth: 1,
              overflow: 'hidden',
            }}
          >
            <Thread
              controller={s}
              nav={n}
              list={(node) => {
                list = node
              }}
              input={(node) => {
                composer = node
              }}
            />
          </View>
          {n.panel() ? <PanelView controller={s} nav={n} /> : null}
        </View>
      )}
    </View>
  )
}
function App() {
  return (
    <Window
      id="main"
      title="Kettu NSH Lab"
      titleBar={{ style: 'hidden', height: 44 }}
      closeOnPress={false}
      defaultSize={{ width: 1160, height: 780 }}
      minSize={{ width: 840, height: 570 }}
    >
      <Shell />
    </Window>
  )
}
mount(App)
