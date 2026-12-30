import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import {
  compareReleaseVersions,
  RELEASE_REPOSITORY,
  STABLE_RELEASE_VERSION,
  type UpdateChannel,
} from '@shared/updates'
import { findCommand, isExecutableFile, needsShell, type Env } from '../agent-host/find-command'
import { spawnWords } from '../agent-host/windows-batch'
import { LITE_VERSION } from './update-prerelease'

const execute = promisify(execFile)
const GH_TIMEOUT_MS = 8_000
const RELEASES = `repos/${RELEASE_REPOSITORY}/releases`

export type GhReleaseLookup = (
  channel: UpdateChannel,
  signal?: AbortSignal,
) => Promise<string | null>

/** Only the CLI handles credentials. An unavailable or signed-out CLI leaves the public feed in use. */
export async function ghReleaseVersion(
  channel: UpdateChannel,
  baseEnv: Env,
  signal?: AbortSignal,
): Promise<string | null> {
  const platform = process.platform
  const deadline = AbortSignal.timeout(GH_TIMEOUT_MS)
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline
  try {
    const env: Env = {
      ...baseEnv,
      GH_HOST: 'github.com',
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
      GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
    }
    // Dock and desktop launchers often omit Homebrew and user binaries.
    if (platform !== 'win32') {
      env.PATH = [
        baseEnv.PATH,
        platform === 'darwin' ? '/opt/homebrew/bin' : '/home/linuxbrew/.linuxbrew/bin',
        '/usr/local/bin',
        '/usr/bin',
        join(homedir(), '.local/bin'),
      ]
        .filter(Boolean)
        .join(delimiter)
    }
    const gh = await findCommand('gh', {
      platform,
      env,
      isExecutable: (file) => isExecutableFile(file, platform),
    })
    if (!gh) return null
    const run = async (args: string[]): Promise<string> => {
      stop.throwIfAborted()
      const words = spawnWords(gh, args, needsShell(gh, platform))
      const { stdout } = await execute(words.file, words.args, {
        env,
        cwd: homedir(),
        signal: stop,
        windowsHide: true,
        windowsVerbatimArguments: words.windowsVerbatimArguments,
        maxBuffer: 64 * 1024,
      })
      return stdout
    }
    return await readGhRelease(channel, run)
  } catch {
    // Never pass CLI output (including authentication diagnostics) into logs or the renderer.
    return null
  }
}

/** A failed status check must never turn into an anonymous API request. */
export async function readGhRelease(
  channel: UpdateChannel,
  run: (args: string[]) => Promise<string>,
): Promise<string | null> {
  // Avoid interrupting a credential refresh on timeout. Older gh versions lack these flags.
  const auth = ['auth', 'status', '--hostname', 'github.com']
  try {
    await run([...auth, '--active', '--no-refresh'])
  } catch (error) {
    const stderr = (error as { stderr?: string })?.stderr ?? ''
    if (!/unknown flag: --(?:active|no-refresh)/.test(stderr)) return null
    await run(auth)
  }
  const stable = channel === 'stable'
  const output = await run([
    'api',
    '--hostname',
    'github.com',
    stable ? `${RELEASES}/latest` : `${RELEASES}?per_page=30`,
    '--jq',
    stable
      ? '[select(.draft == false and .prerelease == false) | .tag_name]'
      : '[.[] | select(.draft == false) | .tag_name]',
  ])
  const tags: unknown = JSON.parse(output)
  if (!Array.isArray(tags)) return null
  let latest: string | null = null
  for (const tag of tags) {
    if (typeof tag !== 'string' || !tag.startsWith('v') || tag.length > 65) continue
    const version = tag.slice(1)
    if (!(stable ? STABLE_RELEASE_VERSION : LITE_VERSION).test(version)) continue
    if (!latest || compareReleaseVersions(version, latest) > 0) latest = version
  }
  return latest
}
