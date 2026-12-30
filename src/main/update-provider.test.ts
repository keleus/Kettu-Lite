import { generateKeyPairSync, sign } from 'node:crypto'
import type { CancellationToken, Provider } from 'electron-updater'
import { describe, expect, it, vi } from 'vitest'
import type { UpdateChannel } from '@shared/updates'
import type { Logger } from './log'
import { sourcesProvider } from './update-provider'
import { GITHUB_SOURCE, type SourceRun } from './update-sources'

const releaseKeys = vi.hoisted(() => [] as string[])

// The provider checks signatures with the built-in keys; these tests sign with their own.
vi.mock('./update-sources', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./update-sources')>()
  return {
    ...actual,
    verifyUpdateFile: (name: string, file: Uint8Array, signature: Uint8Array) =>
      actual.verifyUpdateFile(name, file, signature, releaseKeys),
  }
})

const release = generateKeyPairSync('ed25519')
releaseKeys.push(
  Buffer.from(release.publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64'),
)
const NAME = 'latest-mac.yml'
const KETTU = 'https://download.kettu.sh'
const GITHUB = GITHUB_SOURCE.url

const PRERELEASES = 'https://api.github.com/repos/keleus/Kettu-Lite/releases?per_page=30'
const PRE_VERSION = '0.2.3-beta.12'
const PRE = { tag_name: 'v' + PRE_VERSION, draft: false, prerelease: true }

function updateFile(version: string): Buffer {
  return Buffer.from(
    `version: ${version}\nfiles:\n  - url: Kettu-${version}.zip\n    sha512: c2hh\n`,
  )
}

function signatureOf(file: Buffer): Buffer {
  const message = Buffer.concat([Buffer.from(`${NAME}\n`), file])
  return Buffer.from(`${sign(null, message, release.privateKey).toString('base64')}\n`)
}

/** What each source serves as its latest release; a source left out answers 404 to everything. */
function served(latest: Record<string, string>): Map<string, Buffer> {
  const files = new Map<string, Buffer>()
  for (const [base, version] of Object.entries(latest)) {
    const file = updateFile(version)
    files.set(`${base}/latest/download/${NAME}`, file)
    files.set(`${base}/download/v${version}/${NAME}`, file)
    files.set(`${base}/download/v${version}/${NAME}.sig`, signatureOf(file))
  }
  return files
}

class FakeToken {
  cancelled = false
  cancel(): void {
    this.cancelled = true
  }
  dispose(): void {}
}

const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} }

interface DownloadRequest {
  url: string
  headers: Record<string, string>
}

function addSignedVersion(files: Map<string, Buffer>, base: string, version: string): void {
  const file = updateFile(version)
  files.set(`${base}/download/v${version}/${NAME}`, file)
  files.set(`${base}/download/v${version}/${NAME}.sig`, signatureOf(file))
}

interface CheckOptions {
  manual?: () => boolean
  channel?: UpdateChannel
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  failUrls?: RegExp[]
  bareHttpStatus?: number
}

function createProviderHarness(
  current: string,
  files: Map<string, Buffer>,
  options: CheckOptions = {},
) {
  const asked: DownloadRequest[] = []
  const executor = {
    downloadToBuffer: async (
      url: URL,
      opts?: { headers?: Record<string, string> },
    ): Promise<Buffer> => {
      asked.push({ url: url.href, headers: opts?.headers ?? {} })
      if (options.failUrls?.some((pattern) => pattern.test(url.href))) {
        throw new Error(`Network unreachable: ${url.href}`)
      }
      const cleanUrl = `${url.origin}${url.pathname}`
      const file = files.get(cleanUrl)
      if (file) return file
      if (options.bareHttpStatus) {
        throw new Error(`Cannot download "${url.href}", status ${options.bareHttpStatus}: `)
      }
      throw Object.assign(new Error(`HttpError: 404 Not Found ${url.href}`), { statusCode: 404 })
    },
  }
  class FakeProvider {
    protected readonly executor = executor
    protected getDefaultChannelName(): string {
      return 'latest-mac'
    }
  }
  let run: SourceRun | null = null
  const Sources = sourcesProvider(
    FakeProvider as unknown as typeof Provider,
    FakeToken as unknown as typeof CancellationToken,
    {
      current,
      userAgent: 'Kettu/test',
      log: quiet,
      channel: () => options.channel ?? 'stable',
      manual: options.manual,
      now: () => 1_700_000_000_000,
      fetch: options.fetch,
      checked: (r) => {
        run = r
      },
      downloadSource: () => run?.current ?? null,
      downloader: () => {},
    },
  )
  const provider = new Sources(null, null, {} as never)
  return {
    asked,
    async runCheck() {
      run = null
      const info = await provider.getLatestVersion()
      return {
        version: info.version,
        files: info.files,
        source: (run as SourceRun | null)?.current.id ?? null,
        downloads: run ? provider.resolveFiles(info).map((file) => file.url.href) : [],
        asked,
      }
    },
  }
}

