import { colorScheme, computed, Image, Scroll, Text, View } from 'nsh'
import { fileAsset } from './generated/file-manifest'
import { Icon, Press, shortPath, single } from './Controls'
import { ink, radius, size } from './theme'
import type { Block, RecordedTool } from './text'

const icons = { read: 'read', edit: 'edit', execute: 'terminal', other: 'activity' }
function title(t: RecordedTool, compact = false) {
  const file = (compact && t.path ? shortPath(t.path) : t.path) || '文件'
  const name =
    t.kind === 'read'
      ? '读取 ' + file
      : t.kind === 'edit'
        ? (t.create ? '创建了 ' : '编辑了 ') + file
        : t.kind === 'execute'
          ? t.label || '运行命令'
          : '工具调用'
  return t.failed ? name + '（未完成）' : name
}

function summary(items: RecordedTool[]) {
  const reads = items.filter((t) => t.kind === 'read' && !t.failed)
  const list: string[] = []
  if (reads.length)
    list.push(
      '读取了 ' +
        reads
          .slice(0, 2)
          .map((t) => (t.path ? shortPath(t.path) : '文件'))
          .join('、') +
        (reads.length > 2 ? ' 及另外 ' + (reads.length - 2) + ' 个文件' : ''),
    )
  for (const item of items) {
    if (item.kind === 'read' && !item.failed) continue
    if (list.length >= 3) {
      list.push('…')
      break
    }
    const stats = (item.add ? ' +' + item.add : '') + (item.remove ? ' −' + item.remove : '')
    list.push(title(item, true) + stats)
  }
  return list.join(' · ')
}

