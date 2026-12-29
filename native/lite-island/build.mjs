import { execFile } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)

/** Escapes a string as a Swift raw/regular string literal. */
function swiftString(value) {
  return JSON.stringify(value)
}

/** Formats a string dictionary as a Swift `[String: String]` literal. */
function swiftDict(entries) {
  if (entries.length === 0) return '[:]'
  const body = entries.map(([k, v]) => `  ${swiftString(k)}: ${swiftString(v)},`).join('\n')
  return `[\n${body}\n]`
}

/** Generates Generated.swift from the exported assets directory produced by export-island-assets.mjs. */
function buildGeneratedSwift(assetsDir) {
  const foxBase64 = readFileSync(join(assetsDir, 'brand-fox.png')).toString('base64')
  const marksDir = join(assetsDir, 'marks')
  const svgEntries = []
  const pngEntries = []
  for (const file of readdirSync(marksDir).sort()) {
    const full = join(marksDir, file)
    if (file.endsWith('.svg')) {
      svgEntries.push([file.slice(0, -4), readFileSync(full, 'utf8').trim()])
    } else if (file.endsWith('.png')) {
      pngEntries.push([file.slice(0, -4), readFileSync(full).toString('base64')])
    }
  }
  const tokens = JSON.parse(readFileSync(join(assetsDir, 'tokens.json'), 'utf8'))
  const tokenEntries = Object.entries(tokens.tokenHex ?? {}).sort(([a], [b]) => a.localeCompare(b))
  const dotEntries = Object.entries(tokens.agentDotHex ?? {}).sort(([a], [b]) => a.localeCompare(b))

  return [
    '// Generated at build time from exported Dynamic Island assets.',
    `let brandFoxPNG = ${swiftString(foxBase64)}`,
    `let markSVG: [String: String] = ${swiftDict(svgEntries)}`,
    `let markPNG: [String: String] = ${swiftDict(pngEntries)}`,
    `let tokenHex: [String: String] = ${swiftDict(tokenEntries)}`,
    `let agentDotHex: [String: String] = ${swiftDict(dotEntries)}`,
    '',
  ].join('\n')
}

if (process.platform === 'darwin') {
  const here = dirname(fileURLToPath(import.meta.url))
  const outDir = resolve(here, '../../out/helpers')
  mkdirSync(outDir, { recursive: true })
  const sourceDir = join(here, 'Sources')
  const sources = readdirSync(sourceDir)
    .filter((name) => name.endsWith('.swift'))
    .sort()
    .map((name) => join(sourceDir, name))

  const work = mkdtempSync(join(tmpdir(), 'kettu-lite-island-'))
  try {
    const assetsDir = join(work, 'assets')
    const exporter = resolve(here, '../../tools/build/export-island-assets.mjs')
    await execFileAsync(process.execPath, [exporter, assetsDir])

    const generated = join(work, 'Generated.swift')
    writeFileSync(generated, buildGeneratedSwift(assetsDir), 'utf8')
    sources.push(generated)

    const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
    const built = join(work, 'kettu-lite-island')
    await execFileAsync('xcrun', [
      '--sdk',
      'macosx',
      'swiftc',
      '-O',
      '-swift-version',
      '5',
      '-target',
      `${arch}-apple-macos13.0`,
      '-o',
      built,
      ...sources,
    ])

    const target = join(outDir, 'kettu-lite-island')
    const fresh = `${target}.new`
    copyFileSync(built, fresh)
    chmodSync(fresh, 0o755)
    renameSync(fresh, target)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
