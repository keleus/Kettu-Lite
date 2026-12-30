import {
  Animated,
  colorScheme,
  computed,
  createAnimatedValue,
  effect,
  Image,
  reduceMotion,
  Scroll,
  Shader,
  signal,
  Text,
  View,
} from 'nsh'
import { currentWindow } from 'nsh/desktop'
import { greetingMoment, messages } from './generated/greeting'
import { timing, themes } from './generated/glow'
import { lightField } from './glow-shader'
import { age, Mark, Press, shortPath, single, Tool } from './Controls'
import { Composer, Notice, type ComposerProps } from './Composer'
import { ink, size } from './theme'
import type { Page } from './navigation'

function greeting(last?: number | null) {
  const moment = greetingMoment(Date.now(), last)
  if (moment === 'first') return messages.first
  if (moment === 'back') return messages.hello.back
  return messages.lines[moment][1]
}
function Recent(p: Page) {
  const s = p.controller
  const rows = computed(() =>
    s
      .rows()
      .filter((r) => !r.archived)
      .slice(0, 5),
  )
  return (
    <View class="w-full max-w-[640px]">
      {rows().length ? (
        <View testID="recent" class="mt-7 w-full">
          <Text
            class="font-medium px-2.5 h-[23px]"
            style={{ fontSize: size - 1, color: ink('text-secondary') }}
          >
            接着上次继续
          </Text>
          <Each of={rows()} key={(r) => r.id}>
            {(row) => (
              <Press
                id={'recent-' + row().id}
                label={row().title}
                disabled={s.disabled()}
                class="flex-row items-center h-[38px] px-2.5 gap-2"
                onPress={() => s.open(row())}
              >
                <Mark name={row().agent} width={16} />
                <Text
                  class="flex-1"
                  style={{ fontSize: size, ...single, color: ink('tab-active-fg') }}
                >
                  {row().title || '未命名会话'}
                </Text>
                <Text
                  style={{
                    fontSize: size - 1,
                    color: ink('text-secondary'),
                    fontVariant: ['tabular-nums'],
                  }}
                >
                  {age(row(), p.nav.now())}
                </Text>
                <Text
                  class="w-[98px]"
                  style={{
                    ...single,
                    textAlign: 'right',
                    fontSize: size - 1,
                    color: ink('text-secondary'),
                  }}
                >
                  {shortPath(row().cwd)}
                </Text>
              </Press>
            )}
          </Each>
        </View>
      ) : null}
    </View>
  )
}

export function Welcome(p: ComposerProps) {
  const s = p.controller
  const n = p.nav
  const top = computed(() => Math.max(56, n.height() * 0.22 - 8))
  const width = computed(() => Math.min(672, n.width() - (n.sidebar() ? 324 : 8) - 68))
  const line = computed(() =>
    greeting(s.status() === 'starting' ? undefined : (s.rows()[0]?.updated ?? null)),
  )
  const win = currentWindow()
  const animated = computed(() => n.glow() === 'motion' && !reduceMotion())
  const pointer = signal([0, 0, 0, 0])
  const center = computed(() => (n.width() - (n.sidebar() ? 324 : 8) - 20) / 2)
  const colors = computed(() => themes[colorScheme() === 'dark' ? 1 : 0])
  const quiet = computed(() => !!s.draft().trim())
  const level = computed(() => (quiet() ? timing.quiet : 1))
  const drift = computed(() => n.glow() === 'drift' && !reduceMotion())
  const running = computed(() => !!win.state()?.focused && !s.hidden())
  const bounds = computed(() => ({
    position: 'absolute' as const,
    pointerEvents: 'none' as const,
    width: (width() * 1800) / 640,
    height: (width() * 1200) / 640,
    left: center() - (width() * 900) / 640,
    top: top() + 137 - (width() * 600) / 640,
    objectFit: 'fill' as const,
  }))
  const fade = createAnimatedValue(0)
  const first = Animated.add(Animated.multiply(fade, -1), 1)
  const dimFirst = Animated.multiply(first, timing.quiet)
  const dimNext = Animated.multiply(fade, timing.quiet)
  effect(() => {
    if (!drift() || !running()) return
    const cycle = Animated.keyframes(fade, {
      keyframes: [0, 1, 0],
      duration: 2000 * timing.driftSeconds,
      iterations: 'infinite',
      easing: 'easeInOut',
      frameRate: 12,
    })
    cycle.start()
    return () => cycle.reset()
  })
  return (
    <View
      class="flex-1"
      onMouseMove={(e) => {
        if (animated()) pointer.set([e.position.x, e.position.y, 1, 0])
      }}
      onMouseLeave={() => {
        if (animated()) pointer.set([0, 0, 0, 0])
      }}
    >
      <Scroll
        class="flex-1"
        contentClass="items-center pl-6 pr-[34px] pb-8"
        contentStyle={{ paddingTop: top() }}
      >
        {animated() ? (
          <Shader
            testID="motion"
            source={lightField}
            frameRate={quiet() ? Math.round(timing.rate * timing.pace) : timing.rate}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              width: center() * 2 + 10,
              height: n.height(),
              pointerEvents: 'none',
            }}
            renderScale={0.22}
            paused={!running()}
            uniforms={{
              ...colors(),
              strength: colors().strength * level(),
              box: [center(), top() + 137, width() / 2, 73],
              pointer: pointer(),
              start: timing.start,
            }}
            onError={() => n.glow.set('still')}
          />
        ) : n.glow() !== 'off' ? (
          <Image
            src={'asset:/worker/glow-' + colorScheme() + '.png'}
            style={{
              ...bounds(),
              opacity: drift() ? (quiet() ? dimFirst : first) : level(),
            }}
          />
        ) : null}
        {drift() ? (
          <Image
            testID="drift"
            src={'asset:/worker/glow-' + colorScheme() + '-alt.png'}
            style={{ ...bounds(), opacity: quiet() ? dimNext : fade }}
          />
        ) : null}
        <View class="w-full max-w-[672px] items-center" testID="welcome">
          <Text
            testID="greeting"
            class="font-medium h-[34px] mb-[30px]"
            style={{ fontSize: 28, lineHeight: 34, color: ink('tab-active-fg') }}
          >
            {line()}
          </Text>
          <Composer controller={s} nav={n} input={p.input} />
          <Notice controller={s} nav={n} />
          <Recent controller={s} nav={n} />
        </View>
      </Scroll>
      <View class="absolute top-3 right-3">
        <Tool
          id="glow"
          icon="wave"
          label={n.glow() === 'off' ? '打开背景光效' : '关闭背景光效'}
          tone={n.glow() === 'off' ? 'text-disabled' : 'text-tertiary'}
          onPress={() => n.glow.update((v) => (v === 'off' ? 'drift' : 'off'))}
        />
      </View>
    </View>
  )
}
