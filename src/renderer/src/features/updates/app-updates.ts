import {
  isUpdateSilenced,
  isUpdateSkipped,
  type UpdateComponent,
  type UpdateStatus,
} from '@shared/updates'
import { i18n } from '@renderer/lib/i18n'

export function updateErrorDetail(message: string): string {
  const failure = /^GitHub release feed answered HTTP (\d{3})$/.exec(message)
  return failure ? i18n.t('updates:fleet.releaseFeedError', { status: failure[1] }) : message
}

export function componentNote(parts: UpdateComponent[], waiting = false): string {
  if (!Array.isArray(parts) || !parts.length) return i18n.t('updates:app.noRestart')
  const items: string[] = []
  if (parts.includes('ui')) {
    if (parts.length === 1) return i18n.t(waiting ? 'updates:app.uiWaiting' : 'updates:app.ui')
    items.push(i18n.t('updates:app.uiPart'))
  }
  if (parts.includes('agent')) {
    if (parts.length === 1)
      return i18n.t(waiting ? 'updates:app.agentWaiting' : 'updates:app.agent')
    items.push(i18n.t('updates:app.agentPart'))
  }
  if (parts.includes('remote')) {
    if (parts.length === 1)
      return i18n.t(waiting ? 'updates:app.remoteWaiting' : 'updates:app.remote')
    items.push(i18n.t('updates:app.remotePart'))
  }
  const list = { parts: items.join(i18n.t('updates:fleet.hostSeparator')) }
  if (waiting) return i18n.t('updates:app.mixedWaiting', list)
  const notes = [i18n.t('updates:app.mixed', list)]
  if (parts.includes('remote')) notes.push(i18n.t('updates:app.reconnect'))
  if (parts.includes('agent')) notes.push(i18n.t('updates:app.waitForSessions'))
  return notes.join(' ')
}

export function componentCard(parts: UpdateComponent[], waiting = false) {
  const kind = Array.isArray(parts) && parts.length === 1 ? parts[0] : null
  const title =
    kind === 'ui'
      ? i18n.t('updates:app.shortUi')
      : kind === 'agent'
        ? i18n.t('updates:app.shortAgent')
        : kind === 'remote'
          ? i18n.t('updates:app.shortRemote')
          : i18n.t('updates:app.shortMixed')
  const note = waiting
    ? i18n.t('updates:app.shortWaiting')
    : kind === 'agent'
      ? i18n.t('updates:app.shortIdle')
      : Array.isArray(parts) && parts.includes('remote')
        ? i18n.t('updates:app.shortReconnect')
        : i18n.t('updates:app.shortLive')
  return {
    title,
    note,
    action: i18n.t(waiting ? 'updates:app.shortManage' : 'updates:app.shortApply'),
  }
}

/** The app's update notice, shown only when there is something to do. */
export type AppUpdateNotice =
  // waiting: the restart waits for this many working sessions to finish.
  | {
      kind: 'ready'
      version: string
      waiting: number | null
      components?: UpdateComponent[]
      beta?: boolean
    }
  // moves: Update moves the app to Applications first, off a read-only volume or, with
  // offSystemVolume, off a disk other than the startup disk.
  | {
      kind: 'available'
      version: string
      components?: UpdateComponent[]
      moves: boolean
      offSystemVolume?: true
      beta?: boolean
    }
  | { kind: 'moving'; version: string; beta?: boolean }
  | { kind: 'link'; version: string; beta?: boolean }
  | { kind: 'downloading'; version: string; percent: number; beta?: boolean }
  | { kind: 'updated'; version: string; from: string; beta?: boolean }

