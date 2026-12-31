// @ts-check
// Authorize the Apple Silicon installers and the three signed-feed components.
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { liteVersion } from './lite-version.mjs'
import { parse } from 'yaml'

const version = process.argv[2]
/** @type {{version: string, files: {url: string, size: number, sha512: string}[], components: Record<string, {size: number, sha512: string}>}} */
const feed = parse(readFileSync('release/latest-mac.yml', 'utf8'))
if (
  statSync('release/latest-mac.yml').size > 256 * 1024 ||
  !version ||
  liteVersion(version) !== version ||
  feed.version !== version ||
  !Array.isArray(feed.files) ||
  feed.files.length !== 2
) {
  throw new Error('Unexpected version or file count for latest-mac.yml')
}
const parts = JSON.parse(readFileSync('out/main/lite-components.json', 'utf8'))
if (
  parts.format !== 1 ||
  !/^[a-f0-9]{64}$/.test(parts.shell) ||
  !/^[a-f0-9]{64}$/.test(parts.uiBridge) ||
  JSON.stringify(feed.components) !== JSON.stringify(parts)
) {
  throw new Error('Component set does not match the packaged app')
}
const prefix = `Kettu-Lite-${version}-arm64`
for (const name of [`${prefix}.dmg`, `${prefix}-mac.zip`]) {
  await checkFile(
    name,
    feed.files.find(({ url }) => url === name),
  )
}
for (const kind of ['ui', 'agent', 'remote']) {
  await checkFile(`${prefix}-${kind}.pack`, feed.components[kind])
}

/** @param {string} name @param {{size: number, sha512: string} | undefined} entry */
async function checkFile(name, entry) {
  if (!entry) throw new Error(`Missing update file: ${name}`)
  const file = join('release', name)
  if (!entry.size || statSync(file).size !== entry.size)
    throw new Error(`Size mismatch for ${file}`)
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  if (hash.digest('base64') !== entry.sha512) throw new Error(`Checksum mismatch for ${file}`)
  console.log(`Verified ${name}`)
}
