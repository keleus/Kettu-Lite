// @ts-check
// Authorize only the manual installer and the automatic update for Apple Silicon.
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { liteVersion } from './lite-version.mjs'
import { parse } from 'yaml'

const version = process.argv[2]
/** @type {{version: string, files: {url: string, size: number, sha512: string}[]}} */
const feed = parse(readFileSync('release/latest-mac.yml', 'utf8'))
if (
  !version ||
  liteVersion(version) !== version ||
  feed.version !== version ||
  !Array.isArray(feed.files) ||
  feed.files.length !== 2
) {
  throw new Error('Unexpected version or file count for latest-mac.yml')
}
for (const name of [`Kettu-Lite-${version}-arm64.dmg`, `Kettu-Lite-${version}-arm64-mac.zip`]) {
  const entry = feed.files.find(({ url }) => url === name)
  if (!entry) throw new Error(`Missing update file: ${name}`)
  const file = join('release', name)
  if (!entry.size || statSync(file).size !== entry.size)
    throw new Error(`Size mismatch for ${file}`)
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  if (hash.digest('base64') !== entry.sha512) throw new Error(`Checksum mismatch for ${file}`)
  console.log(`Verified ${name}`)
}