export function appUpdateNotice(
  status: UpdateStatus | null,
  updatedSeen: boolean,
  isLocalBeta = false,
): AppUpdateNotice | null {
  if (!status) return null
  const { state } = status
  const beta = status.channel === 'beta'
  if (state.kind === 'moving') {
    return { kind: 'moving', version: state.version, ...(beta ? { beta: true } : {}) }
  }
  // A newer release replacing a ready update keeps its notice up as the download.
  if (
    state.kind === 'downloading' &&
    (state.manual || (state.replaces && !isUpdateSkipped(status, state.replaces))) &&
    !isUpdateSilenced(status, state.version)
  )
    return {
      kind: 'downloading',
      version: state.version,
      percent: state.percent,
      ...(beta ? { beta: true } : {}),
    }
  if (state.kind === 'ready' && !isUpdateSilenced(status, state.version))
    return {
      kind: 'ready',
      version: state.version,
      components: status.components,
      waiting: status.restartWhenIdle
        ? status.restartWhenIdle.sessions + (status.restartWhenIdle.terminals ?? 0)
        : null,
      ...(beta ? { beta: true } : {}),
    }
  if (state.kind === 'available' && !isUpdateSilenced(status, state.version)) {
    return state.mode === 'install'
      ? {
          kind: 'available',
          version: state.version,
          components: status.components,
          moves: status.readOnly,
          ...(status.offSystemVolume ? { offSystemVolume: true } : {}),
          ...(beta ? { beta: true } : {}),
        }
      : { kind: 'link', version: state.version, ...(beta ? { beta: true } : {}) }
  }
  if (
    status.updatedFrom &&
    !updatedSeen &&
    state.kind === 'idle' &&
    (!status.phase || status.phase === 'idle') &&
    !status.outcome
  )
    return {
      kind: 'updated',
      version: status.current,
      from: status.updatedFrom,
      ...(beta || isLocalBeta ? { beta: true } : {}),
    }
  return null
}

export type AppUpdateAction = 'restart' | 'update' | 'download' | 'whats-new'

/** What the card and the review list say of the app's update in each state. */
export interface AppUpdateText {
  /** The card's first line: "Kettu 0.3.0 is ready". */
  title: string
  /** The card's second line. */
  note: string
  /** The review list's line under the name and versions. */
  rowNote: string
  /** Null while it downloads or moves, which nothing but its own corner stops. */
  action: AppUpdateAction | null
  actionLabel: string
  /** The page an action opens in the browser; the actions that run here have none. */
  href: string | null
}

/** The app's update in words, with its one action. */
export function appUpdateText(notice: AppUpdateNotice): AppUpdateText {
  const { version } = notice
  const text = (
    title: string,
    note: string,
    rowNote: string,
    action: AppUpdateAction | null,
    actionLabel = '',
    href: string | null = null,
  ): AppUpdateText => ({ title, note, rowNote, action, actionLabel, href })
  switch (notice.kind) {
    case 'ready': {
      const { waiting, components } = notice
      if (components) {
        const card = componentCard(components, waiting !== null)
        return text(
          card.title,
          card.note,
          componentNote(components, waiting !== null),
          'restart',
          card.action,
        )
      }
      const waitingNote =
        waiting === null
          ? null
          : waiting > 0
            ? i18n.t('updates:app.waiting', { count: waiting })
            : i18n.t('updates:app.waitingSoon')
      return text(
        i18n.t('updates:app.ready', { version }),
        waitingNote ?? i18n.t('updates:app.readyNote'),
        waitingNote ?? i18n.t('updates:app.readyRow'),
        'restart',
        i18n.t('updates:app.restart'),
      )
    }
    case 'available': {
      if (notice.components) {
        const card = componentCard(notice.components)
        return text(
          card.title,
          card.note,
          componentNote(notice.components),
          'update',
          i18n.t('updates:app.update'),
        )
      }
      const note = i18n.t(
        notice.offSystemVolume
          ? 'updates:app.moveDiskNote'
          : notice.moves
            ? 'updates:app.moveNote'
            : 'updates:app.updateNote',
      )
      return text(
        i18n.t('updates:app.available', { version }),
        note,
        note,
        'update',
        i18n.t('updates:app.update'),
      )
    }
    case 'link': {
      const note = i18n.t('updates:app.downloadNote')
      return text(
        i18n.t('updates:app.available', { version }),
        note,
        note,
        'download',
        i18n.t('updates:app.download'),
      )
    }
    case 'updated':
      return text(
        i18n.t('updates:app.updated', { version }),
        i18n.t('updates:app.updatedNote', { version: notice.from }),
        i18n.t('updates:app.updatedNote', { version: notice.from }),
        'whats-new',
        i18n.t('updates:whatsNew'),
      )
    case 'downloading':
      return text(
        i18n.t('updates:app.installing'),
        i18n.t('updates:app.downloading', { version }),
        i18n.t('updates:app.downloadingRow', { percent: notice.percent }),
        null,
      )
    case 'moving': {
      const note = i18n.t('updates:app.moving')
      return text(i18n.t('updates:app.installing'), note, note, null)
    }
  }
}
