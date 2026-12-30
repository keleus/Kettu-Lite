// Beta also follows signed Lite promotions. Older unsuffixed stable tags are not Lite releases.
import {
  STABLE_RELEASE_VERSION,
  compareReleaseVersions,
  GITHUB_RELEASES_LIST_API_URL,
  RELEASES_URL,
} from '@shared/updates'
import { readBody } from './read-body'
import { normalizeEtag } from './release-notes-cache'

const LIST_URL = `${GITHUB_RELEASES_LIST_API_URL}?per_page=30`
const MAX_PAGE_BYTES = 6 * 1024 * 1024
const TAG = /^v(\d+\.\d+\.\d+(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?)$/

export interface PrereleaseCache {
  etag: string | null
  version: string | null
}

function highestBetaCandidate(items: unknown[]): string | null {
  let highest: string | null = null
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const { draft, prerelease, tag_name: tag, html_url: link } = item as Record<string, unknown>
    if (draft !== false || typeof tag !== 'string' || tag.length > 65) continue
    if (link !== undefined && link !== `${RELEASES_URL}/tag/${tag}`) continue
    const version = TAG.exec(tag)?.[1]
    if (!version) continue
    const stableLite =
      prerelease === false && version.endsWith('-lite') && STABLE_RELEASE_VERSION.test(version)
    if (prerelease !== true && !stableLite) continue
    if (!highest || compareReleaseVersions(version, highest) > 0) highest = version
  }
  return highest
}

export async function latestBetaChannelVersion(
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  cache?: PrereleaseCache,
  refreshAt?: number,
): Promise<string | null> {
  for (let page = 1; page <= 5; page++) {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    }
    // An explicit desktop check must not reuse the last list through Chromium or a proxy.
    let url = page === 1 ? LIST_URL : `${LIST_URL}&page=${page}`
    if (refreshAt !== undefined) {
      url += `&noCache=${refreshAt.toString(32)}`
      headers['Cache-Control'] = 'no-cache'
    } else if (page === 1 && cache?.etag) headers['If-None-Match'] = cache.etag
    const response = await fetcher(url, {
      cache: 'no-store',
      redirect: 'error',
      headers,
    })
    if (response.status === 304 && refreshAt === undefined && page === 1 && cache?.etag) {
      void response.body?.cancel()
      return cache.version
    }
    if (!response.ok) {
      void response.body?.cancel()
      throw new Error(`GitHub Releases answered HTTP ${response.status}`)
    }
    const data = await readBody(response, MAX_PAGE_BYTES)
    if (!data) throw new Error('GitHub Releases response is too large')
    const items: unknown = JSON.parse(data.toString('utf8'))
    if (!Array.isArray(items)) throw new Error('Invalid GitHub Releases list')
    const version = highestBetaCandidate(items)
    if (version || !response.headers.get('link')?.includes('rel="next"')) {
      if (cache) {
        cache.etag = page === 1 ? normalizeEtag(response.headers.get('etag')) : null
        cache.version = version
      }
      return version
    }
  }
  return null
}
