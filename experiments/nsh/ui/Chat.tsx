import { computed, effect, signal, List, Scroll, Text, View, type ListRef } from 'nsh'
import { TextView } from 'nsh/base'
import { Button, Icon, Mark, Press } from './Controls'
import { Composer, Notice, type ComposerProps } from './Composer'
import { ink, radius, size } from './theme'
import { clamp } from './generated/clamp'
import { QuestionText } from './generated/question-text'
import { names, type Block } from './text'
import type { Controller, Question } from './session'
import { Welcome } from './Welcome'
import { Changes, Tools } from './Work'

function Bubble(p: { item: Block }) {
  const role = computed(() => p.item.role)
  const expanded = computed(() => p.item.expanded?.() ?? false)
  const natural = signal({ id: '', height: 0 })
  const limit = computed(() => (role() === 'quote' ? clamp.lines * (size + 9) : clamp.height))
  const preview = computed(() => {
    const raw = p.item.text()
    if (expanded() || raw.length <= 2048) return raw
    // Avoid shaping an entire paste to decide whether to show a disclosure.
    return raw.slice(0, 2048).replace(/[\uD800-\uDBFF]$/, '')
  })
  const more = computed(
    () =>
      expanded() ||
      preview().length < p.item.text().length ||
      (natural().id === p.item.id && natural().height > limit()),
  )
  return (
    <View
      class="self-end px-3.5 py-2 mt-8"
      style={{
        maxWidth: '88%',
        borderRadius: radius * 2,
        backgroundColor: ink(role() === 'code' ? 'bg-code-block' : 'composer-tray-bg'),
      }}
    >
      <View style={{ maxHeight: expanded() ? undefined : limit(), overflow: 'hidden' }}>
        <View
          selectable
          style={{ flexShrink: 0 }}
          onLayout={(e) => {
            const height = e.bounds.size.height
            if (natural().id !== p.item.id || natural().height !== height)
              natural.set({ id: p.item.id, height })
          }}
        >
          {role() === 'user' ? (
            <QuestionText className="text-[14px] leading-[22px]" text={preview()} />
          ) : (
            <Text class="text-[14px] leading-[22px]" style={{ color: ink('text-secondary') }}>
              {preview()}
            </Text>
          )}
        </View>
      </View>
      {more() ? (
        <Press
          id={'fold-' + p.item.id}
          label={expanded() ? clamp.less : clamp.more}
          class="self-start flex-row items-center h-6 px-1 mt-1 gap-1"
          onPress={() => p.item.expanded?.update((v) => !v)}
        >
          <Text style={{ color: ink('text-secondary'), fontSize: size - 1 }}>
            {expanded() ? clamp.less : clamp.more}
          </Text>
          <Icon name={expanded() ? 'up' : 'down'} width={12} />
        </Press>
      ) : null}
    </View>
  )
}

function Message(p: { item: Block }) {
  const role = computed(() => p.item.role)
  return (
    <View>
      {role() === 'user' || role() === 'quote' || role() === 'code' ? (
        <Bubble item={p.item} />
      ) : role() === 'tool' ? (
        <Tools item={p.item} />
      ) : role() === 'changes' ? (
        <Changes item={p.item} />
      ) : role() === 'author' ? (
        <View class="h-[50px]" />
      ) : role() === 'agent' ? (
        <View class="pb-3">
          <TextView
            markdown={p.item.text()}
            options={{ streaming: true, html: false, images: false, links: false, mdx: false }}
            links="report"
            selectable
            styles={{
              root: { color: ink('text-primary'), fontSize: size + 1, lineHeight: size + 11 },
              code: {
                color: ink('code-inline'),
                backgroundColor: ink('bg-code-inline'),
                fontSize: size - 1,
              },
              codeBlock: { backgroundColor: ink('bg-code-block') },
              table: { alignSelf: 'flex-start', maxWidth: '100%' },
              tableGrid: { borderWidth: 0 },
              tableCell: {
                paddingLeft: 0,
                paddingRight: 18,
                paddingVertical: 8,
                borderWidth: 0,
                borderBottomWidth: 1,
                borderColor: ink('border-subtle'),
                fontSize: size,
              },
              tableHead: { backgroundColor: ink('bg-app') },
              tableHeaderCell: {
                color: ink('text-tertiary'),
                fontSize: size - 1,
                paddingVertical: 5,
              },
            }}
          />
        </View>
      ) : (
        <View class="flex-row gap-2 items-center my-2">
          <Icon name="activity" tone="text-tertiary" width={14} />
          <Text
            class="flex-1"
            style={{ fontSize: size, color: ink('text-tertiary'), lineHeight: 21 }}
          >
            {p.item.text()}
          </Text>
        </View>
      )}
    </View>
  )
}

