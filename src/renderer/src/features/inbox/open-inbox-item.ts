import { rawSessionId } from '@shared/session-keys'
import { toast } from '@renderer/components/ui/toast'
import { useOverviewUiStore } from '@renderer/features/overview/overview-store'
import { i18n } from '@renderer/lib/i18n'
import { loadInboxForNotification, useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { useViewStore } from '@renderer/stores/view'
import { openInboxSender, useInboxUiStore } from './inbox-store'
import { inboxSenderHostKey, isItemVisibleInInbox, resolveItemSender } from './senders-model'

let latestClick = 0

/** Resolve the exact message before opening the reader, which otherwise reads its first row. */
export async function openInboxItem(
  itemId: string,
  hostId: string | null = null,
  sessionId?: string,
): Promise<void> {
  const click = ++latestClick
  const lookup = () => {
    const { byId, hosts } = useAgentInboxStore.getState()
    const item = byId[itemId]
    if (!item || (hosts[itemId] ?? null) !== hostId) return null
    if (sessionId && rawSessionId(item.sessionId) !== rawSessionId(sessionId)) return null
    return item
  }
  let item = lookup()
  if (!item) {
    const view = useViewStore.getState()
    const overview = useOverviewUiStore.getState()
    const ui = useInboxUiStore.getState()
    const result = await loadInboxForNotification(hostId)
    const current = useViewStore.getState()
    const selection = useInboxUiStore.getState()
    if (
      click !== latestClick ||
      current.main !== view.main ||
      current.settings.open !== view.settings.open ||
      useOverviewUiStore.getState().tab !== overview.tab ||
      useOverviewUiStore.getState().project !== overview.project ||
      selection.selectedInboxItemKey !== ui.selectedInboxItemKey ||
      selection.selectedSenderKey !== ui.selectedSenderKey ||
      selection.selectedMessageId !== ui.selectedMessageId ||
      selection.narrowOpened !== ui.narrowOpened
    ) {
      return
    }
    item = lookup()
    if (!item && !result.ok) {
      toast(i18n.t('common:deepLink.loadFailed'), undefined, { tone: 'warning' })
      return
    }
  }
  if (
    !item ||
    !isItemVisibleInInbox(
      item,
      useSessionsStore.getState().byId,
      useTasksStore.getState().summaries,
    )
  ) {
    toast(i18n.t('overview:inbox.unavailable'), undefined, { tone: 'warning' })
    return
  }
  openInboxSender(inboxSenderHostKey(hostId, resolveItemSender(item)), item.id)
}
