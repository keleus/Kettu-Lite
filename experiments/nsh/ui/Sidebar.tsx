import { List, View, Text, computed, signal } from 'nsh'
import { Input } from 'nsh/base'
import { age, Button, Icon, Mark, Press, shortPath, single, Tool } from './Controls'
import { ink, radius, size } from './theme'
import type { Row } from './session'
import type { Page } from './navigation'

function Rail(p: Page) {
  const s = p.controller
  const n = p.nav
  return (
    <View
      class="w-[53px] items-center pt-1 pb-2 gap-1"
      testID="rail"
      style={{ borderRightWidth: 1, borderColor: ink('border-subtle') }}
    >
      <Tool
        id="new"
        label="新建会话 ⌘N"
        icon="create"
        extent={36}
        width={20}
        active={!s.selected()}
        disabled={s.disabled()}
        onPress={() => n.create()}
      />
      <Tool
        id="sessions-button"
        label="会话"
        icon="sessions"
        extent={36}
        width={20}
        active={!!s.selected()}
        onPress={n.sessions}
      />
      <View>
        <Tool
          id="overview"
          label="总览"
          icon="overview"
          extent={36}
          width={20}
          active={n.panel() === 'activity'}
          onPress={() => n.show('activity')}
        />
        {s.question() ? (
          <View
            class="absolute items-center justify-center rounded-full"
            style={{
              right: 0,
              top: 1,
              height: 17,
              width: 17,
              borderWidth: 1,
              borderColor: ink('bg-sidebar'),
              backgroundColor: ink('send'),
              pointerEvents: 'none',
            }}
          >
            <Text class="font-medium" style={{ fontSize: size - 3, color: ink('canvas') }}>
              {s.questions().length}
            </Text>
          </View>
        ) : null}
      </View>
      <Tool
        id="routines"
        label="定时任务"
        icon="routine"
        extent={36}
        width={20}
        onPress={() => n.show('routines')}
      />
      <Tool
        id="usage"
        label="用量"
        icon="usage"
        extent={36}
        width={20}
        onPress={() => n.show('usage')}
      />
      <View class="flex-1" />
      <View class="gap-1.5 items-center">
        <Tool
          id="remote"
          label="远程访问"
          icon="remote"
          extent={36}
          width={20}
          onPress={() => n.show('remote')}
        />
        <Press
          id="user"
          label="本机"
          class="h-9 w-9 items-center justify-center"
          hint
          onPress={() => n.show('status')}
        >
          <View
            class="w-6 h-6 rounded-full items-center justify-center"
            style={{ backgroundColor: ink('bg-selected') }}
          >
            <Icon name="user" width={13} />
          </View>
        </Press>
        <Tool
          id="settings"
          label="设置 ⌘,"
          icon="settings"
          extent={36}
          width={20}
          onPress={() => n.show('settings')}
        />
      </View>
    </View>
  )
}

