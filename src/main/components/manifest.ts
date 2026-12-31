// The macOS release key authorizes all three code bundles. Keep its original signed bytes so
// a cached JSON file never becomes an authority for either a module path or an asset digest.
import { compareReleaseVersions, type UpdateChannel, type UpdateComponent } from '@shared/updates'
import { parse } from 'yaml'
import { verifyUpdateFile } from '../update-sources'
import { MAX_ARCHIVE, type Asset } from './archive.mts'

export const COMPONENTS: readonly UpdateComponent[] = ['ui', 'agent', 'remote']
const PART = '(?:0|[1-9][0-9]{0,4})'
const LITE_VERSION = new RegExp(
  '^' + [PART, PART, PART].join('[.]') + '-(?:lite|beta[.](?:0|[1-9][0-9]{0,8})[.]lite)$',
)
export type ComponentSet = Record<UpdateComponent, Asset> & {
  format: 1
  shell: string
  uiBridge?: string
}
export interface ReleaseProof {
  feed: string
  signature: string
}

export interface ComponentRelease {
  version: string
  channel: UpdateChannel
  components: ComponentSet
  proof: ReleaseProof
}

export interface ComponentPlan extends ComponentRelease {
  changed: UpdateComponent[]
  uiOnly?: true
}

export function validComponents(value: unknown): value is ComponentSet {
  if (!value || typeof value !== 'object') return false
  const parts = value as ComponentSet
  return (
    parts.format === 1 &&
    typeof parts.shell === 'string' &&
    /^[a-f0-9]{64}$/.test(parts.shell) &&
    (parts.uiBridge === undefined ||
      (typeof parts.uiBridge === 'string' && /^[a-f0-9]{64}$/.test(parts.uiBridge))) &&
    COMPONENTS.every((kind) => {
      const asset = parts[kind]
      return (
        asset &&
        Number.isSafeInteger(asset.size) &&
        asset.size > 0 &&
        asset.size <= MAX_ARCHIVE &&
        typeof asset.sha512 === 'string' &&
        asset.sha512.length === 88 &&
        Buffer.from(asset.sha512, 'base64').length === 64 &&
        Buffer.from(asset.sha512, 'base64').toString('base64') === asset.sha512
      )
    })
  )
}

export function readComponentRelease(
  proof: unknown,
  keys?: readonly string[],
): ComponentRelease | null {
  if (!proof || typeof proof !== 'object') return null
  const { feed, signature } = proof as ReleaseProof
  if (
    typeof feed !== 'string' ||
    feed.length > 350_000 ||
    typeof signature !== 'string' ||
    signature.length > 89
  )
    return null
  const data = Buffer.from(feed, 'base64')
  if (
    data.length > 256 * 1024 ||
    data.toString('base64') !== feed ||
    !verifyUpdateFile('latest-mac.yml', data, Buffer.from(signature), keys)
  )
    return null
  try {
    const { version, components } = parse(data.toString('utf8'), { maxAliasCount: 0 })
    if (typeof version !== 'string' || !LITE_VERSION.test(version) || !validComponents(components))
      return null
    return {
      version,
      components,
      channel: version.endsWith('-lite') ? 'stable' : 'beta',
      proof: { feed, signature },
    }
  } catch {
    return null
  }
}

/** Only renderer bytes can cross shell versions. An absent bridge never grants access. */
export function uiPlan(
  current: ComponentSet,
  version: string,
  channel: UpdateChannel,
  release: ComponentRelease,
): ComponentPlan | null {
  if (
    !current.uiBridge ||
    current.uiBridge !== release.components.uiBridge ||
    current.ui.sha512 === release.components.ui.sha512 ||
    (channel === 'stable' && release.channel !== 'stable') ||
    !(compareReleaseVersions(release.version, version) > 0)
  )
    return null
  return { ...release, changed: ['ui'], uiOnly: true }
}

export function componentPlan(
  current: ComponentSet,
  version: string,
  channel: UpdateChannel,
  release: ComponentRelease | null,
): ComponentPlan | null {
  if (
    !release ||
    (channel === 'stable' && release.channel !== 'stable') ||
    release.components.shell !== current.shell ||
    release.components.uiBridge !== current.uiBridge ||
    !(compareReleaseVersions(release.version, version) > 0)
  )
    return null
  const changed = COMPONENTS.filter(
    (kind) => current[kind].sha512 !== release.components[kind].sha512,
  )
  const { version: target, channel: targetChannel, components, proof } = release
  return { version: target, channel: targetChannel, components, proof, changed }
}

/** Offer the UI separately when applying everything would also replace a process. */
export function nextComponentPlan(
  current: ComponentSet,
  version: string,
  channel: UpdateChannel,
  release: ComponentRelease,
): ComponentPlan | null {
  const all = componentPlan(current, version, channel, release)
  if (all && all.changed.length <= 1) return all
  return uiPlan(current, version, channel, release) ?? all
}