function Approval(p: { controller: Controller; question: Question }) {
  // Each prompt is keyed by token; a withdrawn button cannot approve its successor.
  const { token, command, reason, cwd, allow } = p.question
  const s = p.controller
  return (
    <View
      testID="approval"
      style={{
        backgroundColor: ink('bg-app'),
        borderWidth: 1,
        borderColor: ink('border-default'),
        borderRadius: radius * 2,
      }}
    >
      <View class="p-3.5 flex-row gap-2.5">
        <View class="pt-2.5">
          <Mark name={s.agent()} />
        </View>
        <View class="flex-1 gap-1">
          <Text class="font-medium" style={{ fontSize: size, color: ink('tab-active-fg') }}>
            {names[s.agent()] +
              (s.agent() === 'codex'
                ? ' 想在只读沙箱外运行命令'
                : s.agent() === 'demo'
                  ? ' 想要运行命令（模拟）'
                  : ' 请求权限')}
          </Text>
          <Scroll style={{ maxHeight: 124 }}>
            <View selectable class="gap-1.5">
              <View class="flex-row gap-1.5">
                <Icon name="terminal" width={13} />
                <Text
                  class="font-mono flex-1"
                  style={{ fontSize: size - 1, lineHeight: 18, color: ink('tab-active-fg') }}
                >
                  {command || '无法核实命令，只能拒绝。'}
                </Text>
              </View>
              {reason ? (
                <View
                  class="pl-2.5 ml-3"
                  style={{ borderLeftWidth: 2, borderColor: ink('border-subtle') }}
                >
                  <Text style={{ fontSize: size - 1, lineHeight: 18, color: ink('text-primary') }}>
                    {reason}
                  </Text>
                </View>
              ) : null}
              {cwd && s.agent() !== 'demo' ? (
                <View class="flex-row gap-1.5">
                  <Icon name="folder" width={13} />
                  <Text
                    class="flex-1"
                    style={{ fontSize: size - 1, lineHeight: 18, color: ink('text-secondary') }}
                  >
                    {cwd}
                  </Text>
                </View>
              ) : null}
            </View>
          </Scroll>
        </View>
      </View>
      <View
        class="flex-row items-center justify-end gap-2 h-12 px-3"
        style={{ borderTopWidth: 1, borderColor: ink('border-subtle') }}
      >
        <Button
          id="reject"
          label="拒绝"
          shortcut="Esc"
          warn
          icon="close"
          onPress={() => s.choose(token, false)}
        />
        {allow ? (
          <Button
            id="allow"
            label="允许一次"
            emphasis
            icon="check"
            onPress={() => s.choose(token, true)}
          />
        ) : null}
      </View>
    </View>
  )
}
function Tail(p: { controller: Controller }) {
  const s = p.controller
  const elapsed = signal(0)
  effect(() => {
    if (!s.job() || s.hidden()) return
    const start = s.startedAt()
    const tick = () => elapsed.set(Math.floor((Date.now() - start) / 1000))
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  })
  return (
    <View class="pb-6">
      <Each of={s.questions().slice(0, 1)} key={(q) => q.token}>
        {(q) => <Approval controller={s} question={q()} />}
      </Each>
      {s.job() ? (
        <View class="flex-row gap-2 items-center h-[48px]">
          <View
            class="rounded-full w-3.5 h-3.5 items-center justify-center"
            style={{ backgroundColor: ink('bg-code-inline') }}
          >
            <View class="rounded-full w-2 h-2" style={{ backgroundColor: ink('attention-dot') }} />
          </View>
          <Text style={{ fontSize: size, color: ink('text-tertiary') }}>
            {(elapsed() > 0 ? elapsed() + ' 秒  ·  ' : '') +
              (s.question() ? '等待你的授权' : s.phase() + '…')}
          </Text>
        </View>
      ) : (
        <View class="h-12" />
      )}
    </View>
  )
}
export function Thread(p: ComposerProps & { list: (node: ListRef) => void }) {
  const s = p.controller
  // Track identity and emptiness only. Branching on raw length recreates
  // native scrolling surfaces on every append during a streaming response.
  const identity = computed(() => s.selected()?.id)
  const hasItems = computed(() => s.blocks().length > 0)
  const estimate = computed(() =>
    s.blocks().some((b) => b.role === 'agent' && b.text().length >= 800) ? 900 : 122,
  )
  return (
    <View class="flex-1">
      {!identity() ? (
        <Welcome controller={s} nav={p.nav} input={p.input} />
      ) : (
        <View class="flex-1 items-center pl-6 pr-[34px] pb-6">
          <View class="w-full flex-1 max-w-[728px]">
            {s.before() ? (
              <View class="items-center pt-1">
                <Button
                  id="older"
                  label={s.fetching() ? '加载中…' : '加载更早消息'}
                  icon="expand"
                  onPress={s.page}
                  disabled={s.disabled()}
                />
              </View>
            ) : null}
            {hasItems() ? (
              <List
                ref={p.list}
                testID="thread"
                class="flex-1"
                each={s.blocks()}
                estimatedItemSize={estimate()}
                keyExtractor={(b) => b.id}
                footer={() => <Tail controller={s} />}
                initialScrollAtEnd
                maintainVisibleContentPosition={{
                  autoscrollToBottomThreshold: 48,
                  animated: false,
                }}
              >
                {(item) => <Message item={item()} />}
              </List>
            ) : (
              <View class="flex-1 items-center justify-center gap-2">
                <Icon name="chat" width={26} tone="text-tertiary" />
                <Text style={{ color: ink('text-tertiary'), fontSize: size }}>
                  {s.fetching() ? '正在读取消息…' : '没有可显示的消息'}
                </Text>
              </View>
            )}
            <Notice controller={s} nav={p.nav} />
            <Composer controller={s} nav={p.nav} input={p.input} />
          </View>
        </View>
      )}
    </View>
  )
}
