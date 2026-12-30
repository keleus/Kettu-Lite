import { colorScheme, computed, Image, Scroll, setColorScheme, Text, View } from 'nsh'
import { Button, Icon, Mark, providerName, single, surface, Tool } from './Controls'
import { ink, size } from './theme'
import { panels, type Page, type Panel } from './navigation'
import type { Provider } from './text'

export const hints: Record<Provider, string> = {
  codex: '使用本机 Codex 登录，默认只读沙箱，提权需逐次审批。',
  pi: '使用本机 Pi，已关闭工具和扩展，本轮结束后退出桥接。',
  acp: '由本机自定义程序执行，权限由代理控制。仅使用可信代理。',
  demo: '本机模拟，无模型请求。输入 /permission 可测试命令审批。',
}
const pending: Partial<Record<Panel, string>> = {
  remote: '此实验窗口只访问本机，未启动配对、心跳或远程服务。手机和其他电脑仍请连接原客户端。',
  bots: '常驻 Bot 和定时运行尚未接入。本版只在发送消息后启动相应代理。',
  routines: '此窗口尚未接入定时任务。原客户端里的任务不受影响。',
  board: '此窗口尚未接入看板。可以通过搜索查看或筛选本机会话。',
  workflow: '此窗口仅支持对话，尚未接入工作流编辑和执行。',
  attach: '此窗口支持纯文本和工作目录。尚未接入文件、图片或录音附件。',
  tray: '此窗口会在切换会话时暂存未发送的文字，尚未接入暂存箱。',
  assistant: '此窗口每次只运行一个任务，尚未接入侧边提问。',
}

function Status(p: Page) {
  const s = p.controller
  return (
    <View class="gap-3">
      <View class="flex-row items-center gap-2">
        <View
          class="rounded-full w-2 h-2"
          style={{
            backgroundColor: ink(
              s.status() === 'offline'
                ? 'danger'
                : s.status() === 'starting'
                  ? 'text-disabled'
                  : 'status-dot-live',
            ),
          }}
        />
        <Text testID="connection" style={{ fontSize: size, color: ink('text-primary') }}>
          {s.status() === 'ready' ? 'Rust 在线' : s.status() === 'starting' ? '连接中' : '核心离线'}
        </Text>
        <View class="flex-1" />
        <Text
          style={{ fontSize: size - 1, color: ink(s.bridge() ? 'code-inline' : 'text-tertiary') }}
        >
          {s.bridge() ? 'Node 桥运行中' : s.status() === 'ready' ? 'Node 桥未运行' : '本机模式'}
        </Text>
      </View>
      <View class="flex-row items-center gap-2">
        <Mark name={s.selected()?.agent ?? s.agent()} />
        <Text class="flex-1" style={{ fontSize: size, color: ink('text-primary'), ...single }}>
          {s.selected()?.title || providerName(s.agent())}
        </Text>
      </View>
      <Text style={{ fontSize: size, lineHeight: 20, color: ink('text-secondary') }}>
        {s.phase()}
      </Text>
      {s.writable() ? (
        <Text style={{ fontSize: size - 1, lineHeight: 19, color: ink('text-tertiary') }}>
          {hints[s.agent()]}
        </Text>
      ) : null}
      {s.question() ? (
        <Button
          id="jump-approval"
          icon="shield"
          label="查看待审批命令"
          emphasis
          onPress={() => p.nav.panel.set(null)}
        />
      ) : null}
      <Button
        id="reload"
        label={s.status() === 'offline' ? '重新连接' : '刷新会话'}
        icon="refresh"
        active
        onPress={s.reload}
        disabled={s.disabled() && s.status() !== 'offline'}
      />
    </View>
  )
}

