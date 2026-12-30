// @ts-check
// Shared modules are imported by most suites. Limit checks to edited suites,
// direct source/test pairs and the protocol boundaries that span files.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const [base, mode] = process.argv.slice(2)
if (!base || !/^[a-f0-9]{40}$/.test(base)) throw new Error('Expected a base commit')
const paths = execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', base, 'HEAD'], {
  encoding: 'utf8',
})
  .split('\0')
  .filter(Boolean)
const present = paths.filter((path) => existsSync(path))
const suites = new Set()
for (const path of paths) {
  if (!path.startsWith('src/') || !/\.tsx?$/.test(path)) continue
  const stem = path.replace(/(?:\.test)?\.tsx?$/, '')
  suites.add(stem + '.test.ts')
  suites.add(stem + '.test.tsx')
}
if (
  paths.some((path) =>
    /^((src\/(main|daemon)\/(remote-)?update)|tools\/(workflow|daemon)\/|electron-builder|\.github\/workflows\/(release|publish)\.)/.test(
      path,
    ),
  )
) {
  for (const name of [
    'main/update-sources',
    'main/update-provider',
    'main/updater-channel',
    'main/update-dmg',
    'daemon/update',
    'daemon/signed-release',
    'shared/fleet-updates',
    'shared/ssh-auto-update',
    'main/native-plugins/protocol-bridge',
  ]) {
    suites.add('src/' + name + '.test.ts')
  }
}
if (
  paths.some((path) =>
    /^src\/(agent-host\/(guide|mcp-router|marketplace\/profile-servers)|shared\/(lite|kettu-builtin))/.test(
      path,
    ),
  )
) {
  suites.add('src/agent-host/integration/lite-builtins.test.ts')
  suites.add('src/agent-host/guide/profile.test.ts')
}
const tests = [...suites].filter((path) => existsSync(path)).sort()
if (mode === 'list') {
  console.log(tests.join('\n'))
} else if (mode === 'test') {
  // Never invoke Vitest with an empty filter: that would select the full suite.
  if (tests.length)
    execFileSync('pnpm', ['exec', 'vitest', 'run', '--maxWorkers=50%', ...tests], {
      stdio: 'inherit',
    })
  else console.log('No directly affected Vitest files.')
  if (paths.some((path) => path.startsWith('packages/plugin-api/'))) {
    execFileSync('pnpm', ['test:plugin-api'], { stdio: 'inherit' })
  }
} else if (mode === 'lint') {
  const scripts = present.filter((path) => /\.[cm]?[jt]sx?$/.test(path))
  if (scripts.length)
    execFileSync('pnpm', ['exec', 'eslint', '--no-warn-ignored', '--', ...scripts], {
      stdio: 'inherit',
    })
  if (present.length)
    execFileSync('pnpm', ['exec', 'prettier', '--check', '--ignore-unknown', '--', ...present], {
      stdio: 'inherit',
    })
} else throw new Error('Expected lint, test or list')
