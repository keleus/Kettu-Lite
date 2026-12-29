// On-demand installation for optional device tooling omitted from the desktop bundle:
// `@expo/serve-sim` (macOS Apple Silicon simulator streaming) and Android's `scrcpy-server`.
// Development and daemon builds that already ship them resolve directly from bundled locations.

import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { t } from '@shared/hosts-text'
import { findCommand, isExecutableFile, type Env } from '../agent-host/find-command'
import { helperPath, tryPackageRoot } from './runtime'
import { SCRCPY_VERSION } from './scrcpy'

export const SERVE_SIM_PACKAGE = '@expo/serve-sim'
export const SERVE_SIM_VERSION = '0.15.2'
export const SERVE_SIM_PATCH_VERSION = 1

export const SCRCPY_SHA256 = '7adb82c9634e015df3b34d7eef44a2a0fde4cd2a5d302a886e438e47f15c1739'
export const SCRCPY_URL = `https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_VERSION}/scrcpy-server-v${SCRCPY_VERSION}`

const INSTALL_TIMEOUT_MS = 180_000
const KILL_GRACE_MS = 2_000
const DOWNLOAD_TIMEOUT_MS = 60_000
const MAX_SCRCPY_BYTES = 16 * 1024 * 1024

const SERVE_SIM_DEVICE_HUB_NEEDLE = 'function UA($,J=hp){'
const SERVE_SIM_DEVICE_HUB_GUARD =
  '/* Changed by Kettu: SERVE_SIM_DEVICE_HUB=0 opens no Device Hub window */if(process.env.SERVE_SIM_DEVICE_HUB==="0")return;'

// Pinned npm lockfile matching pnpm-lock.yaml integrity hashes for `@expo/serve-sim@0.15.2`
// and its runtime dependencies so `npm ci --ignore-scripts` verifies every tarball's sha512.
const SERVE_SIM_PACKAGE_JSON = {
  name: 'kettu-serve-sim-runtime',
  private: true,
  dependencies: {
    '@expo/serve-sim': SERVE_SIM_VERSION,
  },
} as const

const SERVE_SIM_PACKAGE_LOCK = {
  name: 'kettu-serve-sim-runtime',
  lockfileVersion: 3,
  requires: true,
  packages: {
    '': {
      name: 'kettu-serve-sim-runtime',
      dependencies: {
        '@expo/serve-sim': SERVE_SIM_VERSION,
      },
    },
    'node_modules/@expo/serve-sim': {
      version: '0.15.2',
      resolved: 'https://registry.npmjs.org/@expo/serve-sim/-/serve-sim-0.15.2.tgz',
      integrity:
        'sha512-TFOf8UDOYRA/24pMiCD0dnflPEuAvQNP1/SBlpIPfc6d6vNKpZxgTMkoP+iMh6EWDbSu1AmlcVBhWdPs4PTVQg==',
      cpu: ['arm64'],
      dependencies: {
        'inspect-webkit': '^0.0.5',
        multitars: '^1.0.2',
        sonner: '^2.0.7',
        ws: '^8.21.0',
      },
    },
    'node_modules/inspect-webkit': {
      version: '0.0.5',
      resolved: 'https://registry.npmjs.org/inspect-webkit/-/inspect-webkit-0.0.5.tgz',
      integrity:
        'sha512-584wP/2nJO1LX74nqHP2j0tQzlK9ZTi+D0Z9qeLQjtUR/LCMXQHGX8M0vrsqBwTeGakF7q5GMFpg81nxUYlCvw==',
    },
    'node_modules/multitars': {
      version: '1.0.2',
      resolved: 'https://registry.npmjs.org/multitars/-/multitars-1.0.2.tgz',
      integrity:
        'sha512-6GwVw5eLi9sThdtlS4PKwC7yRLaf45pYhIEzKBHdKxi+YOXGKFX8acIniH+Uh/+k9mS2lQOupTccjoe5r0/1IQ==',
    },
    'node_modules/sonner': {
      version: '2.0.8',
      resolved: 'https://registry.npmjs.org/sonner/-/sonner-2.0.8.tgz',
      integrity:
        'sha512-UM/ByIoFra8yzV75n1o0Puu0bw5U/9UNnDacrJNspekBewIfsQ3D6ez1nvlWpt7aTsO6rujQtifBpycwIivqlg==',
    },
    'node_modules/ws': {
      version: '8.23.4',
      resolved: 'https://registry.npmjs.org/ws/-/ws-8.23.4.tgz',
      integrity:
        'sha512-fCvBW950sCPQdxt9hnxMvBNfEuoVX+yoX47AfFV1lrNkH2UVa51ek9M44MbNYqJ8yL6akB3JNdzSYGjeDv3DMw==',
    },
  },
} as const

