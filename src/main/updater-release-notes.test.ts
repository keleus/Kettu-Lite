import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings'
import type { AppStateStore } from './app-state'

vi.mock('electron', () => ({
  app: {
    name: 'Kettu',
    isPackaged: true,
    getVersion: () => '0.1.10',
    getPath: () => '/nonexistent/kettu-release-notes-test',
    on: vi.fn(),
    once: vi.fn(),
    commandLine: { hasSwitch: () => false, getSwitchValue: () => '' },
  },
  autoUpdater: { on: vi.fn(), once: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
  dialog: {},
  shell: {},
}))
vi.mock('./auto-updater', () => ({
  loadAutoUpdater: () => Promise.reject(new Error('These tests never check for updates')),
}))
vi.mock('./events', () => ({ broadcast: vi.fn() }))
vi.mock('./update-sources', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./update-sources')>()),
  verifyUpdateFile: () => true,
}))

const { Updater } = await import('./updater')

const RELEASES = 'https://github.com/keleus/Kettu-Lite/releases'

function patches(newest: number, oldest: number): string[] {
  return Array.from({ length: newest - oldest + 1 }, (_, i) => `0.1.${newest - i}`)
}

describe('release notes across versions (#10062)', () => {
  let dir: string
  let now: number
  let versions: string[]
  let manifest: Set<string>
  let feedStatus: number
  let requests: string[]
  let manifestCalls: string[]
  let updaters: InstanceType<typeof Updater>[]

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kettu-release-notes-'))
    now = Date.parse('2026-12-23T00:00:00Z')
    versions = []
    manifest = new Set()
    feedStatus = 200
    requests = []
    manifestCalls = []
    updaters = []
  })

  afterEach(async () => {
    await Promise.all(updaters.map((updater) => updater.flush()))
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })

  async function fetchFake(target: string): Promise<Response> {
    const url = new URL(target)
    requests.push(target)
    if (target === RELEASES + '.atom') {
      const entries = versions.map(
        (v) => `<entry><link rel="alternate" href="${RELEASES}/tag/v${v}"/></entry>`,
      )
      return new Response(`<feed>${entries.join('')}</feed>`, { status: feedStatus })
    }
    manifestCalls.push(target)
    const version = /\/download\/v([^/]+)\//.exec(url.pathname)?.[1] ?? ''
    if (
      !target.startsWith('https://github.com/keleus/Kettu-Lite/releases/download/') ||
      !manifest.has(version)
    ) {
      return new Response('', { status: 404 })
    }
    if (target.endsWith('.sig')) return new Response('signature')
    return new Response(
      `version: ${version}\nreleaseDate: '2026-12-01T00:00:00Z'\nreleaseNotes: Signed notes of ${version}\n`,
    )
  }

  function createUpdater(source: 'auto' | 'github' = 'auto') {
    const updater = new Updater({
      appState: {
        get: () => ({
          get updateSources() {
            throw new Error('Lite must not read cached upstream source lists')
          },
          lastRunVersion: '0.1.10',
        }),
        ensureRolloutSeed: () => '0'.repeat(32),
        update: vi.fn(),
      } as unknown as AppStateStore,
      settings: () => ({
        ...DEFAULT_SETTINGS,
        onboarding: { done: true, step: 'welcome' },
        updates: { ...DEFAULT_SETTINGS.updates, source },
      }),
      platform: 'darwin',
      arch: 'arm64',
      now: () => now,
      releaseNotesCachePath: join(dir, 'cache.json'),
      fetchReleaseNotes: fetchFake,
      requestRestart: () => false,
      waitableSessions: async () => 0,
      requestMove: () => false,
    })
    updaters.push(updater)
    return updater
  }

  const versionsOf = (range: { releases: { version: string }[] }): string[] =>
    range.releases.map((item) => item.version)

  it('reads a pinned manifest and signature without any API call', async () => {
    const v = '0.2.0-lite'
    manifest.add(v)
    const updater = createUpdater()
    const notes = await updater.releaseNotes(v)
    expect(requests).toEqual([
      `${RELEASES}/download/v${v}/latest-mac.yml`,
      `${RELEASES}/download/v${v}/latest-mac.yml.sig`,
    ])
    expect(notes).toMatchObject({ body: 'Signed notes of ' + v, htmlUrl: RELEASES + '/tag/v' + v })
    manifest.clear()
    expect(await updater.releaseNotes(v, { revalidate: true })).toEqual(notes)
    await expect(updater.releaseNotes('0.2.1-lite')).rejects.toThrow()
    expect(requests.every((url) => url.startsWith(RELEASES + '/download/'))).toBe(true)
  })

  it('lists only stable notes for a stable target and reports missing signed notes', async () => {
    versions = [
      '0.2.3-lite',
      '0.2.0-lite',
      '0.2.2-lite',
      '0.2.1-beta.2.lite',
      '0.2.1-lite',
      '0.2.2-lite',
    ]
    manifest = new Set(versions.filter((v) => v !== '0.2.1-lite'))
    const range = await createUpdater().releaseNotesRange('0.2.2-lite', {
      fromVersion: '0.2.0-lite',
    })
    expect(versionsOf(range)).toEqual(['0.2.2-lite'])
    expect(range).toMatchObject({ partial: true, missing: ['0.2.1-lite'] })
    expect(requests).toContain(RELEASES + '.atom')
    expect(requests.every((url) => url.startsWith(RELEASES))).toBe(true)
    expect(manifestCalls).toHaveLength(3)
  })

  it('includes betas, deduplicates versions, and respects the display limit', async () => {
    versions = [
      '0.2.0-beta.1.lite',
      '0.2.0-beta.2.lite',
      '0.2.0-lite',
      '0.2.0-lite',
      '0.2.1-beta.1.lite',
    ]
    manifest = new Set(versions)
    const range = await createUpdater().releaseNotesRange('0.2.1-beta.1.lite', {
      fromVersion: versions[0],
      limit: 2,
    })
    expect(versionsOf(range)).toEqual(['0.2.1-beta.1.lite', '0.2.0-lite'])
    expect(range.truncated).toBe(true)
  })

  it('still loads the target from its signed manifest when Atom is unavailable', async () => {
    feedStatus = 429
    manifest.add('0.2.0-lite')
    const range = await createUpdater().releaseNotesRange('0.2.0-lite', {
      fromVersion: '0.1.113-beta.9.lite',
    })
    expect(versionsOf(range)).toEqual(['0.2.0-lite'])
    expect(range.partial).toBe(true)
    expect(requests.every((url) => url.startsWith(RELEASES))).toBe(true)
  })

  describe('with nothing to reach (#10104)', () => {
    /** Leaves the notes of the versions in the cache file, then takes the network away. */
    async function cacheThenOffline(versions: string[]): Promise<void> {
      manifest = new Set(versions)
      const online = createUpdater()
      for (const version of versions) await online.releaseNotes(version)
      await online.flush()
      manifest.clear()
      feedStatus = 502
    }

    it.each([
      ['0.1.99', 19],
      ['0.1.100', 20],
    ])('shows the cached 0.1.80 on the way to %s, with %i missing', async (to, count) => {
      await cacheThenOffline(['0.1.80'])
      const range = await createUpdater().releaseNotesRange(to, { fromVersion: '0.1.79' })
      expect(versionsOf(range)).toEqual(['0.1.80'])
      expect(range.partial).toBe(true)
      expect(range.missing).toHaveLength(count)
      expect(range.missing).toEqual(patches(80 + count, 81))
      expect(range.truncated).toBeUndefined()
    })

    it('takes the newest versions that have notes, and calls older ones not shown', async () => {
      await cacheThenOffline(patches(90, 60).filter((version) => version !== '0.1.85'))
      const range = await createUpdater().releaseNotesRange('0.1.95', { fromVersion: '0.1.50' })
      expect(versionsOf(range)).toEqual(patches(90, 70).filter((v) => v !== '0.1.85'))
      expect(range.missing).toEqual([...patches(95, 91), '0.1.85'])
      expect(range.truncated).toBe(true)
    })
  })

  it('goes on to older versions of the manifest when newer ones are not there', async () => {
    manifest = new Set(patches(97, 40).filter((version) => version !== '0.1.90'))
    feedStatus = 502
    const range = await createUpdater().releaseNotesRange('0.1.97', { fromVersion: '0.1.38' })
    expect(versionsOf(range)).toEqual(patches(97, 77).filter((v) => v !== '0.1.90'))
    expect(range).toMatchObject({ missing: ['0.1.90'], truncated: true })
    expect(manifestCalls.some((url) => url.includes('/v0.1.70/'))).toBe(false)
  })
})
