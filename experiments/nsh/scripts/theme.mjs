// Resolve the native experiment's subset directly from the desktop design tokens.
import { readFile, writeFile, mkdir, copyFile, rm, cp } from 'node:fs/promises'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { URL } from 'node:url'
import * as symbols from '@hugeicons/core-free-icons'
import { glow } from './glow.mjs'
import { fileIcons } from './file-icons.mjs'

const icons = {
  create: 'PencilEdit02',
  sidebar: 'SidebarLeft',
  pane: 'SidebarRight',
  previous: 'ArrowLeft01',
  next: 'ArrowRight01',
  pin: 'Pin',
  unpin: 'PinOff',
  activity: 'Activity01',
  sessions: 'MessageMultiple01',
  overview: 'Kanban',
  routine: 'TimeSchedule',
  usage: 'PieChart',
  remote: 'ComputerPhoneSync',
  user: 'User',
  settings: 'Settings01',
  more: 'MoreHorizontal',
  plus: 'Add01',
  board: 'DashboardSquare02',
  question: 'BubbleChatQuestion',
  tray: 'Archive02',
  message: 'Message01',
  flow: 'Flow',
  wave: 'ApproximatelyEqual',
  check: 'Tick02',
  terminal: 'CommandLine',
  read: 'File01',
  edit: 'FileEdit',
  expand: 'ArrowUp01',
  search: 'Search01',
  dark: 'Moon02',
  light: 'Sun03',
  refresh: 'Refresh',
  up: 'ArrowUp02',
  down: 'ArrowDown01',
  shield: 'Shield01',
  chat: 'BubbleChat',
  assistant: 'AiChat02',
  branch: 'GitBranch',
  close: 'Cancel01',
}
function svg(name) {
  const paths = symbols[name + 'Icon'].map(([tag, attrs]) => {
    const props = Object.entries(attrs)
      .filter(([key]) => key !== 'key')
      .map(
        ([key, value]) =>
          key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()) +
          '="' +
          (key === 'strokeWidth' ? 1.9 : value) +
          '"',
      )
    return '<' + tag + ' ' + props.join(' ') + '/>'
  })
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" xmlns="http://www.w3.org/2000/svg" fill="none">' +
    paths.join('') +
    '</svg>'
  )
}
const art = Object.fromEntries(Object.entries(icons).map(([key, value]) => [key, svg(value)]))

