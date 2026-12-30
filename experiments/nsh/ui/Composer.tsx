import { computed, signal, Text, View, type InputRef } from 'nsh'
import { Input, Popover } from 'nsh/base'
import { Button, Icon, Mark, Press, shortPath, single, surface, Tool } from './Controls'
import { hints } from './Panels'
import { ink, radius, size } from './theme'
import { names, type Provider } from './text'
import type { Page } from './navigation'

function Agents(p: Page) {
  const s = p.controller
  const n = p.nav
  const open = signal(false)
  function choose(kind: Provider) {
    if (s.disabled() || s.selected()) return
    open.set(false)
    s.agent.set(kind)
  }
  return (
    <Popover
      placement="bottom"
      align="end"
      offset={6}
      open={open()}
      onOpenChange={(e) => open.set(e.open)}
      popupClass="p-1.5 w-[302px]"
      popupStyle={surface()}
      trigger={
        <View
          class="h-7 flex-row items-center gap-1.5 px-2"
          testID="agents"
          role="button"
          accessibilityLabel="选择智能体"
          style={{ cursor: 'pointer', borderRadius: radius + 2 }}
          hoverStyle={{ backgroundColor: ink('bg-hover') }}
        >
          <Mark name={s.agent()} />
          <Text class="font-medium" style={{ fontSize: size, color: ink('control-on') }}>
            {names[s.agent()]}
          </Text>
          <Icon name="down" width={13} />
        </View>
      }
    >
      <View class="gap-1">
        <Text
          class="px-2 py-1.5 font-medium"
          style={{ fontSize: size - 1, color: ink('text-tertiary') }}
        >
          智能体
        </Text>
        <Each of={s.agents()}>
          {(kind) => (
            <Press
              class="flex-row gap-2 items-center px-2 py-2"
              id={'choose-' + kind()}
              label={names[kind()]}
              active={s.agent() === kind()}
              disabled={s.disabled()}
              onPress={() => choose(kind())}
            >
              <Mark name={kind()} width={18} />
              <View class="flex-1 gap-1">
                <Text class="font-medium" style={{ fontSize: size, color: ink('tab-active-fg') }}>
                  {names[kind()]}
                </Text>
                <Text style={{ fontSize: size - 1, lineHeight: 17, color: ink('text-tertiary') }}>
                  {hints[kind()]}
                </Text>
              </View>
              {s.agent() === kind() ? <Icon name="check" width={15} tone="control-on" /> : null}
            </Press>
          )}
        </Each>
        <Button
          id="runtime"
          label="本机状态"
          icon="settings"
          onPress={() => {
            open.set(false)
            n.show('status')
          }}
        />
      </View>
    </Popover>
  )
}

