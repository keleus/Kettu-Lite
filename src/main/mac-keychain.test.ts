import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { accountFile, sealToken, writeAccount } from './account/store'
import { loadDeviceKey, loadIdentity, type IdentityCipher } from './remote-identity'
import { checkProfileKeychain } from './mac-keychain'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'kettu-keychain-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function cipher(name: string): IdentityCipher {
  return {
    available: async () => true,
    plainText: () => false,
    encrypt: async (text) => Buffer.from(name + ':' + text),
    decrypt: async (data) => {
      if (!data.toString().startsWith(name + ':')) throw new Error('Unavailable')
      return { result: data.toString().slice(name.length + 1), shouldReEncrypt: false }
    },
  }
}

it('recovers the original device and host keys without replacing either file', async () => {
  const original = cipher('Kettu')
  const device = await loadDeviceKey(dir, original)
  const host = await loadIdentity(dir, original)
  const files = ['identity.json', 'device-key.json'].map((file) => join(dir, 'remote', file))
  const snapshot = () => Promise.all(files.map((file) => readFile(file, 'utf8')))
  const before = await snapshot()
  expect(await checkProfileKeychain(dir, cipher('Kettu Lite'), 'initial')).toBe('try-other')
  expect(await checkProfileKeychain(dir, original, 'try-other')).toBe('remember')
  expect(await snapshot()).toEqual(before)
  expect(await loadDeviceKey(dir, original)).toEqual(device)
  expect(await loadIdentity(dir, original)).toEqual(host)
})

it('leaves a fresh profile and a Lite-only pairing on their current keychain', async () => {
  const lite = cipher('Kettu Lite')
  expect(await checkProfileKeychain(dir, lite, 'initial')).toBe('continue')
  expect(await readdir(dir)).toEqual([])
  await loadDeviceKey(dir, lite)
  expect(await checkProfileKeychain(dir, lite, 'initial')).toBe('continue')
  expect(await readdir(join(dir, 'remote'))).toEqual(['device-key.json'])
})

it('keeps a working host key even if a different device key is unreadable', async () => {
  await loadDeviceKey(dir, cipher('other'))
  await loadIdentity(dir, cipher('Kettu Lite'))
  expect(await checkProfileKeychain(dir, cipher('Kettu Lite'), 'initial')).toBe('continue')
})

it('returns to the original keychain once if neither can open the pairing', async () => {
  await loadIdentity(dir, cipher('other'))
  const lite = cipher('Kettu Lite')
  expect(await checkProfileKeychain(dir, lite, 'initial')).toBe('try-other')
  expect(await checkProfileKeychain(dir, cipher('Kettu'), 'try-other')).toBe('restore')
  expect(await checkProfileKeychain(dir, lite, 'restore')).toBe('continue')
  expect(
    await checkProfileKeychain(dir, { ...lite, available: async () => false }, 'initial'),
  ).toBe('continue')
})

it('checks the saved account when a signed-in profile has never paired', async () => {
  const original = cipher('Kettu')
  const path = accountFile(dir)
  await writeAccount(path, {
    profile: { id: 'one', name: null, email: 'example@example.org', avatarUrl: null },
    subscription: 'test',
    ...(await sealToken('test-token', original)),
  })
  const before = await readFile(path, 'utf8')
  expect(await checkProfileKeychain(dir, cipher('Kettu Lite'), 'initial')).toBe('try-other')
  expect(await checkProfileKeychain(dir, original, 'try-other')).toBe('remember')
  expect(await readFile(path, 'utf8')).toEqual(before)
  expect(await readdir(join(dir, 'remote'))).toEqual(['account.json'])
})
