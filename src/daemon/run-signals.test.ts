import { afterEach, describe, expect, it, vi } from 'vitest'
import { DAEMON_SHUTDOWN_TIMEOUTS, runBoundedDaemonStop, type DaemonStopSteps } from './run-signals'

afterEach(() => {
  vi.useRealTimers()
})

describe('runBoundedDaemonStop', () => {
  function fixture() {
    const events: string[] = []
    const warn = vi.fn()
    const steps = {
      flushConfigSync: vi.fn(async () => {}),
      stopSyncAndAccount: vi.fn(),
      stopRelayEnv: vi.fn(async () => {}),
      flushAccount: vi.fn(async () => {}),
      disposeNativePlugins: vi.fn(async () => {}),
      stopHosts: vi.fn(async () => {
        events.push('hosts')
      }),
      flushStores: vi.fn(async () => {
        events.push('stores')
      }),
      releaseControl: vi.fn(async () => {
        events.push('control')
      }),
    } satisfies DaemonStopSteps
    const stop = () => runBoundedDaemonStop(steps, DAEMON_SHUTDOWN_TIMEOUTS, { warn })
    return { steps, stop, events, warn }
  }

  it.each(['flushConfigSync', 'stopSyncAndAccount'] as const)(
    'continues after %s fails and preserves the original error',
    async (step) => {
      const { steps, stop, events, warn } = fixture()
      const failure = new Error('sync failed')
      if (step === 'flushConfigSync') steps.flushConfigSync.mockRejectedValue(failure)
      else
        steps.stopSyncAndAccount.mockImplementation(() => {
          throw failure
        })

      await expect(stop()).rejects.toBe(failure)
      for (const fn of Object.values(steps)) expect(fn).toHaveBeenCalledOnce()
      expect(events).toEqual(['hosts', 'stores', 'control'])
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('sync failed'))
    },
  )

  it('waits for the hosts before flushing stores even if a parallel step rejects', async () => {
    vi.useFakeTimers()
    const { steps, stop, events } = fixture()
    const failure = new Error('account failed')
    steps.flushAccount.mockRejectedValue(failure)
    steps.stopHosts.mockImplementation(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 100))
      events.push('hosts')
    })
    const done = stop().catch((error: unknown) => {
      events.push('rejected')
      return error
    })
    await vi.advanceTimersByTimeAsync(50)
    expect(events).toEqual([])
    await vi.advanceTimersByTimeAsync(50)
    expect(await done).toBe(failure)
    expect(events).toEqual(['hosts', 'stores', 'control', 'rejected'])
  })

  it('flushes stores and releases control after a host timeout without rejecting', async () => {
    vi.useFakeTimers()
    const { steps, stop, events, warn } = fixture()
    steps.stopHosts.mockImplementation(() => new Promise<void>(() => {}))
    const done = stop()
    await vi.advanceTimersByTimeAsync(DAEMON_SHUTDOWN_TIMEOUTS.hostsStopMs)
    await expect(done).resolves.toBeUndefined()
    expect(events).toEqual(['stores', 'control'])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"hosts" timed out'))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reports multiple failures together after attempting control release', async () => {
    const { steps, stop, warn } = fixture()
    const stores = new Error('stores failed')
    const control = new Error('control failed')
    steps.flushStores.mockRejectedValue(stores)
    steps.releaseControl.mockRejectedValue(control)
    await expect(stop()).rejects.toMatchObject({ errors: [stores, control] })
    expect(warn).toHaveBeenCalledTimes(2)
  })
})