const styles = new URL('../../../src/renderer/src/styles/', import.meta.url)
const tokens = await readFile(new URL('tokens.css', styles), 'utf8')
const theme = await readFile(new URL('theme.css', styles), 'utf8')
const names = [
  'bg-app',
  'bg-sidebar',
  'bg-subtle',
  'bg-raised',
  'bg-surface',
  'composer-bg',
  'composer-tray-bg',
  'tab-active-fg',
  'control-on',
  'primary-foreground',
  'bg-code-block',
  'text-primary',
  'text-secondary',
  'text-tertiary',
  'text-disabled',
  'canvas',
  'focus',
  'send',
  'attention-dot',
  'code-inline',
  'ansi-green',
  'success',
  'button-destructive-bg',
  'status-dot-live',
  'danger',
]
const pairs = names.map((name) => {
  const values = [...tokens.matchAll(new RegExp('--' + name + ': #([a-f0-9]{6});', 'gi'))]
  if (!values.length) throw new Error('Unresolved desktop token ' + name)
  return [name, [values[0][1], values.at(-1)[1]]]
})
for (const name of [
  'border-default',
  'border-subtle',
  'border-strong',
  'bg-hover',
  'bg-code-inline',
  'bg-selected',
  'composer-border',
  'sidebar-item-fg',
  'sidebar-group-fg',
  'tab-track-bg',
  'primary-from',
  'primary-hover-from',
]) {
  const rgb = [
    ...tokens.matchAll(
      new RegExp('--' + name + ': rgb[(](\\d+) (\\d+) (\\d+) / ([\\d.]+)%[)];', 'gi'),
    ),
  ]
  const rgba = (match) =>
    match
      .slice(1)
      .map((v, i) =>
        Math.round(i === 3 ? Number(v) * 2.55 : Number(v))
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  if (rgb.length < 2) throw new Error('Missing color pair ' + name)
  pairs.push([name, [rgba(rgb[0]), rgba(rgb.at(-1))]])
}
const size = (name) => Number(theme.match(new RegExp('--' + name + ': (\\d+)'))?.[1])
const radius = size('radius')
const ui = size('ui-px')
if (!radius || !ui) throw new Error('Missing theme dimensions')
const worker = new URL('../ui/worker/', import.meta.url)
const data = new URL('../ui/generated/', import.meta.url)
const root = new URL('../../../', import.meta.url)
const client = new URL('src/renderer/src/', root)
await rm(worker, { recursive: true, force: true })
await cp(new URL('../out/worker/', import.meta.url), worker, { recursive: true })
await mkdir(data, { recursive: true })
await mkdir(new URL('icons/', worker), { recursive: true })
const colors = Object.fromEntries(pairs.map(([key, values]) => [key, values.map((v) => '#' + v)]))
const code =
  'export const colors = ' +
  JSON.stringify(colors) +
  ' as const\nexport const radius = ' +
  radius +
  '\nexport const size = ' +
  ui +
  '\n'
await writeFile(new URL('palette.ts', data), code)
for (const [key, value] of Object.entries(art)) {
  await writeFile(
    new URL('icons/' + key + '.svg', worker),
    value.replaceAll('currentColor', 'black'),
  )
}
await copyFile(new URL('resources/app-icons/origami-warm.png', root), new URL('logo.png', worker))
await glow(root, worker, colors)
await fileIcons(root, data, worker)
const system = await readFile(new URL('components/system-logo.tsx', client), 'utf8')
const files = await readFile(new URL('features/files/files-icon.ts', client), 'utf8')
const apple = system.match(/apple: \{\s+viewBox: PADDED,\s+d: '([^']+)'/s)
const project = await readFile(new URL('features/shell/project-icon.tsx', client), 'utf8')
const paths = [...project.matchAll(/const FOLDER_(TAB|BODY)_PATH =\s*'([^']+)'/g)]
const badge = project.match(/REPO_BRANCH_TRANSFORM = '([^']+)'/)
if (!apple || !badge || paths.length !== 2) throw new Error('Review project and system marks')
function mark(name, body, viewBox = '0 0 24 24') {
  return writeFile(
    new URL('icons/' + name + '.svg', worker),
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="' +
      viewBox +
      '">' +
      body +
      '</svg>',
  )
}
await mark('apple', '<path d="' + apple[1] + '"/>', system.match(/PADDED = '([^']+)'/)[1])
await mark(
  'folder',
  '<path fill="none" stroke="black" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="' +
    files.match(/d: '([^']+)'/)[1] +
    '"/>',
)
const folder = paths
  .map(([, k, d]) => {
    const color = tokens.match(
      new RegExp('--project-folder-' + k.toLowerCase() + ': (#[a-f0-9]{6});', 'i'),
    )[1]
    return '<path d="' + d + '" fill="' + color + '"/>'
  })
  .join('')
await mark('project', folder)
const branch = art.branch
  .match(/<svg[^>]*>(.*)<\/svg>/)[1]
  .replaceAll('currentColor', colors.canvas[0])
  .replaceAll('stroke-width="1.9"', 'stroke-width="2.35"')
await mark('repo', folder + '<g fill="none" transform="' + badge[1] + '">' + branch + '</g>')
await mark(
  'demo',
  '<rect x="4" y="4" width="16" height="16" rx="4" fill="none" stroke="black" stroke-width="2" stroke-dasharray="3 3"/>',
)

