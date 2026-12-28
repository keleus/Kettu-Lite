// @ts-check
// Reassemble only signed files from one successful build. No signing secret
// or executable from the downloaded artifacts is used by the publishing job.
import { createHash, createPublicKey, verify } from 'node:crypto'
import { copyFileSync, createReadStream, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readCurrentReleasePublicKey } from './build-native-plugins-manifest.mjs'

const [run, commit] = process.argv.slice(2)
if (!/^[1-9]\d*$/.test(run) || !/^[a-f0-9]{40}$/.test(commit))
  throw new Error('Expected a run ID and commit SHA')
const metadata = 'release-metadata'
const checksums = 'SHA256SUMS'
const signature = `${checksums}.sig`
const key = createPublicKey({
  key: {
    kty: 'OKP',
    crv: 'Ed25519',
    x: Buffer.from(readCurrentReleasePublicKey(), 'base64').toString('base64url'),
  },
  format: 'jwk',
})
/** @type {Map<string,string>} */
const files = new Map()
for (const folder of readdirSync('artifacts', { withFileTypes: true })) {
  if (!folder.isDirectory() || !folder.name.startsWith('release-')) continue
  const dir = join('artifacts', folder.name)
  for (const file of readdirSync(dir, { withFileTypes: true })) {
    // Only release-metadata contains the final signed feed and release notes.
    if (file.isFile() && (folder.name === metadata || !files.has(file.name))) {
      files.set(file.name, join(dir, file.name))
    }
  }
}
const source = join('artifacts', metadata)
const sums = readFileSync(join(source, checksums))
const sig = readFileSync(join(source, signature), 'utf8')
if (
  !verify(
    null,
    Buffer.concat([Buffer.from(`${checksums}\n`), sums]),
    key,
    Buffer.from(sig, 'base64'),
  )
) {
  throw new Error('Invalid release checksum signature')
}
mkdirSync('release')
const copied = new Set([checksums, signature])
for (const line of sums.toString('utf8').trimEnd().split('\n')) {
  const match = /^([a-f0-9]{64}) {2}([a-zA-Z0-9][a-zA-Z0-9_.-]*)$/.exec(line)
  if (!match) throw new Error('Invalid release checksum line')
  const [, checksum, name] = match
  const path = files.get(name)
  if (!path || copied.has(name)) throw new Error(`Missing or duplicate asset: ${name}`)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  if (hash.digest('hex') !== checksum) throw new Error(`Bad SHA-256 for ${name}`)
  copyFileSync(path, join('release', name))
  copied.add(name)
}
const build = JSON.parse(readFileSync('release/build-info.json', 'utf8'))
if (
  build.run !== run ||
  build.sha !== commit ||
  typeof build.version !== 'string' ||
  !/^\d+\.\d+\.\d+(-beta\.\d+)?$/.test(build.version)
) {
  throw new Error('The signed files do not belong to this run')
}
const expected = [
  checksums,
  signature,
  'build-info.json',
  'latest-mac.yml',
  'latest-mac.yml.sig',
  `Kettu-Lite-${build.version}-arm64.dmg`,
]
if (copied.size !== expected.length || expected.some((name) => !copied.has(name))) {
  throw new Error('Expected only the Apple Silicon DMG and its signed release metadata')
}
for (const name of [checksums, signature]) copyFileSync(join(source, name), join('release', name))
console.log(`Verified ${copied.size} files for Kettu Lite ${build.version} at ${commit}`)