export function Tools(p: { item: Block }) {
  const rows = computed(() => p.item.work!())
  const open = computed(() => p.item.expanded!())
  const kinds = computed(() => Array.from(new Set(rows().map((t) => t.kind))).slice(0, 3))
  const label = computed(() => summary(rows()))
  return (
    <View class="pb-2">
      <Press
        id={'tools-' + p.item.id}
        label={label()}
        class="h-7 flex-row items-center px-0.5 gap-2"
        onPress={() => p.item.expanded!.update((v) => !v)}
      >
        <Icon name={open() ? 'down' : 'next'} width={13} />
        <View class="flex-row items-center">
          <Each of={kinds()}>
            {(kind) => (
              <View
                class="h-[22px] w-[22px] justify-center items-center"
                style={{
                  borderWidth: 1,
                  borderRadius: radius,
                  borderColor: ink('border-subtle'),
                  backgroundColor: ink('bg-app'),
                }}
              >
                <Icon name={icons[kind()]} width={12} />
              </View>
            )}
          </Each>
        </View>
        <Text
          class="flex-1"
          style={{ ...single, color: ink('text-secondary'), fontSize: size - 1 }}
        >
          {label()}
        </Text>
      </Press>
      {open() ? (
        <Scroll style={{ maxHeight: 170 }}>
          <View
            class="gap-1 ml-2 my-1.5 pl-4"
            style={{ borderLeftWidth: 1, borderColor: ink('border-default') }}
            selectable
          >
            <Each of={rows()}>
              {(row) => (
                <View class="flex-row gap-2">
                  <Icon name={icons[row().kind]} width={14} />
                  <Text
                    class="flex-1"
                    style={{
                      fontSize: size - 1,
                      lineHeight: 17,
                      color: ink(row().failed ? 'danger' : 'text-secondary'),
                    }}
                  >
                    {title(row())}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      ) : null}
    </View>
  )
}

function Stats(p: { items: RecordedTool[]; columns?: boolean }) {
  const plus = computed(() => p.items.reduce((a, t) => a + (t.add ?? 0), 0))
  const minus = computed(() => p.items.reduce((a, t) => a + (t.remove ?? 0), 0))
  return (
    <View class="flex-row items-center gap-1.5">
      {plus() ? (
        <Text class="font-mono" style={{ fontSize: size - 2, color: ink('success') }}>
          {'+' + plus()}
        </Text>
      ) : null}
      {minus() || p.columns ? (
        <Text
          class="font-mono"
          style={{
            fontSize: size - 2,
            color: ink('danger'),
            minWidth: p.columns ? 27 : undefined,
            textAlign: 'right',
          }}
        >
          {minus() ? '−' + minus() : ''}
        </Text>
      ) : null}
    </View>
  )
}
function byFile(work: RecordedTool[]) {
  const grouped = new Map<string, RecordedTool[]>()
  for (const tool of work) {
    const list = grouped.get(tool.path) ?? []
    list.push(tool)
    grouped.set(tool.path, list)
  }
  return Array.from(grouped, ([path, items]) => ({
    path,
    cut: Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1,
    items,
    lines: items.reduce((count, t) => count + (t.add ?? 0) + (t.remove ?? 0), 0),
    available: items.some((t) => t.patch),
  })).sort((a, b) => b.lines - a.lines)
}

export function Changes(p: { item: Block }) {
  const open = computed(() => p.item.expanded!())
  const selected = computed(() => p.item.file!())
  const work = computed(() => p.item.work!())
  const files = computed(() => byFile(work()))
  const current = computed(() => files().find((f) => f.path === selected()))
  const first = computed(() => files().find((v) => v.available))
  const id = computed(() => 'changes-' + p.item.id)
  const label = computed(() => files().length + ' 个文件有改动')
  function toggle(path: string) {
    p.item.file!.update((prev) => (prev === path ? '' : path))
    p.item.expanded!.set(true)
  }
  return (
    <View
      class="px-2 pt-1 pb-2 mt-2 mb-4"
      style={{ backgroundColor: ink('bg-code-block'), borderRadius: radius + 4 }}
    >
      <View class="flex-row items-center h-[34px]">
        <Press
          id={id()}
          label={label()}
          class="h-8 flex-row items-center gap-2 pl-1.5 flex-1"
          onPress={() => p.item.expanded!.update((v) => !v)}
        >
          <Icon name={open() ? 'down' : 'next'} width={13} />
          <Text class="font-medium" style={{ color: ink('tab-active-fg'), fontSize: size }}>
            {label()}
          </Text>
          <Stats items={work()} />
        </Press>
        {first() ? (
          <Press
            id={'show-' + id()}
            label="查看对比"
            class="h-7 px-2 justify-center"
            onPress={() => toggle(current()?.path ?? first()!.path)}
          >
            <Text style={{ fontSize: size - 1, color: ink('text-secondary') }}>
              {current() && open() ? '收起对比' : '查看对比'}
            </Text>
          </Press>
        ) : null}
      </View>
      {open() ? (
        <View>
          <Scroll style={{ maxHeight: 180 }}>
            <Each of={files()} key={(f) => f.path}>
              {(file) => (
                <Press
                  id={id() + '-' + file().path}
                  label={file().path}
                  class="flex-row items-center gap-2 h-[30px] px-1.5"
                  active={file().path === selected()}
                  disabled={!file().available}
                  onPress={() => toggle(file().path)}
                >
                  <Image src={fileAsset(file().path, colorScheme() !== 'dark')} class="w-4 h-4" />
                  <Text
                    class="flex-1"
                    style={{ ...single, color: ink('text-primary'), fontSize: size - 0.5 }}
                  >
                    <Text style={{ color: ink('text-tertiary') }}>
                      {file().path.slice(0, file().cut)}
                    </Text>
                    {file().path.slice(file().cut)}
                  </Text>
                  <Stats items={file().items} columns />
                </Press>
              )}
            </Each>
          </Scroll>
          {current() ? (
            <Scroll
              style={{ maxHeight: 192, backgroundColor: ink('bg-surface'), borderRadius: radius }}
            >
              <View class="p-2 gap-1" selectable>
                <Text style={{ fontSize: size - 1, color: ink('text-tertiary') }}>
                  {'代理报告的差异 · ' + current()!.path}
                </Text>
                <Each of={current()!.items}>
                  {(item) => (
                    <Text
                      class="font-mono"
                      style={{ color: ink('text-primary'), fontSize: size - 1, lineHeight: 18 }}
                    >
                      {item().patch || '没有可显示的差异'}
                    </Text>
                  )}
                </Each>
              </View>
            </Scroll>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}