const NPM_CI_ARGS = [
  'ci',
  '--omit=dev',
  '--ignore-scripts',
  '--no-audit',
  '--no-fund',
  '--no-update-notifier',
] as const

interface InstalledServeSimMarker {
  package: string
  version: string
  patchVersion: number
  entrySha256: string
  installedAt: number
}

const inFlight = new Map<string, Promise<string>>()

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function abortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError')
}

function withCallerSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

function singleFlight(
  key: string,
  task: () => Promise<string>,
  signal?: AbortSignal,
): Promise<string> {
  let pending = inFlight.get(key)
  if (!pending) {
    pending = task().finally(() => {
      if (inFlight.get(key) === pending) inFlight.delete(key)
    })
    inFlight.set(key, pending)
  }
  return withCallerSignal(pending, signal)
}

async function readBoundedFile(file: string, maxBytes: number): Promise<Uint8Array | null> {
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size <= 0 || info.size > maxBytes) return null
    return new Uint8Array(await readFile(file))
  } catch {
    return null
  }
}

async function verifyInstalledServeSim(installDir: string, entry: string): Promise<boolean> {
  try {
    const raw = await readFile(path.join(installDir, 'installed.json'), 'utf8')
    const parsed = JSON.parse(raw) as Partial<InstalledServeSimMarker>
    if (
      parsed.package !== SERVE_SIM_PACKAGE ||
      parsed.version !== SERVE_SIM_VERSION ||
      parsed.patchVersion !== SERVE_SIM_PATCH_VERSION ||
      typeof parsed.entrySha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(parsed.entrySha256)
    ) {
      return false
    }
    const bytes = await readBoundedFile(entry, 16 * 1024 * 1024)
    return bytes !== null && sha256Hex(bytes) === parsed.entrySha256
  } catch {
    return false
  }
}

async function patchServeSimEntry(packageDir: string): Promise<string> {
  const entry = path.join(packageDir, 'dist', 'serve-sim.js')
  const source = await readFile(entry, 'utf8')
  const first = source.indexOf(SERVE_SIM_DEVICE_HUB_NEEDLE)
  if (first < 0) {
    throw new Error('Could not apply Kettu patch to @expo/serve-sim: expected hook missing')
  }
  if (source.indexOf(SERVE_SIM_DEVICE_HUB_NEEDLE, first + 1) >= 0) {
    throw new Error('Could not apply Kettu patch to @expo/serve-sim: ambiguous hook match')
  }
  const patched =
    source.slice(0, first + SERVE_SIM_DEVICE_HUB_NEEDLE.length) +
    SERVE_SIM_DEVICE_HUB_GUARD +
    source.slice(first + SERVE_SIM_DEVICE_HUB_NEEDLE.length)
  if (!patched.includes(SERVE_SIM_DEVICE_HUB_GUARD)) {
    throw new Error('Could not verify Kettu patch on @expo/serve-sim')
  }
  await writeFile(entry, patched, 'utf8')
  return sha256Hex(Buffer.from(patched, 'utf8'))
}

