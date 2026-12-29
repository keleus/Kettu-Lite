// @ts-check
// Only the files verified here belong in a public release.
import { createHash, createPublicKey, verify } from 'node:crypto'
import { createReadStream, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { liteVersion } from './lite-version.mjs'
import { readCurrentReleasePublicKey } from './build-native-plugins-manifest.mjs'

const [commit, version] = process.argv.slice(2)
if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Expected a commit SHA')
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
const source = 'release'
const files = new Set(readdirSync(source))
for (const name of [checksums, 'latest-mac.yml']) {
  const bytes = readFileSync(join(source, name))
  const sig = readFileSync(join(source, name + '.sig'), 'utf8')
  const message = Buffer.concat([Buffer.from(name + '\n'), bytes])
  if (!verify(null, message, key, Buffer.from(sig, 'base64'))) {
    throw new Error(`Invalid signature for ${name}`)
  }
}
const sums = readFileSync(join(source, checksums))
const checked = new Set([checksums, signature])
for (const line of sums.toString('utf8').trimEnd().split('\n')) {
  const match = /^([a-f0-9]{64}) {2}([a-zA-Z0-9][a-zA-Z0-9_.-]*)$/.exec(line)
  if (!match) throw new Error('Invalid release checksum line')
  const [, checksum, name] = match
  const path = join(source, name)
  if (!files.has(name) || checked.has(name)) throw new Error(`Missing or duplicate asset: ${name}`)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  if (hash.digest('hex') !== checksum) throw new Error(`Bad SHA-256 for ${name}`)
  checked.add(name)
}
const build = JSON.parse(readFileSync('release/build-info.json', 'utf8'))
if (
  build.run !== 'local' ||
  build.version !== version ||
  build.sha !== commit ||
  typeof build.version !== 'string' ||
  liteVersion(build.version) !== build.version
) {
  throw new Error('The signed files do not belong to this build')
}
const expected = [
  checksums,
  signature,
  'build-info.json',
  'latest-mac.yml',
  'latest-mac.yml.sig',
  `Kettu-Lite-${build.version}-arm64.dmg`,
  `Kettu-Lite-${build.version}-arm64-mac.zip`,
  ...['ui', 'agent', 'remote'].map((kind) => `Kettu-Lite-${build.version}-arm64-${kind}.pack`),
]
if (
  files.size !== expected.length ||
  checked.size !== expected.length ||
  expected.some((name) => !checked.has(name))
) {
  throw new Error(
    'Expected the Apple Silicon DMG, update ZIP, components and signed release metadata',
  )
}
console.log(`Verified ${checked.size} files for Kettu Lite ${build.version} at ${commit}`)
