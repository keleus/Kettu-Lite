import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { promisify } from 'node:util'
import process from 'node:process'
import { URL, fileURLToPath } from 'node:url'

if (process.platform === 'darwin') {
  const out = fileURLToPath(new URL('../../out/helpers/', import.meta.url))
  await mkdir(out, { recursive: true })
  const source = fileURLToPath(new URL('main.swift', import.meta.url))
  const assets = fileURLToPath(
    new URL('../../tools/build/export-island-assets.mjs', import.meta.url),
  )
  await promisify(execFile)(process.execPath, [assets, out + 'island-assets'])
  const target = process.arch === 'arm64' ? 'arm64' : 'x86_64'
  await promisify(execFile)('xcrun', [
    'swiftc',
    '-O',
    '-target',
    target + '-apple-macos13.0',
    source,
    '-o',
    out + 'kettu-lite-island',
  ])
}