async function runNpmCi(npm: string, cwd: string, env: Env): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(npm, [...NPM_CI_ARGS], {
      cwd,
      env: env as NodeJS.ProcessEnv,
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    })
    let timedOut = false
    let killTimer: ReturnType<typeof setTimeout> | null = null
    // Drain stderr without leaking local paths into user-facing error messages.
    child.stderr?.resume()
    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill('SIGTERM')
      } catch {
        // Child may already have exited.
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // Child already exited.
        }
      }, KILL_GRACE_MS)
      killTimer.unref?.()
    }, INSTALL_TIMEOUT_MS)
    timer.unref?.()
    const clearTimers = (): void => {
      clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
    }
    child.once('error', () => {
      clearTimers()
      reject(new Error(`Could not run npm to install ${SERVE_SIM_PACKAGE}@${SERVE_SIM_VERSION}`))
    })
    child.once('close', (code) => {
      clearTimers()
      if (timedOut) {
        reject(new Error(`Timed out installing ${SERVE_SIM_PACKAGE}@${SERVE_SIM_VERSION}`))
        return
      }
      if (code === 0) {
        resolve()
        return
      }
      reject(
        new Error(
          `npm ci failed while installing ${SERVE_SIM_PACKAGE}@${SERVE_SIM_VERSION} (exit ${code ?? 'unknown'})`,
        ),
      )
    })
  })
}

/**
 * Resolves `@expo/serve-sim`'s entrypoint, installing and verifying it on demand into `dataDir`
 * with a pinned lockfile when omitted from the desktop bundle.
 */
export async function ensureServeSimScript(
  dataDir: string | null | undefined,
  env: Env,
  log: (message: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) throw abortError()

  const bundled = tryPackageRoot(SERVE_SIM_PACKAGE)
  if (bundled) {
    const entry = path.join(bundled, 'dist', 'serve-sim.js')
    if (existsSync(entry)) return entry
  }

  if (!dataDir) {
    throw new Error(t('devices.notInstalled', { name: SERVE_SIM_PACKAGE }))
  }

  const baseDir = path.join(dataDir, 'device-tools', 'expo-serve-sim')
  const installDir = path.join(baseDir, `${SERVE_SIM_VERSION}-p${SERVE_SIM_PATCH_VERSION}`)
  const entry = path.join(installDir, 'node_modules', SERVE_SIM_PACKAGE, 'dist', 'serve-sim.js')

  if (await verifyInstalledServeSim(installDir, entry)) {
    return entry
  }

  return singleFlight(
    `serve-sim:${installDir}`,
    async () => {
      if (await verifyInstalledServeSim(installDir, entry)) return entry
      const npm = await findCommand('npm', {
        platform: 'darwin',
        env,
        isExecutable: (file) => isExecutableFile(file, 'darwin'),
      })
      if (!npm) {
        throw new Error(
          `${t('devices.notInstalled', { name: SERVE_SIM_PACKAGE })} (npm is required to install it on demand)`,
        )
      }

      log(`Installing ${SERVE_SIM_PACKAGE}@${SERVE_SIM_VERSION} on demand`)
      await mkdir(baseDir, { recursive: true })
      const partial = path.join(baseDir, `.partial-${randomBytes(6).toString('hex')}`)
      await mkdir(partial, { recursive: true })
      try {
        await writeFile(
          path.join(partial, 'package.json'),
          JSON.stringify(SERVE_SIM_PACKAGE_JSON, null, 2) + '\n',
          'utf8',
        )
        await writeFile(
          path.join(partial, 'package-lock.json'),
          JSON.stringify(SERVE_SIM_PACKAGE_LOCK, null, 2) + '\n',
          'utf8',
        )
        await runNpmCi(npm, partial, env)
        const partialPkgDir = path.join(partial, 'node_modules', SERVE_SIM_PACKAGE)
        const entrySha256 = await patchServeSimEntry(partialPkgDir)
        const marker: InstalledServeSimMarker = {
          package: SERVE_SIM_PACKAGE,
          version: SERVE_SIM_VERSION,
          patchVersion: SERVE_SIM_PATCH_VERSION,
          entrySha256,
          installedAt: Date.now(),
        }
        await writeFile(
          path.join(partial, 'installed.json'),
          JSON.stringify(marker, null, 2) + '\n',
          'utf8',
        )
        try {
          await rename(partial, installDir)
        } catch (error: unknown) {
          const code = (error as NodeJS.ErrnoException).code
          if (
            (code === 'EEXIST' || code === 'ENOTEMPTY') &&
            (await verifyInstalledServeSim(installDir, entry))
          ) {
            await rm(partial, { recursive: true, force: true }).catch(() => {})
            return entry
          }
          await rm(installDir, { recursive: true, force: true })
          await rename(partial, installDir)
        }
        return entry
      } catch (error) {
        await rm(partial, { recursive: true, force: true }).catch(() => {})
        throw error
      }
    },
    signal,
  )
}