function Mode(p: Page) {
  return (
    <View
      testID="mode"
      class="h-7 w-[156px] rounded-full p-0.5 flex-row items-center"
      style={{ backgroundColor: ink('tab-track-bg') }}
    >
      <View
        class="rounded-full flex-1 flex-row items-center justify-center h-6 gap-1"
        style={{
          backgroundColor: ink('bg-raised'),
          borderWidth: 1,
          borderColor: ink('border-subtle'),
          boxShadow: [{ x: 0, y: 1, blur: 3, color: ink('border-default') }],
        }}
      >
        <Icon name="message" width={14} tone="text-secondary" />
        <Text style={{ fontSize: size - 1, color: ink('text-secondary') }}>对话</Text>
      </View>
      <Press
        id="workflow"
        label="工作流"
        class="flex-1 flex-row h-6 gap-1 items-center justify-center"
        style={{ borderRadius: radius * 2 }}
        onPress={() => p.nav.show('workflow')}
      >
        <Icon name="flow" width={14} tone="text-secondary" />
        <Text style={{ fontSize: size - 1, color: ink('text-secondary') }}>工作流</Text>
      </Press>
    </View>
  )
}
function Workspace(p: Page) {
  const s = p.controller
  const n = p.nav
  const isNew = computed(() => !s.selected())
  const name = computed(() =>
    s.cwd() === s.homeWorkspace() && isNew() ? '选择项目' : shortPath(s.cwd()),
  )
  return (
    <View testID="workspace" class="h-9 flex-row items-center pl-1.5 pr-2.5">
      <Press
        id="computer"
        label="本机"
        class="flex-row items-center h-[26px] px-2 gap-1.5"
        onPress={() => n.show('status')}
      >
        <Icon name="apple" width={14} />
        {isNew() ? (
          <Text style={{ fontSize: size - 1, color: ink('text-tertiary') }}>本机</Text>
        ) : null}
      </Press>
      <Press
        id="folder"
        label={s.cwd() || '选择工作目录'}
        hint
        class="flex-row items-center h-[26px] px-2 gap-1.5"
        style={{ flexShrink: 1 }}
        disabled={isNew() && s.disabled()}
        onPress={() => (isNew() ? void s.folder() : n.show('files'))}
      >
        <Icon name={s.branch() ? 'repo' : 'project'} width={17} />
        <Text style={{ ...single, flexShrink: 1, fontSize: size - 1, color: ink('text-tertiary') }}>
          {name()}
        </Text>
      </Press>
      {s.branch() ? (
        <Press
          id="branch"
          label={s.branch()}
          hint
          class="flex-row h-[26px] gap-1.5 items-center px-2"
          style={{ flexShrink: 1 }}
          onPress={() => n.show('files')}
        >
          <Icon name="branch" width={14} />
          <Text
            style={{ ...single, flexShrink: 1, fontSize: size - 1, color: ink('text-tertiary') }}
          >
            {s.branch()}
          </Text>
        </Press>
      ) : null}
      <View class="flex-1" />
      {isNew() ? (
        <Mode controller={s} nav={n} />
      ) : (
        <Press
          id="job-mode"
          label="查看运行状态"
          class="h-[26px] flex-row items-center gap-1.5 px-1.5"
          onPress={() => n.show('status')}
        >
          {s.running() ? (
            <View
              class="w-1.5 h-1.5 rounded-full"
              style={{ backgroundColor: ink(s.question() ? 'send' : 'status-dot-live') }}
            />
          ) : null}
          <Text style={{ fontSize: size - 1, color: ink('text-tertiary') }}>
            {s.job()
              ? s.phase()
              : s.agent() === 'codex'
                ? '只读沙箱'
                : s.agent() === 'pi'
                  ? '工具已关闭'
                  : s.agent() === 'demo'
                    ? '本机模拟'
                    : '自定义代理'}
          </Text>
        </Press>
      )}
    </View>
  )
}
export function Notice(p: Page) {
  const s = p.controller
  return (
    <View>
      {s.issue() || s.notice() ? (
        <View class="flex-row items-center px-2.5 gap-2 py-1.5">
          <Text
            class="flex-1"
            style={{
              color: ink(s.issue() ? 'danger' : 'text-secondary'),
              fontSize: size - 1,
              lineHeight: 18,
            }}
          >
            {s.issue() || s.notice()}
          </Text>
          {s.status() === 'offline' ? (
            <Button label="重新连接" id="reconnect" icon="refresh" onPress={s.reload} />
          ) : (
            <Tool
              id="dismiss"
              label="关闭提示"
              icon="close"
              onPress={() => {
                s.issue.set('')
                s.notice.set('')
              }}
            />
          )}
        </View>
      ) : null}
    </View>
  )
}
export type ComposerProps = Page & { input: (node: InputRef) => void }
export function Composer(p: ComposerProps) {
  const s = p.controller
  const n = p.nav
  const composing = signal(false)
  const lock = computed(() => !!s.selected() || !!s.job())
  const muted = computed(() => !s.enabled() || !s.draft().trim() || composing())
  const preview = computed(() => !!s.selected() && !s.writable() && !s.job())
  const placeholder = computed(() =>
    s.question()
      ? '等待你的授权'
      : s.job()
        ? s.phase() + '…'
        : s.selected()
          ? '回复…'
          : '描述一个任务…',
  )
  function submit(value: string) {
    if (!composing()) s.submit(value)
  }
  return (
    <View
      testID="composer"
      class="w-full"
      style={{
        borderRadius: radius * 2 + 4,
        backgroundColor: ink('composer-tray-bg'),
        boxShadow: [
          { x: 0, y: 0, spread: 1, color: ink('border-subtle') },
          { x: 0, y: 1, blur: 3, color: ink('border-subtle') },
        ],
      }}
    >
      {preview() ? (
        <View class="p-3.5 flex-row gap-2 items-center">
          <Icon name="shield" width={17} />
          <Text
            class="flex-1"
            style={{ fontSize: size, lineHeight: 20, color: ink('text-secondary') }}
          >
            {s.phase()}
          </Text>
          <Button
            id="reuse"
            label={s.latest() ? '带入新会话' : '新会话'}
            emphasis
            icon="create"
            disabled={s.disabled()}
            onPress={() => s.start(!!s.latest())}
          />
        </View>
      ) : (
        <View
          class="pt-[13px] px-2.5 pb-2.5 gap-1"
          style={{
            borderRadius: radius * 2 + 4,
            backgroundColor: ink('composer-bg'),
            boxShadow: [{ x: 0, y: 1, blur: 2, color: ink('border-subtle') }],
          }}
        >
          <Input
            testID="draft"
            ref={p.input}
            class="h-[55px] px-1"
            placeholder={placeholder()}
            style={{
              fontSize: size + 1,
              lineHeight: size + 9,
              color: ink('text-primary'),
              placeholderColor: ink('text-disabled'),
            }}
            multiline
            submitBehavior="submit"
            value={s.draft()}
            readonly={!s.enabled()}
            autoCorrect={false}
            onCompositionChange={(e) => composing.set(e.composing)}
            onChange={(e) => s.draft.set(e.value)}
            onSubmit={(e) => submit(e.text)}
          />
          <View class="flex-row items-center gap-1 h-7">
            <Tool id="attach" label="添加" icon="plus" onPress={() => n.show('attach')} />
            {s.selected() ? (
              <Press
                id="security"
                label="执行权限"
                class="flex-row items-center h-7 gap-1.5 px-1.5"
                onPress={() => n.show('status')}
              >
                <Icon name="shield" />
                <Text style={{ fontSize: size - 1, color: ink('text-tertiary') }}>
                  {s.agent() === 'pi' ? '只读' : 'Ask'}
                </Text>
              </Press>
            ) : null}
            <View class="flex-1" />
            <Tool id="tray" label="暂存箱" icon="tray" onPress={() => n.show('tray')} />
            {lock() ? (
              <Press
                id="current-agent"
                label="当前智能体"
                class="h-7 flex-row items-center gap-1.5 px-2"
                onPress={() => n.show('status')}
              >
                <Mark name={s.agent()} />
                <Text class="font-medium" style={{ fontSize: size, color: ink('control-on') }}>
                  {names[s.agent()]}
                </Text>
                <Icon name="down" width={13} />
              </Press>
            ) : (
              <Agents controller={s} nav={n} />
            )}
            {s.job() ? (
              <Press
                id="stop"
                label={s.stopping() ? '停止中' : '停止'}
                class="items-center justify-center w-7 h-7"
                disabled={s.stopping()}
                onPress={s.stop}
                style={{ borderRadius: 14, backgroundColor: ink('tab-active-fg') }}
                hover="text-primary"
              >
                <View class="w-2 h-2" style={{ borderRadius: 2, backgroundColor: ink('bg-app') }} />
              </Press>
            ) : (
              <Press
                id="send"
                label="发送"
                disabled={muted()}
                class="items-center justify-center w-7 h-7"
                onPress={() => submit(s.draft())}
                style={{
                  borderRadius: 14,
                  backgroundColor: ink(muted() ? 'bg-selected' : 'primary-from'),
                }}
                hover="primary-hover-from"
              >
                <Icon
                  name="up"
                  tone={muted() ? 'text-disabled' : 'primary-foreground'}
                  width={16}
                />
              </Press>
            )}
          </View>
        </View>
      )}
      {!preview() ? <Workspace controller={s} nav={n} /> : null}
      <View
        class="absolute inset-0"
        style={{
          pointerEvents: 'none',
          borderWidth: 1,
          borderColor: ink('composer-border'),
          borderRadius: radius * 2 + 4,
        }}
      />
    </View>
  )
}
