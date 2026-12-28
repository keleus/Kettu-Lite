// Timestamp the checklist for the UI without adding messages to a turn.
import type { Patch, PlanEntry } from '@shared/thread'
import type { Live } from './live'

export function timedPlanPatch(live: Live, patch: Patch, updatedAt: number): Patch {
  if (live.replaying) return patch
  if (patch.op === 'entry.add' && patch.entry.kind === 'plan') {
    return { op: 'entry.add', entry: { ...patch.entry, updatedAt } }
  }
  if (patch.op === 'entry.update' && live.thread.byId[patch.id]?.kind === 'plan') {
    const changes: Partial<PlanEntry> = { ...(patch.changes as Partial<PlanEntry>), updatedAt }
    return { ...patch, changes }
  }
  return patch
}
