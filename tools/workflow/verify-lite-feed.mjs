// @ts-check
// Validate electron-builder's joined feed before authorizing any downloads.
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const [name, count, version] = process.argv.slice(2)
/** @type {{version: string, files: {url: string, size: number, sha512: string}[]}} */
const feed = JSON.parse(readFileSync(0, 'utf8'))
/** @type {Record<string, string[]>} */
const targets = {
  'latest.yml': ['x64', 'arm64'].map((arch) => `Kettu-${version}-${arch}-setup.exe`),
  'latest-mac.yml': ['x64', 'arm64'].map((arch) => `Kettu-${version}-${arch}.dmg`),
  'latest-linux.yml': ['Kettu-x86_64.AppImage'],
  'latest-linux-arm64.yml': ['Kettu-arm64.AppImage'],
}
const expected = new Set(targets[name])
if (
  feed.version !== version ||
  !Array.isArray(feed.files) ||
  feed.files.length !== Number(count) ||
  expected.size !== feed.files.length
) {
  throw new Error(`Unexpected version or file count for ${name}`)
}
for (const { url, size, sha512 } of feed.files) {
  if (!expected.delete(url)) throw new Error(`Unexpected file in ${name}: ${url}`)
  const file = join('release', url)
  if (!size || statSync(file).size !== size) throw new Error(`Size mismatch for ${file}`)
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  if (hash.digest('base64') !== sha512) throw new Error(`Checksum mismatch for ${file}`)
  console.log(`Verified ${url}`)
}
