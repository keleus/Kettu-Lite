import { compareReleaseVersions, RELEASES_URL } from '@shared/updates'
import { readBody } from './read-body'
import { normalizeEtag } from './release-notes-cache'

export const RELEASES_ATOM_URL = RELEASES_URL + '.atom'
const MAX_FEED_BYTES = 6 * 1024 * 1024
// Atom does not identify prereleases. Early Lite betas omitted the final ".lite".
export const LITE_VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-lite|-beta\.\d{1,9}(?:\.lite)?)$/

export interface PrereleaseCache {
  etag: string | null
  version: string | null
}

type FetchReleases = (url: string, init: RequestInit) => Promise<Response>

// Only use the published tag links for discovery. Assets still require a pinned signature.
export async function liteReleaseVersions(
  fetcher: FetchReleases,
  cache?: PrereleaseCache,
  manual = false,
): Promise<string[]> {
  const headers: Record<string, string> = { Accept: 'application/atom+xml' }
  if (manual) {
    headers['Cache-Control'] = 'no-cache'
    headers.Pragma = 'no-cache'
  } else if (cache?.etag && cache.version) {
    headers['If-None-Match'] = cache.etag
  }
  const response = await fetcher(RELEASES_ATOM_URL, {
    cache: 'no-store',
    redirect: 'error',
    headers,
  })
  if (response.status === 304 && headers['If-None-Match'] && cache?.version) {
    return [cache.version]
  }
  if (response.status !== 200) {
    void response.body?.cancel()
    throw new Error(`GitHub release feed answered HTTP ${response.status}`)
  }
  const data = await readBody(response, MAX_FEED_BYTES)
  if (!data) throw new Error('GitHub release feed is too large')
  const xml = data.toString('utf8').trim()
  if (!/^(?:<\?xml [^<>]*\?>\s*)?<feed(?:\s[^<>]*)?>/.test(xml) || !xml.endsWith('</feed>')) {
    throw new Error('Invalid GitHub release feed')
  }
  const versions = new Set<string>()
  const prefix = RELEASES_URL + '/tag/v'
  for (const entry of xml.split('<entry>').slice(1)) {
    const end = entry.indexOf('</entry>')
    if (end < 0) throw new Error('Incomplete GitHub release feed')
    for (const [link] of entry.slice(0, end).matchAll(/<link\s[^<>]*>/g)) {
      if (!/\srel="alternate"/.test(link)) continue
      const href = /\shref="([^"]+)"/.exec(link)?.[1]
      if (!href?.startsWith(prefix)) continue
      const version = href.slice(prefix.length)
      if (LITE_VERSION.test(version)) versions.add(version)
    }
  }
  const sorted = [...versions].sort((a, b) => compareReleaseVersions(b, a))
  if (!sorted.length) throw new Error('No Lite releases in GitHub release feed')
  if (cache) {
    cache.etag = normalizeEtag(response.headers.get('etag'))
    cache.version = sorted[0]!
  }
  return sorted
}

export async function latestBetaChannelVersion(
  fetcher: FetchReleases,
  cache?: PrereleaseCache,
  manual = false,
): Promise<string> {
  return (await liteReleaseVersions(fetcher, cache, manual))[0]!
}
