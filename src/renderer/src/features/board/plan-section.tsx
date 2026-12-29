import { PlanChipPopoverContent } from '@renderer/features/session/plan-chip'
import type { SessionPlanState } from '@renderer/features/session/session-header-hooks'
import './plan-section.css'

/** Task progress steps embedded inside the Board's `plan` section above Terminals. */
export function BoardPlanSectionContent({
  sessionId,
  state,
  open,
}: {
  sessionId: string
  state: SessionPlanState
  open: boolean
}) {
  return <PlanChipPopoverContent sessionId={sessionId} state={state} open={open} embedded />
}
