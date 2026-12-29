export interface DownloadProgressSample {
  total?: number
  delta?: number
  transferred?: number
  percent?: number
}

/**
 * Tracks monotonic byte progress for a single download attempt so duplicate zero-advance ticks do
 * not reset the stall watchdog indefinitely, while resetting cleanly if differential download falls
 * back to a full stream with a different total byte count.
 */
export class DownloadProgressTracker {
  private lastTotal: number | null = null
  private maxTransferred = 0
  private maxPercent = 0

  record(progress: DownloadProgressSample): { advanced: boolean; completed: boolean } {
    const total =
      typeof progress.total === 'number' && Number.isFinite(progress.total) && progress.total > 0
        ? progress.total
        : null
    const transferred =
      typeof progress.transferred === 'number' &&
      Number.isFinite(progress.transferred) &&
      progress.transferred >= 0
        ? progress.transferred
        : null
    const percent =
      typeof progress.percent === 'number' &&
      Number.isFinite(progress.percent) &&
      progress.percent >= 0
        ? progress.percent
        : null
    const delta =
      typeof progress.delta === 'number' && Number.isFinite(progress.delta) ? progress.delta : null

    if (total !== null) {
      if (this.lastTotal !== null && total !== this.lastTotal) {
        this.maxTransferred = 0
        this.maxPercent = 0
      }
      this.lastTotal = total
    }

    let advanced = false
    if (transferred !== null) {
      if (transferred > this.maxTransferred && (delta === null || delta >= 0)) {
        this.maxTransferred = transferred
        if (percent !== null && percent > this.maxPercent) {
          this.maxPercent = percent
        }
        advanced = true
      }
    } else if (percent !== null) {
      if (percent > this.maxPercent && (delta === null || delta > 0)) {
        this.maxPercent = percent
        advanced = true
      }
    }

    const completed =
      (percent !== null && percent >= 100) ||
      (total !== null && transferred !== null && transferred >= total)
    return { advanced, completed }
  }
}
