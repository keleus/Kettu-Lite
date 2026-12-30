import { computed, Image, Text, View, type JSX, type ViewStyle } from 'nsh'
import { ink, radius, size, type Token } from './theme'
import { names, providerFor } from './text'
import { formatCompactAgo, shouldShowSessionRowTime } from './generated/sidebar-activity-time'
import type { Row } from './session'

const brand = new Set(['codex', 'pi', 'project', 'repo'])
export function Icon(p: { name: string; width?: number; tone?: Token }) {
  return (
    <Image
      src={'asset:/worker/icons/' + p.name + '.svg'}
      style={{
        width: p.width ?? 16,
        height: p.width ?? 16,
        tintColor: brand.has(p.name) ? undefined : ink(p.tone ?? 'text-tertiary'),
        pointerEvents: 'none',
      }}
    />
  )
}
export function Mark(p: { name: string; width?: number }) {
  const kind = computed(() => providerFor(p.name))
  return (
    <Icon
      name={
        kind() === 'codex'
          ? 'codex'
          : kind() === 'pi'
            ? 'pi'
            : kind() === 'demo'
              ? 'demo'
              : 'assistant'
      }
      tone="text-primary"
      width={p.width}
    />
  )
}
export function shortPath(path: string) {
  return path.split('/').filter(Boolean).at(-1) || path || '无项目'
}
export function providerName(label: string) {
  const kind = providerFor(label)
  return kind ? names[kind] : label || '其他智能体'
}
export function age(row: Row, now: number) {
  return shouldShowSessionRowTime({
    enabled: true,
    away: false,
    hasIndicator: false,
    updatedAt: row.updated,
  })
    ? formatCompactAgo(row.updated, now, '刚刚')
    : ''
}
export const single = { numberOfLines: 1, textOverflow: 'ellipsis' } as const
export function surface(): ViewStyle {
  return {
    backgroundColor: ink('bg-surface'),
    borderRadius: radius * 2,
    borderWidth: 1,
    borderColor: ink('border-default'),
    boxShadow: [{ x: 0, y: 4, blur: 18, color: ink('border-default') }],
  }
}
interface Action {
  id: string
  label: string
  disabled?: boolean
  active?: boolean
  onPress?: () => void
}
interface PressProps extends Action {
  children?: JSX.Element
  class?: string
  style?: ViewStyle
  hint?: boolean
  hover?: Token
}
export function Press(p: PressProps) {
  function activate() {
    if (!p.disabled) p.onPress?.()
  }
  return (
    <View
      role="button"
      testID={p.id}
      accessibilityLabel={p.label}
      focusable={!p.disabled}
      disabled={p.disabled}
      class={p.class}
      style={{
        borderRadius: radius + 2,
        backgroundColor: p.active ? ink('bg-selected') : undefined,
        cursor: p.disabled ? 'default' : 'pointer',
        ...p.style,
      }}
      hoverStyle={p.disabled || p.active ? {} : { backgroundColor: ink(p.hover ?? 'bg-hover') }}
      activeStyle={{ opacity: 0.68 }}
      focusStyle={{ outlineWidth: 1, outlineColor: ink('focus') }}
      tooltip={
        p.hint ? (
          <View
            class="px-2 py-1"
            style={{ borderRadius: radius, backgroundColor: ink('tab-active-fg'), maxWidth: 360 }}
          >
            <Text style={{ fontSize: size - 1, lineHeight: 17, color: ink('bg-app') }}>
              {p.label}
            </Text>
          </View>
        ) : undefined
      }
      onPress={activate}
      onKeyDown={(e) => {
        if (!e.isComposing && !e.repeat && (e.key === 'Enter' || e.key === ' ')) activate()
      }}
    >
      {p.children}
    </View>
  )
}
interface ToolProps extends Action {
  icon: string
  extent?: number
  width?: number
  tone?: Token
}
export function Tool(p: ToolProps) {
  return (
    <Press
      id={p.id}
      label={p.label}
      disabled={p.disabled}
      active={p.active}
      hint
      onPress={() => p.onPress?.()}
      class="items-center justify-center"
      style={{
        width: p.extent ?? 28,
        height: p.extent ?? 28,
        borderRadius: (p.extent ?? 28) > 30 ? radius + 4 : radius + 2,
      }}
    >
      <Icon
        name={p.icon}
        tone={
          p.tone ?? (p.disabled ? 'text-disabled' : p.active ? 'tab-active-fg' : 'text-tertiary')
        }
        width={p.width ?? 16}
      />
    </Press>
  )
}
interface TextAction extends Action {
  icon?: string
  emphasis?: boolean
  warn?: boolean
  shortcut?: string
}
export function Button(p: TextAction) {
  const fg = computed<Token>(() =>
    p.disabled
      ? 'text-disabled'
      : p.warn
        ? 'danger'
        : p.emphasis
          ? 'primary-foreground'
          : 'text-primary',
  )
  return (
    <Press
      id={p.id}
      label={p.label}
      disabled={p.disabled}
      active={p.active}
      onPress={() => p.onPress?.()}
      class="h-[30px] flex-row gap-1.5 px-2.5 items-center justify-center"
      hover={p.emphasis ? 'primary-hover-from' : 'bg-hover'}
      style={p.emphasis ? { backgroundColor: ink('primary-from') } : undefined}
    >
      {p.icon ? <Icon name={p.icon} tone={fg()} width={14} /> : null}
      <Text class="font-medium" style={{ fontSize: size, color: ink(fg()) }}>
        {p.label}
      </Text>
      {p.shortcut ? (
        <View
          class="h-[18px] min-w-[18px] px-1 items-center justify-center"
          style={{ borderRadius: radius - 2, backgroundColor: ink('bg-selected') }}
        >
          <Text style={{ fontSize: size - 3, color: ink('text-tertiary') }}>{p.shortcut}</Text>
        </View>
      ) : null}
    </Press>
  )
}
