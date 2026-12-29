import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { cn } from 'cn/vite'
import { asciiSources } from './tools/build/ascii-source'
import { csstreeInlineData } from './tools/build/csstree-inline-data'
import { desktopWebManifest } from './tools/build/desktop-web-manifest'
import { liteHostEntries } from './tools/build/lite-components'
import { noCircularChunks } from './tools/build/no-circular-chunks'
import { omitArtifactOffice } from './tools/build/omit-artifact-office'
import { pageRuntime } from './tools/build/page-runtime'
import { pdfjsData } from './tools/build/pdfjs-data'
import { pluginFrame, sandboxShim } from './tools/build/sandbox-shim'
import { shikiSubset } from './tools/build/shiki-subset'
import { ssh2PureJs } from './tools/build/ssh2-pure-js'
import { startupGroup } from './tools/build/startup-groups'
import { iconSet } from './tools/build/icon-set'
import { themeIcons } from './tools/build/theme-icons'
import { thirdPartyNotices } from './tools/build/third-party-notices'

const { version } = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string }

// A throwaway macOS HOME has no login keychain. Pass the switch before Electron initializes
// its storage, even when a queued test runner starts electron-vite with its own arguments.
if (
  process.platform === 'darwin' &&
  process.env.NODE_ENV_ELECTRON_VITE === 'development' &&
  (process.env.KETTU_UI_TEST === 'background' || process.env.KETTU_UI_TEST === 'foreground') &&
  process.env.KETTU_USER_DATA?.trim()
) {
  const args: string[] = JSON.parse(process.env.ELECTRON_CLI_ARGS || '[]')
  if (!args.includes('--use-mock-keychain'))
    process.env.ELECTRON_CLI_ARGS = JSON.stringify([...args, '--use-mock-keychain'])
}

const sharedAlias = { '@shared': resolve('src/shared') }
const notices = thirdPartyNotices(resolve('.'))
const runtime = (): ReturnType<typeof pageRuntime> =>
  pageRuntime(resolve('src/shared/artifact-runtime/runtime.ts'))

const normalizeId = (id: string): string => id.split('?')[0]!.replaceAll('\\', '/')

// Icons shared with the standalone tray entry stay outside the main window's
// vendor-icons chunk so lightweight windows never preload the full app icon set. They include those
// a plugin may name for its tile.
const LIGHTWEIGHT_ENTRY_ICONS = new Set([
  'Alert02Icon',
  'AlignBoxTopCenterIcon',
  'ArrowReloadHorizontalIcon',
  'ArrowRight01Icon',
  'ArrowTurnBackwardIcon',
  'ArrowUpRight01Icon',
  'Bug01Icon',
  'Calendar01Icon',
  'Cancel01Icon',
  'ChartLineData01Icon',
  'Clock01Icon',
  'CodeIcon',
  'Coffee01Icon',
  'Coins01Icon',
  'Comment01Icon',
  'ComputerIcon',
  'ComputerPhoneSyncIcon',
  'Cursor02Icon',
  'DarkModeIcon',
  'DatabaseIcon',
  'Delete02Icon',
  'File01Icon',
  'Flag01Icon',
  'Folder01Icon',
  'GitBranchIcon',
  'GitPullRequestIcon',
  'GlobeIcon',
  'InformationCircleIcon',
  'Key01Icon',
  'Link01Icon',
  'ListViewIcon',
  'LockIcon',
  'Mail01Icon',
  'MinusSignIcon',
  'Moon02Icon',
  'Notification01Icon',
  'PencilEdit02Icon',
  'PieChartIcon',
  'PlayIcon',
  'PlusSignIcon',
  'PuzzleIcon',
  'RefreshIcon',
  'RocketIcon',
  'Search01Icon',
  'Settings01Icon',
  'SlidersHorizontalIcon',
  'SparklesIcon',
  'StackStarIcon',
  'StarIcon',
  'StopCircleIcon',
  'Store01Icon',
  'Sun03Icon',
  'Tag01Icon',
  'Tick02Icon',
  'TimeScheduleIcon',
  'UserIcon',
  'VolumeHighIcon',
  'VolumeOffIcon',
  'Wrench01Icon',
])

