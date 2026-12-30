// Both automatic and manual checks use the same signed Lite feed. No upstream
// mirror list or saved rollout policy can select a different repository.

import type {
  CancellationToken,
  Provider,
  ResolvedUpdateFileInfo,
  UpdateFileInfo,
  UpdateInfo,
} from 'electron-updater'
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider'
import { STABLE_RELEASE_VERSION, type UpdateChannel } from '@shared/updates'
import { parse } from 'yaml'
import type { ComponentUpdates } from './components/updates'
import { t, tEnglish } from './i18n'
import type { Logger } from './log'
import { GitHubRateLimit } from './release-notes-range'
import { latestBetaChannelVersion, type PrereleaseCache } from './update-prerelease'
import type { DownloadFile } from './update-dmg'
import { compareVersions, errorMessage } from './update-state'
import {
  BUILT_IN_SOURCES,
  GITHUB_SOURCE,
  latestFileUrl,
  releaseFileUrl,
  SourceRun,
  SourcesFailed,
  verifyUpdateFile,
  type UpdateSource,
} from './update-sources'

// An update file is a few kilobytes.
const MAX_SMALL_FILE = 256 * 1024

export interface FeedDeps {
  /** The version running, which no source may offer to go back from. */
  current: string
  components?: Pick<ComponentUpdates, 'version' | 'checked'>
  userAgent: string
  log: Logger
  /** Active release channel (`'stable'` or `'beta'`); defaults to `'stable'` when omitted. */
  channel?(): UpdateChannel
  manual?(): boolean
  now?(): number
  githubRateLimit?: GitHubRateLimit
  /** Proxy-aware fetch for GitHub Beta channel discovery. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  /** A check found the update on `run.current`; downloads start there. */
  checked(run: SourceRun): void
  /** Only a successfully checked release may be downloaded. */
  downloadSource(): UpdateSource | null
  /** Hands over the provider's way to download one file, with the headers and proxy of a check. */
  downloader(download: DownloadFile): void
}

/** Why one source could not answer a check: it was not reached, or what it gave was not usable. */
class SourceError extends Error {
  /** The message in English, for logs; `message` is in the user's language. */
  readonly log: string

  constructor(
    message: string,
    readonly reached: boolean,
    log = message,
    readonly statusCode?: number,
  ) {
    super(message)
    this.log = log
  }
}

type SourceErrorKey =
  | 'updates.notYaml'
  | 'updates.noVersion'
  | 'updates.notSigned'
  | 'updates.versionMismatch'
  | 'updates.noFiles'
  | 'updates.tooLarge'
  | 'updates.noAnswer'

type Say = (key: string, params?: Record<string, string | number>) => string

/** A source's failure in the user's language, with the same words in English for the log. */
function sourceError(
  key: SourceErrorKey,
  params: Record<string, string | number>,
  reached: boolean,
): SourceError {
  return new SourceError((t as Say)(key, params), reached, (tEnglish as Say)(key, params))
}

// downloadToBuffer reports a plain Error while request() reports a typed HttpError.
function httpStatus(error: unknown): number | undefined {
  const status = (error as { statusCode?: unknown } | null)?.statusCode
  if (typeof status === 'number') return status
  const match =
    error instanceof Error && /^Cannot download "[^"]+", status (\d{3}):/.exec(error.message)
  return match ? Number(match[1]) : undefined
}

function rateLimited(status: number): SourceError {
  const key = 'updater.releaseNotesRateLimited'
  return new SourceError(t(key, { status }), true, tEnglish(key, { status }), status)
}

function isFileInfo(value: unknown): value is UpdateFileInfo {
  if (typeof value !== 'object' || value === null) return false
  const { url, sha512 } = value as Record<string, unknown>
  return typeof url === 'string' && url.length > 0 && typeof sha512 === 'string' && !!sha512
}