export function PanelView(p: Page) {
  const n = p.nav
  const s = p.controller
  const what = computed(() => n.panel() ?? 'status')
  const close = () => n.panel.set(null)
  const left = computed(() => ['settings', 'remote', 'routines', 'usage', 'bots'].includes(what()))
  const bottom = computed(() => what() === 'settings' || what() === 'remote')
  return (
    <View class="absolute inset-0">
      <View class="absolute inset-0" testID="close-overlay" onPress={close} />
      <View
        testID="popover"
        class="p-4 gap-3"
        style={{
          ...surface(),
          position: 'absolute',
          width: 338,
          top: bottom() ? undefined : 5,
          bottom: bottom() ? 10 : undefined,
          left: left() ? 54 : undefined,
          right: left() ? undefined : 10,
        }}
      >
        <View class="flex-row items-center gap-2">
          {what() === 'settings' ? (
            <Image src="asset:/worker/logo.png" style={{ width: 23, height: 23 }} />
          ) : null}
          <Text
            class="font-semibold flex-1"
            style={{ fontSize: size + 2, color: ink('tab-active-fg') }}
          >
            {panels[what()]}
          </Text>
          <Tool id="close-panel" label="关闭" icon="close" onPress={close} />
        </View>
        {what() === 'settings' ? (
          <View class="gap-2">
            <Text style={{ fontSize: size - 1, color: ink('text-tertiary') }}>
              Kettu NSH Lab · 本机实验版
            </Text>
            <View class="flex-row gap-1 items-center">
              <Text class="flex-1" style={{ fontSize: size, color: ink('text-primary') }}>
                外观
              </Text>
              <Button
                id="theme"
                label={colorScheme() === 'dark' ? '切换到浅色' : '切换到深色'}
                icon={colorScheme() === 'dark' ? 'light' : 'dark'}
                onPress={() => setColorScheme(colorScheme() === 'dark' ? 'light' : 'dark')}
              />
              <Button id="system" label="跟随系统" onPress={() => setColorScheme('system')} />
            </View>
            <View class="flex-row gap-1 items-center">
              <Text class="flex-1" style={{ fontSize: size, color: ink('text-primary') }}>
                欢迎页光效
              </Text>
              <Button
                id="glow-still"
                label="静态"
                active={n.glow() === 'still'}
                onPress={() => n.glow.set('still')}
              />
              <Button
                id="glow-drift"
                label="轻动"
                active={n.glow() === 'drift'}
                onPress={() => n.glow.set('drift')}
              />
              <Button
                id="glow-motion"
                label="实时"
                active={n.glow() === 'motion'}
                onPress={() => n.glow.set('motion')}
              />
              <Button
                id="glow-off"
                label="关闭"
                active={n.glow() === 'off'}
                onPress={() => n.glow.set('off')}
              />
            </View>
            {n.glow() === 'motion' ? (
              <Text style={{ fontSize: size - 1, color: ink('text-secondary') }}>
                实时光效会跟随鼠标，显著增加内存和耗电。
              </Text>
            ) : null}
          </View>
        ) : null}
        {what() === 'files' || what() === 'explain' ? (
          <View class="gap-3">
            <Scroll style={{ maxHeight: 94 }}>
              <View selectable>
                <Text style={{ fontSize: size, lineHeight: 20, color: ink('text-secondary') }}>
                  {s.cwd() || '无项目'}
                </Text>
              </View>
            </Scroll>
            {s.branch() ? (
              <View selectable class="flex-row gap-2 items-center">
                <Icon name="branch" />
                <Text class="flex-1" style={{ fontSize: size - 1, color: ink('text-secondary') }}>
                  {s.branch()}
                </Text>
              </View>
            ) : null}
            {s.selected() ? (
              <Text style={{ fontSize: size - 1, color: ink('text-tertiary') }}>
                {s.selected()?.source === 'kettu'
                  ? 'Kettu 历史'
                  : s.selected()?.source === 'codex'
                    ? 'Codex 历史'
                    : '本机实验会话'}
              </Text>
            ) : (
              <View class="flex-row gap-2">
                <Button
                  id="folder-reset"
                  label="使用默认目录"
                  disabled={s.disabled()}
                  active
                  onPress={() => {
                    s.resetFolder()
                    close()
                  }}
                />
                <Button
                  id="folder-pick"
                  label="选择项目…"
                  disabled={s.disabled()}
                  emphasis
                  onPress={() => {
                    close()
                    void s.folder()
                  }}
                />
              </View>
            )}
          </View>
        ) : null}
        {what() === 'usage' ? (
          <View class="gap-2">
            <Text style={{ fontSize: size, color: ink('text-primary') }}>
              {'已索引 ' +
                s.rows().length +
                ' 条会话，其中实验会话 ' +
                s.rows().filter((r) => r.source === 'local').length +
                ' 条。'}
            </Text>
            <Text style={{ fontSize: size, lineHeight: 20, color: ink('text-secondary') }}>
              当前窗口没有读取原客户端的用量和费用。
            </Text>
          </View>
        ) : null}
        {pending[what()] ? (
          <Text style={{ fontSize: size, lineHeight: 21, color: ink('text-secondary') }}>
            {pending[what()]}
          </Text>
        ) : null}
        {['settings', 'activity', 'status', 'explain'].includes(what()) ? (
          <Status controller={s} nav={n} />
        ) : null}
        {what() === 'attach' && !s.selected() ? (
          <Button
            id="attachment-folder"
            label="选择工作目录"
            icon="folder"
            active
            onPress={() => {
              close()
              void s.folder()
            }}
            disabled={s.disabled()}
          />
        ) : null}
        {what() === 'board' ? (
          <Button
            id="search-now"
            label="搜索会话"
            icon="search"
            active
            onPress={() => n.toggleSearch(true)}
          />
        ) : null}
        {what() === 'remote' ? (
          <View class="flex-row gap-1.5 items-center">
            <Icon name="remote" />
            <Text style={{ fontSize: size - 1, color: ink('text-tertiary') }}>无远程监听</Text>
          </View>
        ) : null}
      </View>
    </View>
  )
}