async function downloadBoundedVerified(url: string, expectedSha256: string): Promise<Uint8Array> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS)
  timer.unref?.()
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
    })
    if (!response.ok) {
      throw new Error(`Could not download scrcpy-server (HTTP ${response.status})`)
    }
    const declared = Number(response.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > MAX_SCRCPY_BYTES) {
      controller.abort()
      throw new Error(`scrcpy-server exceeds size limit (${declared} bytes)`)
    }
    if (!response.body) {
      throw new Error('scrcpy-server download returned an empty body')
    }
    const reader = response.body.getReader()
    const hash = createHash('sha256')
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > MAX_SCRCPY_BYTES) {
        await reader.cancel().catch(() => {})
        controller.abort()
        throw new Error(`scrcpy-server exceeds size limit (>${MAX_SCRCPY_BYTES} bytes)`)
      }
      hash.update(value)
      chunks.push(value)
    }
    if (total === 0) {
      throw new Error('scrcpy-server download was empty')
    }
    const actualHash = hash.digest('hex')
    if (actualHash !== expectedSha256) {
      throw new Error(`scrcpy-server SHA-256 mismatch`)
    }
    const combined = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      combined.set(chunk, offset)
      offset += chunk.byteLength
    }
    return combined
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Resolves Android's `scrcpy-server`, downloading with bounded streaming and SHA-256 verification
 * on demand when omitted from the desktop bundle.
 */
export async function ensureScrcpyServer(
  resourcesPath: string | null,
  dataDir: string | null | undefined,
  log: (message: string) => void,
  signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted) throw abortError()

  const bundled = await helperPath('scrcpy-server', resourcesPath)
  if (bundled) return bundled
  if (!dataDir) return null

  const dir = path.join(dataDir, 'device-tools')
  const target = path.join(dir, `scrcpy-server-v${SCRCPY_VERSION}`)
  const existing = await readBoundedFile(target, MAX_SCRCPY_BYTES)
  if (existing && sha256Hex(existing) === SCRCPY_SHA256) return target

  return singleFlight(
    `scrcpy:${target}`,
    async () => {
      const cached = await readBoundedFile(target, MAX_SCRCPY_BYTES)
      if (cached && sha256Hex(cached) === SCRCPY_SHA256) return target

      log(`Downloading scrcpy-server v${SCRCPY_VERSION} on demand`)
      await mkdir(dir, { recursive: true })
      const bytes = await downloadBoundedVerified(SCRCPY_URL, SCRCPY_SHA256)
      const partial = `${target}.partial-${randomBytes(6).toString('hex')}`
      try {
        await writeFile(partial, bytes)
        await chmod(partial, 0o755)
        await rename(partial, target)
        return target
      } catch (error) {
        await rm(partial, { force: true }).catch(() => {})
        throw error
      }
    },
    signal,
  )
}