/** An update file's contents, with the release version it names. */
function readUpdateInfo(file: Buffer, name: string, expectedPrerelease?: string): UpdateInfo {
  let info: unknown
  try {
    info = parse(file.toString('utf8'))
  } catch (error) {
    throw sourceError('updates.notYaml', { name, reason: errorMessage(error) }, true)
  }
  const version = (info as Partial<UpdateInfo> | null)?.version
  if (
    typeof version !== 'string' ||
    (version !== expectedPrerelease && !STABLE_RELEASE_VERSION.test(version))
  ) {
    throw sourceError('updates.noVersion', { name }, true)
  }
  return info as UpdateInfo
}

/** A provider class on electron-updater's base, which only loads with it. */
export function sourcesProvider(
  Base: typeof Provider,
  Token: typeof CancellationToken,
  deps: FeedDeps,
) {
  const { log } = deps
  const limit = deps.githubRateLimit ?? new GitHubRateLimit(deps.now ?? Date.now)
  const betaCache: PrereleaseCache = { etag: null, version: null }

  return class SourcesProvider extends Base<UpdateInfo> {
    // electron-updater passes a custom provider its options and itself before these.
    constructor(_options: unknown, _updater: unknown, runtime: ProviderRuntimeOptions) {
      super(runtime)
      deps.downloader((url, destination, { signal, onProgress, sha512 }) => {
        const token = new Token()
        const cancel = (): void => token.cancel()
        signal.addEventListener('abort', cancel, { once: true })
        if (signal.aborted) cancel()
        return this.executor
          .download(new URL(url), destination, {
            headers: this.fileExtraDownloadHeaders,
            cancellationToken: token,
            ...(sha512 ? { sha512 } : {}),
            onProgress: ({ percent }) => onProgress(percent),
          })
          .then(() => undefined)
          .finally(() => {
            signal.removeEventListener('abort', cancel)
            token.dispose()
          })
      })
    }

    // GitHub answers one range per request.
    override get isUseMultipleRangeRequest(): boolean {
      return false
    }

    // No per-install header, such as electron-updater's staging id, goes to any source.
    override get fileExtraDownloadHeaders() {
      return { 'User-Agent': deps.userAgent, Accept: '*/*' }
    }

    override async getLatestVersion(): Promise<UpdateInfo> {
      const name = `${this.getDefaultChannelName()}.yml`
      const timeoutMs = BUILT_IN_SOURCES.connectTimeoutSeconds * 1000
      try {
        const info = await this.readUpdateFile(name, timeoutMs, deps.channel?.() === 'beta')
        // Electron compares against the installed shell. An applied component release may
        // already be newer than it, even after a channel change.
        if (
          !info ||
          (deps.components && compareVersions(info.version, deps.components.version) <= 0)
        )
          return { version: deps.current, files: [], path: '', sha512: '', releaseDate: '' }
        // electron-updater rejects downgrades. Never arm a download for an older manifest.
        if (compareVersions(info.version, deps.current) >= 0) {
          deps.checked(SourceRun.githubOnly(BUILT_IN_SOURCES.stallSeconds * 1000))
        }
        log.info(`Checked ${name} on ${GITHUB_SOURCE.url}: ${info.version}`)
        return info
      } catch (error) {
        const failure =
          error instanceof SourceError ? error : new SourceError(errorMessage(error), true)
        log.warn(`Could not check ${name} on ${GITHUB_SOURCE.url}: ${failure.log}`)
        throw new SourcesFailed(failure.message, !failure.reached, failure.log)
      }
    }

    override resolveFiles(info: UpdateInfo): ResolvedUpdateFileInfo[] {
      if (deps.downloadSource() !== GITHUB_SOURCE) throw new Error(t('updates.checkFirst'))
      return info.files.map((file) => ({
        url: new URL(releaseFileUrl(GITHUB_SOURCE, info.version, file.url)),
        info: file,
      }))
    }

    private async fetchMetadata(
      url: string,
      init: RequestInit,
      timeoutMs: number,
    ): Promise<Response> {
      const fetcher = deps.fetch ?? ((target, options) => fetch(target, options))
      try {
        return await fetcher(url, {
          ...init,
          redirect: init.redirect ?? 'error',
          headers: { ...init.headers, 'User-Agent': deps.userAgent },
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch (error) {
        throw new SourceError(errorMessage(error), false)
      }
    }

    private async readUpdateFile(
      name: string,
      timeoutMs: number,
      beta: boolean,
    ): Promise<UpdateInfo | null> {
      const source = GITHUB_SOURCE
      let file: Buffer
      let version: string
      if (beta) {
        const limited = limit.active()
        if (limited) throw rateLimited(limited)
        const candidate = await latestBetaChannelVersion(
          async (url, init) => {
            const response = await this.fetchMetadata(url, init, timeoutMs)
            if (response.status === 403 || response.status === 429) {
              void response.body?.cancel()
              limit.note(response)
              throw rateLimited(response.status)
            }
            return response
          },
          betaCache,
          deps.manual?.() ? (deps.now ?? Date.now)() : undefined,
        )
        if (!candidate) return null
        version = candidate
        file = await this.fetchSmall(releaseFileUrl(source, version, name), timeoutMs)
      } else {
        try {
          file = await this.fetchSmall(latestFileUrl(source, name), timeoutMs, { noCache: true })
        } catch (error) {
          // With no stable release GitHub redirects /latest to the release index.
          // Keep stable checks independent of the anonymous API quota.
          if (error instanceof SourceError && error.statusCode === 404) {
            const latest = await this.fetchMetadata(
              source.url + '/latest',
              { method: 'HEAD', redirect: 'manual' },
              timeoutMs,
            )
            void latest.body?.cancel()
            if (latest.status === 302 && latest.headers.get('location') === source.url) return null
          }
          throw error
        }
        version = readUpdateInfo(file, name).version
      }
      const signature = await this.fetchSmall(
        releaseFileUrl(source, version, name + '.sig'),
        timeoutMs,
      )
      if (!verifyUpdateFile(name, file, signature)) {
        // A stable release can change between reading latest and its pinned signature.
        if (beta) throw sourceError('updates.notSigned', { name }, true)
        file = await this.fetchSmall(releaseFileUrl(source, version, name), timeoutMs)
        if (!verifyUpdateFile(name, file, signature)) {
          throw sourceError('updates.notSigned', { name }, true)
        }
      }
      const info = readUpdateInfo(file, name, beta ? version : undefined)
      if (info.version !== version) {
        throw sourceError('updates.versionMismatch', { name, version, named: info.version }, true)
      }
      if (!Array.isArray(info.files) || info.files.length === 0 || !info.files.every(isFileInfo)) {
        throw sourceError('updates.noFiles', { name }, true)
      }
      if (name === 'latest-mac.yml') {
        deps.components?.checked(info, {
          feed: file.toString('base64'),
          signature: signature.toString('latin1'),
        })
      }
      return info
    }

    private async fetchSmall(
      url: string,
      timeoutMs: number,
      options?: { noCache?: boolean },
    ): Promise<Buffer> {
      const token = new Token()
      const timer = setTimeout(() => token.cancel(), timeoutMs)
      const noCache = options?.noCache === true
      const requestUrl = new URL(url)
      if (noCache) {
        requestUrl.searchParams.set('noCache', (deps.now?.() ?? Date.now()).toString(32))
      }
      const headers: Record<string, string> = { 'User-Agent': deps.userAgent }
      if (noCache) {
        headers['Cache-Control'] = 'no-cache'
        headers['Pragma'] = 'no-cache'
      }
      try {
        const bytes = await this.executor.downloadToBuffer(requestUrl, {
          headers,
          cancellationToken: token,
        })
        if (bytes.length > MAX_SMALL_FILE) throw sourceError('updates.tooLarge', { url }, true)
        return bytes
      } catch (error) {
        if (token.cancelled) {
          throw sourceError('updates.noAnswer', { url, seconds: timeoutMs / 1000 }, false)
        }
        if (error instanceof SourceError) throw error
        // An HTTP status, such as 404 for a release from before signing, means it was reached.
        const status = httpStatus(error)
        throw new SourceError(errorMessage(error), status !== undefined, undefined, status)
      } finally {
        clearTimeout(timer)
        token.dispose()
      }
    }
  }
}
