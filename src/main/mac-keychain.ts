import type { App, SystemPreferences } from 'electron'
import { accountFile, openToken, peekAccount } from './account/store'
import type { Logger } from './log'
import { probeRemoteKeys, type IdentityCipher } from './remote-identity'

const LEGACY_NAME = 'Kettu'
const LEGACY_PREFERENCE = 'KettuLiteUseOriginalKeychain'
const RETRY_ENV = 'KETTU_LITE_KEYCHAIN_RETRY'

type Attempt = 'initial' | 'try-other' | 'restore'

/** Check the existing pairing before any store can create keys or refresh a sign-in. */
export async function checkProfileKeychain(
  dir: string,
  cipher: IdentityCipher,
  attempt: Attempt,
): Promise<'continue' | 'remember' | 'try-other' | 'restore'> {
  if (attempt === 'restore') return 'continue'
  const fallback = attempt === 'try-other' ? 'restore' : 'continue'
  if (!(await cipher.available().catch(() => false))) return fallback
  let readable = await probeRemoteKeys(dir, cipher)
  if (readable === null) {
    const stored = await peekAccount(accountFile(dir))
    if (stored.kind !== 'ok' || !stored.account.encrypted) return fallback
    readable = await openToken(stored.account, cipher).then(Boolean, () => false)
  }
  if (attempt === 'try-other') return readable ? 'remember' : 'restore'
  return readable ? 'continue' : 'try-other'
}

/**
 * Electron fixes the macOS Keychain service from app.name before ready. Restore the
 * display name at ready and remember a change only after opening an existing secret.
 */
export function prepareMacKeychain(
  app: App,
  preferences: SystemPreferences,
  log: Logger,
): (cipher: IdentityCipher) => Promise<boolean> {
  const retry = process.env[RETRY_ENV]
  delete process.env[RETRY_ENV]
  const attempt = retry === 'try-other' || retry === 'restore' ? retry : 'initial'
  const saved = preferences.getUserDefault(LEGACY_PREFERENCE, 'boolean')
  const legacy = attempt === 'try-other' ? !saved : saved
  if (legacy) {
    const displayName = app.name
    app.setName(LEGACY_NAME)
    app.once('ready', () => app.setName(displayName))
  }
  return async (cipher) => {
    const action = await checkProfileKeychain(app.getPath('userData'), cipher, attempt)
    if (action === 'remember') {
      preferences.setUserDefault(LEGACY_PREFERENCE, 'boolean', legacy)
      log.info('Recovered the saved remote credentials after the app rename')
    }
    if (action === 'continue' || action === 'remember') return false
    log.warn(
      action === 'try-other'
        ? 'Retrying the saved remote credentials with the other Keychain service'
        : 'Neither Keychain service opened the remote credentials. Restoring the original selection',
    )
    process.env[RETRY_ENV] = action
    app.relaunch()
    app.quit()
    return true
  }
}
