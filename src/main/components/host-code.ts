import type { Asset } from './archive.mts'

export interface HostPackage extends Asset {
  kind: 'agent' | 'remote'
  file: string
}

/** The supervisor reads this only at fork, including its normal crash recovery path. */
export class HostCode {
  active: HostPackage | null = null
  starting: Promise<void> | null = null
  private finish?: () => void

  constructor(private readonly failed: (attempt: HostPackage) => HostPackage | null) {}

  begin(): void {
    this.starting = new Promise((resolve) => {
      this.finish = resolve
    })
  }

  settled(): void {
    this.finish?.()
    this.finish = undefined
    this.starting = null
  }

  startupFailed(): void {
    if (this.active) this.active = this.failed(this.active)
    this.settled()
  }
}