function Item(p: Page & { row: Row }) {
  const s = p.controller
  const active = computed(() => s.selected()?.id === p.row.id)
  const progress = computed(() => active() && !!s.job())
  return (
    <View class="h-8">
      <Press
        class="h-[30px] pl-[31px] pr-1.5 flex-row gap-2 items-center"
        id={'row-' + p.row.id}
        label={p.row.title || '未命名会话'}
        active={active()}
        disabled={s.disabled()}
        onPress={() => s.open(p.row)}
      >
        <Mark name={p.row.agent} width={15} />
        <Text
          class="flex-1"
          style={{
            ...single,
            fontSize: size,
            fontWeight: active() ? 500 : 400,
            color: ink(active() ? 'tab-active-fg' : 'sidebar-item-fg'),
          }}
        >
          {p.row.title || '未命名会话'}
        </Text>
        {progress() ? (
          <View
            class="rounded-full mr-1 w-2 h-2"
            style={{ backgroundColor: ink(s.question() ? 'send' : 'control-on') }}
          />
        ) : (
          <Text
            style={{
              fontSize: size - 2,
              color: ink('text-tertiary'),
              fontVariant: ['tabular-nums'],
            }}
          >
            {age(p.row, p.nav.now())}
          </Text>
        )}
      </Press>
    </View>
  )
}
type Line = { id: string; cwd: string; row?: Row }
function Project(p: Page & { path: string; isOpen: boolean; toggle: () => void }) {
  const hover = signal(false)
  return (
    <View
      class="flex-row h-8"
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
    >
      <Press
        id={'project-' + p.path}
        label={p.path || '无项目'}
        class="h-[30px] pl-[5px] gap-1.5 flex-1 flex-row items-center"
        onPress={p.toggle}
      >
        <Icon
          name={
            hover()
              ? p.isOpen
                ? 'down'
                : 'next'
              : p.controller.projects().has(p.path)
                ? 'repo'
                : 'project'
          }
          width={18}
        />
        <Text class="flex-1" style={{ ...single, fontSize: size, color: ink('text-primary') }}>
          {shortPath(p.path)}
        </Text>
      </Press>
      {hover() && p.path ? (
        <Tool
          id={'add-' + p.path}
          icon="plus"
          label="在此项目中新建会话"
          disabled={p.controller.disabled()}
          onPress={() => p.nav.create(p.path)}
        />
      ) : null}
    </View>
  )
}
function Search(p: Page) {
  const s = p.controller
  return (
    <View class="gap-1 mb-1">
      <View
        class="flex-row items-center gap-1.5 pl-2.5 pr-0.5 h-8"
        style={{
          backgroundColor: ink('bg-app'),
          borderWidth: 1,
          borderColor: ink('border-default'),
          borderRadius: radius + 3,
        }}
        focusWithinStyle={{ borderColor: ink('focus') }}
      >
        <Icon name="search" width={15} />
        <Input
          testID="search"
          ref={p.nav.bindSearch}
          class="flex-1 h-7"
          placeholder="搜索会话或目录"
          value={s.query()}
          style={{
            fontSize: size,
            color: ink('text-primary'),
            placeholderColor: ink('text-disabled'),
          }}
          onChange={(e) => s.query.set(e.value)}
        />
        <Tool label="关闭搜索" id="clear" icon="close" onPress={() => p.nav.toggleSearch(false)} />
      </View>
      <View class="flex-row justify-between items-center">
        <Button
          id="all"
          label="最近"
          active={s.filter() === 'active'}
          onPress={() => s.filter.set('active')}
        />
        <Button
          id="local"
          label="实验"
          active={s.filter() === 'local'}
          onPress={() => s.filter.set('local')}
        />
        <Button
          id="archive"
          label="归档"
          active={s.filter() === 'archive'}
          onPress={() => s.filter.set('archive')}
        />
        <Text
          style={{ fontSize: size - 2, color: ink('text-tertiary'), fontVariant: ['tabular-nums'] }}
        >
          {s.shown().length}
        </Text>
        <Tool
          id="refresh"
          label="刷新"
          icon="refresh"
          disabled={s.disabled() && s.status() !== 'offline'}
          onPress={s.reload}
        />
      </View>
    </View>
  )
}
export function Sidebar(p: Page) {
  const s = p.controller
  const bots = signal(true)
  const projects = signal(true)
  const hover = signal(false)
  const closed = signal(new Set<string>())
  const groups = computed(() => {
    const groups = new Map<string, Row[]>()
    for (const row of s.shown()) {
      const cwd = s.projectKey(row.cwd)
      if (!groups.has(cwd)) groups.set(cwd, [])
      groups.get(cwd)!.push(row)
    }
    return groups
  })
  const expanded = (cwd: string) => !closed().has(cwd) || !!s.query().trim()
  const lines = computed(() => {
    const out: Line[] = []
    for (const [cwd, rows] of groups()) {
      out.push({ id: 'dir:' + cwd, cwd })
      if (expanded(cwd)) for (const row of rows) out.push({ id: row.id, cwd, row })
    }
    return out
  })
  function toggle(cwd: string) {
    const next = new Set(closed())
    if (next.has(cwd)) next.delete(cwd)
    else next.add(cwd)
    closed.set(next)
  }
  return (
    <View testID="sidebar-body" class="w-[324px] flex-row">
      <Rail controller={s} nav={p.nav} />
      <View class="flex-1 px-2 pt-1.5 pb-2">
        {p.nav.search() ? (
          <Search controller={s} nav={p.nav} />
        ) : (
          <View class="pb-2" style={{ borderBottomWidth: 1, borderColor: ink('border-subtle') }}>
            <Press
              id="bots"
              label="Bot"
              class="flex-row h-[30px] pl-[5px] items-center gap-1.5"
              onPress={() => bots.update((v) => !v)}
            >
              <Icon name={bots() ? 'down' : 'next'} width={13} />
              <Text class="font-medium" style={{ fontSize: size, color: ink('text-tertiary') }}>
                Bot
              </Text>
            </Press>
            {bots() ? (
              <Press
                id="add-bot"
                label="新建 Bot"
                class="h-[54px] flex-row items-center pl-1.5 gap-2.5"
                onPress={() => p.nav.show('bots')}
              >
                <View
                  class="h-[38px] w-[38px] items-center justify-center"
                  style={{
                    borderStyle: 'dashed',
                    borderRadius: radius + 4,
                    borderColor: ink('border-strong'),
                    borderWidth: 1,
                  }}
                >
                  <Icon name="plus" />
                </View>
                <View class="gap-0.5">
                  <Text
                    class="font-medium"
                    style={{ fontSize: size + 1, color: ink('tab-active-fg') }}
                  >
                    新建 Bot
                  </Text>
                  <Text style={{ fontSize: size - 1, color: ink('text-tertiary') }}>
                    常驻的帮手，能定时干活
                  </Text>
                </View>
              </Press>
            ) : null}
          </View>
        )}
        <View
          class="flex-row h-[30px] items-center"
          onMouseEnter={() => hover.set(true)}
          onMouseLeave={() => hover.set(false)}
        >
          <Press
            id="projects"
            label="项目"
            class="flex-1 h-[30px] pl-[5px] flex-row gap-1.5 items-center"
            onPress={() => projects.update((v) => !v)}
          >
            <Icon name={projects() ? 'down' : 'next'} width={13} />
            <Text class="font-medium" style={{ fontSize: size, color: ink('text-tertiary') }}>
              项目
            </Text>
            <Text
              style={{
                fontSize: size - 1,
                color: ink('text-disabled'),
                fontVariant: ['tabular-nums'],
              }}
            >
              {groups().size}
            </Text>
          </Press>
          {hover() ? (
            <View class="flex-row">
              <Tool
                id="project-more"
                label="搜索与筛选"
                icon="more"
                onPress={() => p.nav.toggleSearch()}
              />
              <Tool
                id="project-open"
                label="打开项目…"
                icon="plus"
                disabled={s.disabled()}
                onPress={() => {
                  p.nav.create()
                  void s.folder()
                }}
              />
            </View>
          ) : null}
        </View>
        {!projects() ? (
          <View class="flex-1" />
        ) : s.status() === 'starting' ? (
          <View class="flex-1 gap-2 px-2 py-1">
            <View class="rounded-lg h-7" style={{ backgroundColor: ink('bg-selected') }} />
            <View class="rounded-lg h-7" style={{ backgroundColor: ink('bg-selected') }} />
          </View>
        ) : groups().size ? (
          <List
            testID="sessions"
            class="flex-1"
            each={lines()}
            estimatedItemSize={32}
            keyExtractor={(item) => item.id}
          >
            {(item) =>
              item().row ? (
                <Item controller={s} nav={p.nav} row={item().row!} />
              ) : (
                <Project
                  controller={s}
                  nav={p.nav}
                  path={item().cwd}
                  isOpen={expanded(item().cwd)}
                  toggle={() => toggle(item().cwd)}
                />
              )
            }
          </List>
        ) : (
          <View class="flex-1 gap-2 items-center justify-center">
            <Text style={{ fontSize: size, color: ink('text-tertiary') }}>
              {s.query()
                ? '没有匹配的会话'
                : s.filter() === 'archive'
                  ? '尚无归档'
                  : '这里还没有会话'}
            </Text>
            <Button
              id="create"
              label="新会话"
              icon="create"
              onPress={() => p.nav.create()}
              disabled={s.disabled()}
            />
          </View>
        )}
        {s.question() ? (
          <Press
            id="pending"
            label="待审批"
            class="flex-row h-[50px] mx-[7px] px-2.5 gap-2 items-center"
            style={{
              borderRadius: radius * 2 + 3,
              borderWidth: 1,
              borderColor: ink('border-default'),
              backgroundColor: ink('bg-surface'),
            }}
            onPress={() => p.nav.show('activity')}
          >
            <View
              class="h-6 w-6 rounded-full items-center justify-center"
              style={{ borderWidth: 1, borderColor: ink('border-default') }}
            >
              <Mark name={s.agent()} width={14} />
            </View>
            <View class="flex-1">
              <Text class="font-semibold" style={{ fontSize: size, color: ink('code-inline') }}>
                {s.questions().length + ' 件等你'}
              </Text>
              <Text style={{ ...single, fontSize: size - 1, color: ink('text-tertiary') }}>
                {s.selected()?.title}
              </Text>
            </View>
            <Icon name="expand" width={14} />
          </Press>
        ) : null}
      </View>
    </View>
  )
}