async function check(current: string, files: Map<string, Buffer>, options: CheckOptions = {}) {
  return createProviderHarness(current, files, options).runCheck()
}

describe('Lite release requests', () => {
  it('uses only Lite for the manifest, its signature and the installation package', async () => {
    const lite = 'https://github.com/keleus/Kettu-Lite/releases'
    const files = served({ [lite]: '0.1.23', [KETTU]: '9.9.9' })
    const result = await check('0.1.20', files)
    expect(result.downloads).toEqual([`${lite}/download/v0.1.23/Kettu-0.1.23.zip`])
    expect(result.version).toBe('0.1.23')
    expect(result.asked.map(({ url }) => url.split('?')[0])).toEqual([
      `${lite}/latest/download/${NAME}`,
      `${lite}/download/v0.1.23/${NAME}.sig`,
    ])
  })
})

describe('signed Lite feed', () => {
  it('bypasses stale caches only for the mutable latest manifest', async () => {
    const { asked } = await check('0.1.20', served({ [GITHUB]: '0.1.23' }))
    expect(asked[0]?.url).toContain(`/latest/download/${NAME}?noCache=`)
    expect(asked[0]?.headers).toMatchObject({ 'Cache-Control': 'no-cache', Pragma: 'no-cache' })
    expect(asked[1]?.url).toBe(`${GITHUB}/download/v0.1.23/${NAME}.sig`)
    expect(asked[1]?.headers).not.toHaveProperty('Cache-Control')
  })

  it.each([undefined, 404])(
    'recognizes an empty stable feed with HTTP error style %s',
    async (bareHttpStatus) => {
      const harness = createProviderHarness('0.1.20', served({ [KETTU]: '9.9.9' }), {
        bareHttpStatus,
        fetch: async (url, init) => {
          expect(url).toBe(GITHUB + '/latest')
          expect(init.redirect).toBe('manual')
          expect(init.method).toBe('HEAD')
          return Response.redirect(GITHUB)
        },
      })
      expect(await harness.runCheck()).toMatchObject({ version: '0.1.20', downloads: [] })
      expect(harness.asked.map(({ url }) => url.split('?')[0])).toEqual([
        `${GITHUB}/latest/download/${NAME}`,
      ])
    },
  )

  it.each([GITHUB + '/tag/v0.1.21', 'https://github.com/KettuAI/Kettu/releases'])(
    'reports a missing manifest for a nonempty or moved repository (%s)',
    async (location) => {
      const harness = createProviderHarness('0.1.20', new Map(), {
        bareHttpStatus: 404,
        fetch: async () => Response.redirect(location),
      })
      await expect(harness.runCheck()).rejects.toMatchObject({ githubUnreachable: false })
    },
  )

  it('never treats a failed download as an empty stable feed', async () => {
    const fetch = vi.fn(async () => Response.redirect(GITHUB))
    await expect(check('0.1.20', new Map(), { bareHttpStatus: 503, fetch })).rejects.toMatchObject({
      githubUnreachable: false,
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([403, 429])(
    'respects a GitHub API rate limit (%s) without trying stable',
    async (status) => {
      const fetch = vi.fn(
        async () => new Response(null, { status, headers: { 'retry-after': '45' } }),
      )
      const harness = createProviderHarness('0.1.20', served({ [GITHUB]: '9.9.9' }), {
        channel: 'beta',
        fetch,
      })
      for (let i = 0; i < 2; i++) {
        await expect(harness.runCheck()).rejects.toMatchObject({
          githubUnreachable: false,
          message: expect.stringMatching(/rate limit/i),
        })
      }
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(harness.asked).toHaveLength(0)
    },
  )

  it('does not fall back when GitHub is unreachable', async () => {
    const harness = createProviderHarness('0.1.20', served({ [KETTU]: '9.9.9' }), {
      failUrls: [/github\.com/],
    })
    await expect(harness.runCheck()).rejects.toMatchObject({ githubUnreachable: true })
    expect(harness.asked).toHaveLength(1)
  })

  it('does not arm an older release for download', async () => {
    const result = await check('0.1.20', served({ [GITHUB]: '0.1.19' }))
    expect(result.source).toBeNull()
    expect(result.downloads).toEqual([])
  })

  it('requires the signature of the exact version', async () => {
    const files = served({ [GITHUB]: '0.1.23', [KETTU]: '0.1.23' })
    files.delete(`${GITHUB}/download/v0.1.23/${NAME}.sig`)
    const harness = createProviderHarness('0.1.20', files)
    await expect(harness.runCheck()).rejects.toThrow()
    expect(harness.asked.every(({ url }) => url.startsWith(GITHUB))).toBe(true)
  })

  it('recovers a stale latest manifest only with a verified file in the same Lite release', async () => {
    const files = served({ [GITHUB]: '0.1.23' })
    const stale = Buffer.concat([updateFile('0.1.23'), Buffer.from('note: unsigned')])
    files.set(`${GITHUB}/latest/download/${NAME}`, stale)
    const result = await check('0.1.20', files)
    expect(result.source).toBe('github')
    expect(result.asked.at(-1)?.url).toBe(`${GITHUB}/download/v0.1.23/${NAME}`)
    files.set(`${GITHUB}/download/v0.1.23/${NAME}`, stale)
    await expect(check('0.1.20', files)).rejects.toThrow()
  })

  it('rejects an otherwise signed stable file that names a different version', async () => {
    const files = served({ [GITHUB]: '0.1.23' })
    const other = updateFile('0.1.24')
    files.set(`${GITHUB}/download/v0.1.23/${NAME}`, other)
    files.set(`${GITHUB}/download/v0.1.23/${NAME}.sig`, signatureOf(other))
    await expect(check('0.1.20', files)).rejects.toThrow()
  })

  it('accepts signed Lite updates on their own channel and preserves the full version', async () => {
    const beta = '0.1.113-beta.5.lite'
    const stable = '0.1.113-lite'
    const files = served({ [GITHUB]: beta })
    const next = await check('0.1.113-beta.4', files, {
      channel: 'beta',
      fetch: async () => Response.json([{ ...PRE, tag_name: 'v' + beta }]),
    })
    expect(next.downloads).toEqual([`${GITHUB}/download/v${beta}/Kettu-${beta}.zip`])
    await expect(check('0.1.113-beta.4', files)).rejects.toThrow()
    const final = await check(beta, served({ [GITHUB]: stable }))
    expect(final.downloads).toEqual([`${GITHUB}/download/v${stable}/Kettu-${stable}.zip`])
  })

  it('offers a newer signed Lite stable release to a beta installation', async () => {
    const beta = '0.2.0-beta.1.lite'
    const stable = '0.2.0-lite'
    const files = served({ [GITHUB]: stable })
    const options = {
      channel: 'beta' as const,
      fetch: async () =>
        Response.json([
          { ...PRE, tag_name: 'v' + beta },
          { ...PRE, tag_name: 'v' + stable, prerelease: false },
          { ...PRE, tag_name: 'v0.3.0-lite', prerelease: false, draft: true },
        ]),
    }
    const result = await check(beta, files, options)
    expect(result.downloads).toEqual([`${GITHUB}/download/v${stable}/Kettu-${stable}.zip`])
    files.delete(`${GITHUB}/download/v${stable}/${NAME}.sig`)
    await expect(check(beta, files, options)).rejects.toThrow()
  })

  it('keeps a signed prerelease out of stable even if returned by latest', async () => {
    await expect(check('0.1.20', served({ [GITHUB]: PRE_VERSION }))).rejects.toThrow()
  })

  it('rejects a prerelease file with an invalid signature without querying another feed', async () => {
    const files = served({ [GITHUB]: PRE_VERSION, [KETTU]: '9.9.9' })
    files.set(`${GITHUB}/download/v${PRE_VERSION}/${NAME}.sig`, Buffer.from('invalid'))
    const harness = createProviderHarness('0.1.20', files, {
      channel: 'beta',
      fetch: async () => Response.json([PRE]),
    })
    await expect(harness.runCheck()).rejects.toThrow()
    expect(harness.asked.map(({ url }) => url)).toEqual([
      `${GITHUB}/download/v${PRE_VERSION}/${NAME}`,
      `${GITHUB}/download/v${PRE_VERSION}/${NAME}.sig`,
    ])
  })

  it('ignores drafts, mislabeled versions and other repositories on the beta channel', async () => {
    const harness = createProviderHarness('0.1.20', served({ [GITHUB]: PRE_VERSION }), {
      channel: 'beta',
      fetch: async (url) => {
        expect(url).toBe(PRERELEASES)
        return Response.json([
          { ...PRE, draft: true },
          { ...PRE, prerelease: false },
          { ...PRE, tag_name: 'v0.1.6/../../x' },
          {
            ...PRE,
            tag_name: 'v0.1.8',
            html_url: 'https://github.com/KettuAI/Kettu/releases/tag/v0.1.8',
          },
        ])
      },
    })
    const result = await harness.runCheck()
    expect(result.version).toBe('0.1.20')
    expect(result.downloads).toEqual([])
    expect(harness.asked).toHaveLength(0)
  })

  it('accepts a numeric tag only if GitHub marks the release as a prerelease', async () => {
    const result = await check('0.1.20', served({ [GITHUB]: '0.2.1' }), {
      channel: 'beta',
      fetch: async () =>
        Response.json([
          { ...PRE, tag_name: 'v0.2.1' },
          { ...PRE, tag_name: 'v0.2.2', prerelease: false },
        ]),
    })
    expect(result.version).toBe('0.2.1')
  })

  it('refreshes the beta list on a manual check and still requires a signed manifest', async () => {
    const files = served({ [GITHUB]: PRE_VERSION })
    const newer = '0.2.3-beta.13.lite'
    addSignedVersion(files, GITHUB, newer)
    let manual = false
    const harness = createProviderHarness(PRE_VERSION, files, {
      channel: 'beta',
      manual: () => manual,
      fetch: async (url, init) => {
        if (!manual) return Response.json([PRE], { headers: { etag: 'W/"old"' } })
        expect(url).toBe(`${PRERELEASES}&noCache=${(1_700_000_000_000).toString(32)}`)
        expect(new Headers(init.headers).has('if-none-match')).toBe(false)
        expect(init.cache).toBe('no-store')
        return Response.json([{ ...PRE, tag_name: 'v' + newer }])
      },
    })
    expect((await harness.runCheck()).version).toBe(PRE_VERSION)
    manual = true
    expect((await harness.runCheck()).version).toBe(newer)
    files.delete(`${GITHUB}/download/v${newer}/${NAME}.sig`)
    await expect(harness.runCheck()).rejects.toThrow()
  })

  it('checks published prereleases with an ETag, then verifies the pinned manifest on every check', async () => {
    const files = new Map<string, Buffer>()
    addSignedVersion(files, GITHUB, PRE_VERSION)
    const requests: string[] = []
    const harness = createProviderHarness('0.2.3-beta.9', files, {
      channel: 'beta',
      fetch: async (url, init) => {
        expect(init.redirect).toBe('error')
        requests.push(url)
        expect(url).toBe(PRERELEASES)
        if (new Headers(init.headers).get('if-none-match') === 'W/"run-12"')
          return new Response(null, { status: 304 })
        return Response.json(
          [
            { ...PRE, tag_name: 'v0.2.2-lite', prerelease: false },
            { ...PRE, draft: true, tag_name: 'v8.0.0' },
            PRE,
            { ...PRE, tag_name: 'v0.2.3-beta.10' },
          ],
          { headers: { etag: 'W/"run-12"' } },
        )
      },
    })
    const result = await harness.runCheck()
    expect(result.version).toBe(PRE_VERSION)
    expect(result.downloads).toEqual([
      `${GITHUB}/download/v${PRE_VERSION}/Kettu-${PRE_VERSION}.zip`,
    ])
    files.delete(`${GITHUB}/download/v${PRE_VERSION}/${NAME}.sig`)
    await expect(harness.runCheck()).rejects.toThrow()
    expect(requests).toEqual([PRERELEASES, PRERELEASES])
    expect(harness.asked).toHaveLength(4)
  })
})