const greeting = await readFile(new URL('features/session/new-session/greeting.ts', client), 'utf8')
const period = greeting.slice(
  greeting.indexOf('export type GreetingPeriod'),
  greeting.indexOf('/**\n * When the user last started'),
)
if (!period.includes('function greetingMoment') || period.includes('SessionSummary'))
  throw new Error('Review greeting adapter')
const strings = JSON.parse(
  await readFile(new URL('src/shared/locales/zh-CN/session.json', root), 'utf8'),
).newSession.greeting
await writeFile(
  new URL('greeting.ts', data),
  period + '\nexport const messages = ' + JSON.stringify(strings) + ' as const\n',
)

// Render two existing React TSX marks only at build time. The app loads plain SVG.
for (const agent of ['codex', 'pi']) {
  const src = await readFile(new URL('components/agents/marks/' + agent + '.tsx', client), 'utf8')
  const { outputText } = ts.transpileModule(src, {
    fileName: agent + '.tsx',
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  const mod = new URL('../out/' + agent + '-mark.mjs', import.meta.url)
  await writeFile(mod, outputText)
  const { Body, viewBox } = await import(mod.href)
  const svgText = renderToStaticMarkup(
    createElement(
      'svg',
      { viewBox, width: 24, height: 24, xmlns: 'http://www.w3.org/2000/svg' },
      createElement(Body, { mono: false }),
    ),
  )
  const filled = svgText.replace(/var\((--brand-[\w-]+)\)/g, (_, k) => {
    const color = tokens.match(new RegExp(k + ': (#[a-f0-9]{6});', 'i'))?.[1]
    if (!color) throw new Error('Missing mark color ' + k)
    return color
  })
  await writeFile(new URL('icons/' + agent + '.svg', worker), filled)
}
for (const file of [
  'src/shared/thread-items.ts',
  'src/shared/sidebar-activity-time.ts',
  'src/renderer/src/features/session/entries/sent-text-segments.ts',
]) {
  await copyFile(new URL(file, root), new URL(file.split('/').at(-1), data))
}
const chunks = await readFile(new URL('features/session/markdown/chunks.ts', client), 'utf8')
const original = "from 'streamdown'"
if (!chunks.includes(original)) throw new Error('Markdown splitter import changed')
await writeFile(new URL('chunks.ts', data), chunks.replace(original, "from '../blocks'"))

const user = await readFile(new URL('features/session/entries/user-content.tsx', client), 'utf8')
const sent = await readFile(new URL('features/session/entries/sent-text.tsx', client), 'utf8')
const height = Number(user.match(/const COLLAPSED_HEIGHT = (\d+)/)?.[1])
const lines = Number(sent.match(/const QUOTE_CLAMP_LINES = (\d+)/)?.[1])
const labels = JSON.parse(
  await readFile(new URL('src/shared/locales/zh-CN/session.json', root), 'utf8'),
).clamp
if (!height || !lines || !labels.more || !labels.less) throw new Error('Review message disclosures')
await writeFile(
  new URL('clamp.ts', data),
  'export const clamp = ' + JSON.stringify({ height, lines, ...labels }) + ' as const\n',
)

// A deliberately narrow TSX translation. Refuse to silently drop new DOM behavior.
const raw = await readFile(new URL('features/session/entries/question-text.tsx', client), 'utf8')
const element =
  /<div data-selectable="" className=\{cn\('ks-question-text', className\)\} dir="auto">\s*\{text\}\s*<\/div>/
if (!element.test(raw)) throw new Error('QuestionText has changed, review the native adapter')
const mapped = raw
  .replace(
    "import { cn } from '@renderer/lib/utils'",
    "import { Text } from 'nsh'\nimport { ink } from '../theme'",
  )
  .replace('QuestionText({ text, className }:', 'QuestionText(props:')
  .replace(
    element,
    '<Text class={props.className} style={{color:ink(/^\\/[a-z][\\w-]*$/i.test(props.text)?"control-on":"text-primary"),writingDirection:"auto"}}>{props.text}</Text>',
  )
await writeFile(new URL('question-text.tsx', data), mapped)
