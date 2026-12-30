// @ts-check
// Preload with node --import for ad hoc UI checks. Take the lock in the runner, before Electron
// starts or a throwaway HOME is set. SQLite releases it even if the runner is killed.
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { isMainThread } from 'node:worker_threads'

async function reserveElectron() {
  const directory = join(homedir(), '.cache', 'kettu-lite')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const lock = new DatabaseSync(join(directory, 'electron-test.sqlite'))
  const deadline = Date.now() + 10 * 60_000
  let waiting = false
  for (;;) {
    try {
      lock.exec('BEGIN IMMEDIATE')
      break
    } catch (error) {
      if (!(error instanceof Error && 'errcode' in error && error.errcode === 5)) throw error
      if (Date.now() >= deadline)
        throw new Error('Timed out waiting for the other Electron test', { cause: error })
      if (!waiting) console.log('Waiting for the other Electron test to finish...')
      waiting = true
      await sleep(500)
    }
  }
  process.once('exit', () => lock.close())
  process.env.KETTU_UI_TEST ??= 'background'
  // electron-vite otherwise shares the developer's profile and opens no debugging port.
  process.env.KETTU_USER_DATA ??= join(directory, 'ui-test-profile')
  process.env.REMOTE_DEBUGGING_PORT ??= '0'
}

if (isMainThread) await reserveElectron()