const INDEX_CORE_PRELOAD_RE =
  /^assets\/(?:vendor-|theme-shared-|control-shared-|tray-shared-|startup-|rolldown-runtime-|preload-helper-)/

function isMainVendorIcon(id: string): boolean {
  const path = normalizeId(id)
  const marker = '/@hugeicons/core-free-icons/dist/esm/'
  const idx = path.indexOf(marker)
  if (idx < 0 || !path.endsWith('.js')) return false
  const name = path.slice(idx + marker.length, -3)
  return !LIGHTWEIGHT_ENTRY_ICONS.has(name)
}

// Only a theme with templates uses these; every page reads the theme format, which names them.
const PURE_MODULES = [{ test: /[\\/]src[\\/]shared[\\/]theme-components[\\/]/, sideEffects: false }]

const PAGES = {
  index: resolve('src/renderer/index.html'),
  tray: resolve('src/renderer/tray.html'),
  web: resolve('src/renderer/web/index.html'),
}

export default defineConfig({
  main: {
    resolve: { alias: sharedAlias },
    plugins: [
      liteHostEntries(),
      omitArtifactOffice(),
      ssh2PureJs(),
      csstreeInlineData(),
      notices(),
      runtime(),
      asciiSources(),
    ],
    build: {
      minify: true,
      rolldownOptions: {
        input: {
          index: resolve('src/main/boot.ts'),
          // The app itself, which boot.ts loads by this name.
          app: resolve('src/main/index.ts'),
          // Run by its path from outside the app, so it keeps one name.
          'agents-cli': resolve('src/daemon/agents-cli-main.ts'),
        },
        output: {
          keepNames: true,
          // Explicit .cjs keeps unpacked CommonJS chunks (notably the session router) immune to an
          // ancestor package.json with "type": "module" outside app.asar.
          chunkFileNames: 'chunks/[name]-[hash].cjs',
        },
      },
    },
  },
  preload: {
    resolve: { alias: sharedAlias },
    plugins: [notices()],
    // Each page's preload is one file, since a sandboxed preload can require no chunk of its own.
    build: {
      minify: true,
      isolatedEntries: true,
      rolldownOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
          tray: resolve('src/preload/tray.ts'),
        },
      },
    },
  },
  renderer: {
    define: {
      __KETTU_VERSION__: JSON.stringify(version),
      __KETTU_HOSTED__: 'false',
      __KETTU_RELAY_BUILD__: 'false',
      __KETTU_ACCOUNT_URL__: '""',
      __KETTU_RELAY_URL__: '""',
      __KETTU_REGION_KEYS__: '""',
    },
    resolve: {
      alias: [
        { find: '@shared', replacement: resolve('src/shared') },
        { find: '@renderer', replacement: resolve('src/renderer/src') },
        // The shadcn CLI imports cn from the package; give it the theme-aware instance.
        { find: /^cn$/, replacement: resolve('src/renderer/src/lib/utils.ts') },
      ],
    },
    // Full tables depend only on the theme, so tests can use the committed file as is.
    plugins: [
      shikiSubset(),
      themeIcons(resolve('.')),
      iconSet(resolve('.'), { templatesOnly: true }),
      react(),
      tailwindcss(),
      cn({ full: true, out: 'src/lib/cn-tables.ts' }),
      notices(),
      runtime(),
      sandboxShim(resolve('src/renderer/src/web/sandbox-shim.ts')),
      pluginFrame(resolve('src/renderer/src/lib/plugin-frame/runtime.ts')),
      pdfjsData(),
      desktopWebManifest(),
      desktopWebManifest('index.html'),
      noCircularChunks(),
      asciiSources(),
    ],
    build: {
      // Keep shared renderer/web chunks compatible with remote Safari and Firefox browsers.
      target: 'baseline-widely-available',
      minify: true,
      modulePreload: {
        resolveDependencies(_filename, deps, { hostId, hostType }) {
          if (hostType !== 'html') return deps
          // Entry HTML files preload only core runtime and startup-shell chunks; secondary
          // modules stay out of the HTML parse-time preload waterfall.
          if (hostId === 'index.html') {
            return deps.filter((dep) => INDEX_CORE_PRELOAD_RE.test(dep))
          }
          return deps
        },
      },
      rolldownOptions: {
        input: { ...PAGES, storage: resolve('src/renderer/storage.html') },
        treeshake: { moduleSideEffects: PURE_MODULES },
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-react',
                test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
                priority: 50,
              },
              {
                name: 'vendor-motion',
                test: /node_modules[\\/](?:motion|motion-dom|motion-utils|framer-motion)[\\/]/,
                priority: 45,
              },
              {
                name: 'vendor-i18n',
                test: /node_modules[\\/](?:i18next|react-i18next|html-parse-stringify)[\\/]/,
                priority: 40,
              },
              // Loaded for a theme with its own CSS or templates. theme-shared takes its modules' imports along,
              // which would bring the parser into every window's launch.
              {
                name: 'theme-css',
                test: /[\\/](?:src[\\/]shared[\\/](?:theme-css(?:-text)?|theme-components[\\/](?!layout).*)\.ts|node_modules[\\/](?:css-tree|mdn-data|source-map-js)[\\/].*)$/,
                includeDependenciesRecursively: false,
                priority: 41,
              },
              {
                name: 'theme-shared',
                test: /[\\/]src[\\/](?:renderer[\\/]src[\\/]lib[\\/](?:color-mode|theme-style|user-fonts)\.ts|shared[\\/](?:themes|theme-components[\\/]layout|theme-tokens|theme-paths|font-stack|user-fonts|notification-sounds)\.ts|shared[\\/]contrast-pairs\.json)$/,
                priority: 39,
              },
              {
                name: 'control-shared',
                test: /[\\/]src[\\/](?:renderer[\\/]src[\\/](?:components[\\/](?:control[\\/](?:surface-light|control-pointer|motion)\.tsx?|affect[\\/]agent-cursors\.tsx))|shared[\\/](?:control|computer-use)\.ts)$/,
                priority: 38,
              },
              {
                name: 'vendor-ui',
                test: /node_modules[\\/](?:@base-ui|@floating-ui|@dnd-kit|react-resizable-panels|@shadcn|class-variance-authority|clsx)[\\/]/,
                tags: ['$initial'],
                priority: 35,
              },
              {
                name: 'vendor-editor',
                test: /node_modules[\\/](?:@codemirror|@lezer|crelt|style-mod|w3c-keyname)[\\/]/,
                tags: ['$initial'],
                priority: 34,
              },
              {
                name: 'vendor-icons',
                test: isMainVendorIcon,
                tags: ['$initial'],
                priority: 30,
              },
              {
                name: 'tray-shared',
                test: /[\\/]src[\\/]renderer[\\/]src[\\/](?:components[\\/](?:plan-rings\.tsx|ui[\\/]protected-surface-context\.ts)|features[\\/](?:plugin-views[\\/]icons\.ts|routines[\\/]signal\.ts|session[\\/](?:turn-dots\.tsx|dot-loops\.ts|turn-dot-patterns\.ts)|shell[\\/]glyph\.tsx|slots[\\/]plugin-icon\.ts|usage[\\/](?:model|plan-cards)\.ts)|hooks[\\/]use-dark\.ts|lib[\\/](?:cn-tables|host|host-errors|host-folder-change|host-paths|host-retarget|host-session-qualify|host-session-routing|i18n|page-visibility|plan-limit|plan-readings|plan-tier|platform|theme-assets|theme-code-registry|theme-fonts|theme-icon-registry|use-now|utils)\.ts|lib[\\/]themed-hugeicons\.tsx|stores[\\/](?:settings|settings-store|themes|thread-width)\.ts)$/,
                tags: ['$initial'],
                includeDependenciesRecursively: false,
                priority: 25,
              },
              startupGroup('index', PAGES, 10),
            ],
          },
        },
      },
    },
  },
})
