// @ts-check
// Build signed-feed assets before packaging. Only the manifest goes inside app.asar. A new
// installation already has every entry point, so it needs no copy of the compressed archives.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { openArchive } from '../../src/main/components/archive.mts'

const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const output = process.argv[2] ?? 'release'
const main = 'out/main'
const renderer = 'out/renderer'

/** @param {string} kind @param {Map<string,string | Buffer>} files */
function pack(kind, files) {
  const table = []
  const contents = []
  for (const [name, path] of files) {
    const data = typeof path === 'string' ? readFileSync(path) : path
    const compressed = gzipSync(data, { level: 9 })
    table.push([name, compressed.length, data.length])
    contents.push(compressed)
  }
  const index = Buffer.from(JSON.stringify(table))
  const length = Buffer.alloc(4)
  length.writeUInt32BE(index.length)
  const bytes = Buffer.concat([length, index, ...contents])
  if (kind !== 'ui' && kind !== 'agent' && kind !== 'remote') throw new Error('Unknown component')
  openArchive(kind, bytes)
  writeFileSync(join(output, `Kettu-Lite-${version}-arm64-${kind}.pack`), bytes)
  return { size: bytes.length, sha512: createHash('sha512').update(bytes).digest('base64') }
}

const uiFiles = new Map([['index.html', `${renderer}/index.html`]])
for (const path of JSON.parse(readFileSync(`${renderer}/lite-ui.json`, 'utf8'))) {
  uiFiles.set(path.slice(1), renderer + path)
}

const separate = new Set(['lite-agent.json', 'lite-remote.json', 'lite-components.json'])
let appCode = readFileSync(`${main}/app.js`, 'utf8')
/** @param {'agent' | 'remote'} kind */
function host(kind) {
  /** @type {{entry: string, files: string[]}} */
  const { entry, files } = JSON.parse(readFileSync(`${main}/lite-${kind}.json`, 'utf8'))
  if (!appCode.includes(`./${entry}`) || !files.includes(entry))
    throw new Error(`Missing ${kind} entry`)
  appCode = appCode.replaceAll(`./${entry}`, `./${kind}.cjs`)
  // Lazy chunks can require the entry back by its generated name.
  const sources = new Map()
  sources.set('entry.cjs', Buffer.from(`require('./${basename(entry)}')`))
  for (const file of files) {
    if (!/^chunks\/[\w-]+\.cjs$/.test(file)) throw new Error(`Unexpected host chunk ${file}`)
    separate.add(file)
    sources.set(basename(file), join(main, file))
  }
  return pack(kind, sources)
}

const ui = pack('ui', uiFiles)
const agent = host('agent')
const remote = host('remote')

// Include every other emitted executable, the preload, ABI declarations and inputs to native
// packaging. Swift and Rust binaries can embed the temporary build path and signing time.
const shell = createHash('sha256')
/** @param {string} file @param {Buffer | string} [contents] */
function include(file, contents = readFileSync(file)) {
  shell.update(file).update('\0').update(createHash('sha256').update(contents).digest())
}

/** @param {string} dir @param {(path:string) => boolean} [keep] */
function tree(dir, keep = () => true) {
  for (const file of readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== '.DS_Store')
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()) {
    if (keep(file.slice(dir.length + 1))) include(file)
  }
}

// The renderer can run ahead of the shell only with the same preload, shared contracts,
// page transport, permissions and Electron runtime. Host code still requires the entire shell.
tree('out/preload')
tree(
  'src/shared',
  (path) =>
    !path.includes('node_modules/') && !path.startsWith('locales/') && !path.endsWith('.test.ts'),
)
include('src/main/app-page.ts')
include('src/main/permissions.ts')
include('electron', JSON.parse(readFileSync('node_modules/electron/package.json', 'utf8')).version)
const uiBridge = shell.copy().digest('hex')

// settings-schema embeds the release version to choose a fresh profile's update channel.
for (const quote of ["'", '"', '`']) {
  appCode = appCode.replace(
    'isPrereleaseVersion(' + quote + version + quote + ')',
    'isPrereleaseVersion(<version>)',
  )
}
include(`${main}/app.js`, appCode)
tree(main, (path) => path !== 'app.js' && !separate.has(path))
tree(
  'native',
  (path) =>
    !/(^|\/)(target|\.build|node_modules)\//.test(path) &&
    /\.(?:swift|rs|mjs|c|h|mm|go|mod|sum|toml|lock|plist|json)$/.test(path),
)
tree('build')
tree('resources', (path) => !/^(?:cua-driver|remote-desktop)\//.test(path))
for (const dir of ['src/renderer/src/features/tray', 'src/renderer/src/web', 'src/renderer/web'])
  tree(dir)
for (const file of [
  'electron-builder.yml',
  'pnpm-lock.yaml',
  'out/renderer/storage.html',
  'src/renderer/tray.html',
  'tools/install/device-helpers.mjs',
  'tools/workflow/mac-sign-app.mjs',
])
  include(file)
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
delete pkg.version
include('package.json', JSON.stringify(pkg))
const components = { format: 1, shell: shell.digest('hex'), uiBridge, ui, agent, remote }
writeFileSync(`${main}/lite-components.json`, JSON.stringify(components, null, 2) + '\n')
console.log(`Prepared UI, agent and remote packages for shell ${components.shell}`)
