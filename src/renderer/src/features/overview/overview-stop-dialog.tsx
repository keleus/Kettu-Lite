import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@renderer/components/ui/alert-dialog'
import { Button } from '@renderer/components/ui/button'
import { Spinner } from '@renderer/components/ui/spinner'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage, host, taskHost } from '@renderer/lib/host'
import { useTasksStore } from '@renderer/stores/tasks'
import type { OverviewWorkItem } from './overview-model'

export function OverviewStopDialog({
  item,
  onClose,
}: {
  item: OverviewWorkItem
  onClose: () => void
}) {
  const { t } = useTranslation('overview')
  const [busy, setBusy] = useState(false)
  const flow = item.kind === 'flow'
  const title = t(
    flow ? 'overview.stopDialog.singleFlowTitle' : 'overview.stopDialog.singleSessionTitle',
    { title: item.title },
  )
  const description = t(
    flow ? 'overview.stopDialog.singleFlowBody' : 'overview.stopDialog.singleSessionBody',
  )

  const handleConfirm = async () => {
    if (busy) return
    setBusy(true)
    try {
      if (flow) {
        await useTasksStore
          .getState()
          .request(taskHost(item.id), () => host('tasks.cancel', { taskId: item.id }))
      } else {
        await host('sessions.cancel', { sessionId: item.id })
      }
      onClose()
    } catch (caught) {
      setBusy(false)
      toast(
        t('overview.toast.stopFailed', { names: item.title, error: errorMessage(caught) }),
        undefined,
        { tone: 'warning' },
      )
    }
  }

  return (
    <AlertDialog
      protected
      surface="confirm"
      open
      onOpenChange={(next) => {
        if (!next && !busy) onClose()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>
            {t('overview.stopDialog.keepGoing')}
          </AlertDialogCancel>
          <Button
            size="md"
            variant="destructive"
            disabled={busy}
            onClick={() => void handleConfirm()}
          >
            {busy && <Spinner data-icon="inline-start" />}
            {t('overview.actions.stop')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
