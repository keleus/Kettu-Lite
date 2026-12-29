import { isLocalHost } from '@shared/remote/address'
import type { RelayGroup } from '@shared/remote/relay'
import type { DataLaneRouteKind } from './data-lane'
import type { Via } from './dial'

/** Live Control Lane capability and route metadata for a known host. */
export interface HostRouteInfo {
  online: boolean
  supportsDataLane: boolean
  supportsP2p: boolean
  onOfficialRelay: boolean
  onBlockedRdRelay: boolean
  routeKind: DataLaneRouteKind | null
}

/** Classifies an established Control or Data Lane transport path into a `DataLaneRouteKind`. */
export function classifyRouteKind(
  via: Via,
  options: {
    ssh: boolean
    onCloudRelay: boolean
    cloudGroup: RelayGroup | 'main' | null
  },
): DataLaneRouteKind {
  if (options.ssh) return 'ssh'
  if ('peer' in via) return 'p2p'
  if ('relay' in via) {
    if (!options.onCloudRelay) return 'own-relay'
    if (options.cloudGroup === 'main') return 'main-relay'
    if (options.cloudGroup === 'community') return 'community-relay'
    return 'official-relay'
  }
  return isLocalHost(via.address.host) ? 'lan-direct' : 'direct'
}
