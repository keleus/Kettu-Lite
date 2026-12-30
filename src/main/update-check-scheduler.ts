// Keep the onboarding gate and the first check separate from periodic checks.
export interface UpdateCheckSchedulerDeps {
  firstCheckMs: number
  intervalMs: number
  isAllowed: () => boolean
  shouldCheck: (startup: boolean) => boolean
  runCheck: () => void
}

export class UpdateCheckScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly deps: UpdateCheckSchedulerDeps) {}

  schedule(immediate: boolean): void {
    if (!this.deps.isAllowed() || this.timer) return
    const tick = (startup: boolean): void => {
      this.timer = null
      if (!this.deps.isAllowed()) return
      this.timer = setTimeout(() => tick(false), this.deps.intervalMs)
      this.timer.unref?.()
      if (this.deps.shouldCheck(startup)) this.deps.runCheck()
    }
    if (immediate) return tick(true)
    this.timer = setTimeout(() => tick(true), this.deps.firstCheckMs)
    this.timer.unref?.()
  }

  clear(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
