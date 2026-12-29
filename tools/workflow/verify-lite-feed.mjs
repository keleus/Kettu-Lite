// @ts-check
// Authorize exactly one Apple Silicon disk image in the signed feed.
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
  feed.files.length !== 1
) {
  throw new Error('Unexpected version or file count for latest-mac.yml')
}
const [{ url, size, sha512 }] = feed.files
if (url !== `Kettu-Lite-${version}-arm64.dmg`) throw new Error(`Unexpected disk image: ${url}`)
const file = join('release', url)
if (!size || statSync(file).size !== size) throw new Error(`Size mismatch for ${file}`)
const hash = createHash('sha512')
for await (const chunk of createReadStream(file)) hash.update(chunk)
if (hash.digest('base64') !== sha512) throw new Error(`Checksum mismatch for ${file}`)
console.log(`Verified ${url}`)
