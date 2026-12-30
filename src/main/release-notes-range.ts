import {
  compareReleaseVersions,
  isPrereleaseVersion,
  parseReleaseVersion,
  type ReleaseNotes,
  type ReleaseNotesRange,
} from '@shared/updates'

const MANIFEST_BATCH_SIZE = 5
const MAX_PATCHES = 60

/** Only infer unpublished gaps outside the recent feed, and never probe an unbounded range. */
export function unreadPatchVersions(
  fromVersion: string,
  toVersion: string,
  oldestSeen: string | null,
): string[] | null {
  const from = parseReleaseVersion(fromVersion)
  const to = parseReleaseVersion(toVersion)
  if (!from || !to || isPrereleaseVersion(fromVersion) || isPrereleaseVersion(toVersion))
    return null
  if (
    from.major !== to.major ||
    from.minor !== to.minor ||
    to.patch - from.patch > MAX_PATCHES ||
    !Number.isSafeInteger(to.patch)
  )
    return null
  const suffix = toVersion.endsWith('-lite') ? '-lite' : ''
  const unread: string[] = []
  for (let patch = to.patch - 1; patch > from.patch; patch--) {
    const version = `${to.major}.${to.minor}.${patch}${suffix}`
    if (!oldestSeen || compareReleaseVersions(version, oldestSeen) < 0) unread.push(version)
  }
  return unread
}

/**
 * Reads versions a few at a time, newest first, and stops when a whole batch had no answer or
 * `enough` says that no version from the given one down is needed.
 */
export async function readReleaseManifests(
  versions: readonly string[],
  read: (version: string) => Promise<ReleaseNotes | null>,
  enough: (next: string, found: readonly ReleaseNotes[]) => boolean,
): Promise<ReleaseNotes[]> {
  const found: ReleaseNotes[] = []
  for (let start = 0; start < versions.length; start += MANIFEST_BATCH_SIZE) {
    if (enough(versions[start]!, found)) break
    const batch = await Promise.all(
      versions.slice(start, start + MANIFEST_BATCH_SIZE).map((v) => read(v).catch(() => null)),
    )
    const answered = batch.filter((item) => item !== null)
    if (answered.length === 0) break
    found.push(...answered)
  }
  return found
}

/**
 * Builds the range from the newest `limit` versions that were read, newest first. `missing` holds
 * the versions known to be absent, which take none of those places, or null when some may be absent
 * without it being known which.
 */
export function buildReleaseNotesRange(
  fromVersion: string,
  toVersion: string,
  limit: number,
  releases: ReadonlyMap<string, ReleaseNotes>,
  missing: readonly string[] | null,
  truncated: boolean,
): ReleaseNotesRange {
  const newestFirst = (versions: Iterable<string>): string[] =>
    [...versions].sort((a, b) => compareReleaseVersions(b, a))
  const read = newestFirst(releases.keys())
  const shown = read.slice(0, limit)
  const absent = newestFirst(new Set(missing ?? [])).filter((version) => !releases.has(version))
  // With every place taken, what is older than the last one is left out rather than missing.
  const oldest = shown.length === limit ? shown.at(-1) : undefined
  const shownMissing =
    oldest === undefined
      ? absent
      : absent.filter((version) => compareReleaseVersions(version, oldest) > 0)
  const leftOut = read.length > shown.length || absent.length > shownMissing.length
  return {
    fromVersion,
    toVersion,
    releases: shown.flatMap((version) => releases.get(version) ?? []),
    ...(missing === null || shownMissing.length > 0 ? { partial: true } : {}),
    ...(shownMissing.length > 0 ? { missing: shownMissing } : {}),
    ...(truncated || leftOut ? { truncated: true } : {}),
  }
}
