import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import {
  isActionableManualSkipReason,
  type FleetNodeSnapshot,
  type FleetSummary,
} from '@shared/fleet-updates'
import { shownSkippedVersion } from '@shared/updates'
import { Bar } from '@renderer/components/ui/bar'
import { Pill } from '@renderer/features/settings/controls'
import { componentNote } from './app-updates'
import { BetaChannelPill } from './beta-badges'
import { fleetErrorCause, fleetWaitingText } from './fleet-view-model'

function nodeTone(node: FleetNodeSnapshot): 'bad' | 'warn' | 'new' | null {
  if (node.phase === 'failed' || (node.phase === 'awaiting_confirmation' && Boolean(node.error))) {
    return 'bad'
  }
  if (
    node.phase === 'awaiting_confirmation' ||
    node.phase === 'awaiting_host' ||
    (node.phase === 'restarting' && node.restartTimedOut) ||
    isActionableManualSkipReason(node.skipReason) ||
    (node.phase === 'uptodate' && Boolean(node.status?.discardedInstallsOnQuit))
  ) {
    return 'warn'
  }
  if (node.phase === 'ready' || node.phase === 'ready_self_hold' || node.phase === 'available') {
    return 'new'
  }
  return null
}

function nodeSubtext(
  node: FleetNodeSnapshot,
  t: TFunction<'updates'>,
  summary: Pick<FleetSummary, 'shouldHoldSelfRestart' | 'selfRestartHoldHosts'>,
): string | null {
  switch (node.phase) {
    case 'available':
      return node.status?.components
        ? componentNote(node.status.components)
        : t('fleet.nodeAvailable')
    case 'checking':
      return t('fleet.nodeChecking')
    case 'downloading':
      return node.status?.state.kind === 'moving'
        ? t('app.moving')
        : t('app.downloading', { version: node.targetVersion ?? '' })
    case 'ready':
      if (node.status?.components) return componentNote(node.status.components)
      return t('releaseNotes.readyMeta')
    case 'ready_self_hold':
      if (node.status?.components)
        return componentNote(node.status.components, summary.shouldHoldSelfRestart)
      if (!summary.shouldHoldSelfRestart) {
        return t('releaseNotes.readyMeta')
      }
      return summary.selfRestartHoldHosts.length > 0
        ? t('fleet.subSelfHoldWaitingHosts', {
            hosts: summary.selfRestartHoldHosts.join(t('fleet.hostSeparator')),
          })
        : t('fleet.subSelfHoldWaiting')
    case 'waiting_idle':
      return fleetWaitingText(node, t)
    case 'awaiting_confirmation':
      if (node.error) return fleetErrorCause(node.error, t)
      return node.unsavedFiles > 0
        ? t('fleet.taskUnsavedSub')
        : node.backgroundTerminals > 0
          ? node.systemdCgroupKill
            ? t('fleet.taskBackgroundCgroupSub')
            : t('fleet.taskBackgroundSub')
          : node.busyTerminals > 0 || node.terminalDetails.length > 0
            ? t('fleet.taskBusyTerminalsSub')
            : t('fleet.taskBusySub')
    case 'awaiting_host': {
      const host = node.isSelf ? t('fleet.thisComputer') : node.name
      const hc = node.hostConfirmation
      if (hc?.kind === 'windows_system' || hc?.platform === 'win32') {
        return t('fleet.taskAuthWindows', { host })
      }
      if (hc?.kind === 'macos_authorization' || hc?.platform === 'darwin') {
        return t('fleet.taskAuthMac', { host })
      }
      return t('fleet.taskAuthGeneric', { host })
    }
    case 'restarting': {
      const host = node.isSelf ? t('fleet.thisComputer') : node.name
      return node.restartTimedOut ? t('fleet.taskTimeoutSub', { host }) : t('fleet.nodeRestarting')
    }
    case 'updated':
      return null
    case 'failed':
      return fleetErrorCause(node.error, t)
    case 'unknown':
      return t('fleet.nodeUnknown')
    case 'skipped':
      if (node.skipReason === 'version_skipped') {
        return node.status?.skippedInstallsOnQuit
          ? t('version.skippedInstalls')
          : t('version.skippedNote')
      }
      if (node.skipReason === 'container') return t('fleet.nodeContainer')
      if (node.skipReason === 'foreground') return t('fleet.nodeForeground')
      if (node.skipReason === 'old_daemon') return t('fleet.nodeOldDaemon')
      if (node.skipReason === 'link_only') return t('fleet.nodeLinkOnly')
      if (node.skipReason === 'development') return t('fleet.nodeDev')
      if (node.skipReason === 'package_manager') return t('fleet.nodePackageManager')
      if (node.skipReason === 'offline') return null
      return t('review.skipped')
    default:
      if (node.status?.discardedInstallsOnQuit) {
        return t('version.discardedInstalls', { version: node.status.discardedInstallsOnQuit })
      }
      return shownSkippedVersion(node.status)
        ? t('version.skippedVersion', { version: node.status?.skipped ?? '' })
        : null
  }
}

export function FleetNodeLabel({
  node,
  summary,
  beta,
}: {
  node: FleetNodeSnapshot
  summary: FleetSummary
  beta: boolean
}) {
  const { t } = useTranslation('updates')
  const { t: settings } = useTranslation('settings')
  const tone = nodeTone(node)
  const name = node.name || t('fleet.thisComputer')
  const updated = node.phase === 'updated'
  const from = updated ? node.updatedFrom || node.currentVersion : node.currentVersion
  const to = updated ? node.currentVersion : node.targetVersion
  const downloading = node.phase === 'downloading' && node.status?.state.kind === 'downloading'
  const detail = downloading ? null : nodeSubtext(node, t, summary)
  return (
    <div className="ui-sg-label k-fleet-node-label">
      <b className="k-fleet-node-title">
        {tone && <span className="k-dot" data-tone={tone} aria-hidden="true" />}
        <span className="truncate" title={name}>
          {name}
        </span>
        {node.isSelf && <Pill>{settings('hosts.self.badge')}</Pill>}
        {beta && <BetaChannelPill />}
      </b>
      <span className="k-fleet-ver k-fleet-transition" dir="ltr">
        <span>{from}</span>
        {to && to !== from && <span>→ {to}</span>}
      </span>
      {downloading ? (
        <span className="k-meter">
          <Bar
            className="k-meter__bar k-meter__bar--long"
            value={node.progress}
            label={t('fleet.nodeDownloading', {
              version: node.targetVersion ?? '',
              percent: node.progress ?? 0,
            })}
          />
          <span className="k-num">{node.progress}%</span>
        </span>
      ) : (
        detail && <small>{detail}</small>
      )}
    </div>
  )
}
