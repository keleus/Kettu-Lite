import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { updateFileMessage } from '../update-sources'
import { componentPlan, readComponentRelease, type ComponentSet } from './manifest'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const keys = [Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64')]
const asset = (id: number) => ({ sha512: Buffer.alloc(64, id).toString('base64'), size: 512 })
const base: ComponentSet = {
  format: 1,
  shell: 'a'.repeat(64),
  ui: asset(1),
  agent: asset(2),
  remote: asset(3),
}

function proof(components: unknown, version = '1.0.1-lite', name = 'latest-mac.yml') {
  const bytes = Buffer.from(JSON.stringify({ version, components }))
  const signature = sign(null, updateFileMessage(name, bytes), privateKey).toString('base64')
  return { feed: bytes.toString('base64'), signature }
}

describe('Lite component trust boundary', () => {
  it('requires a release signature bound to the macOS feed, including after a cache edit', () => {
    const original = proof(base)
    expect(readComponentRelease(original, keys)?.version).toBe('1.0.1-lite')
    expect(readComponentRelease(original)).toBeNull()
    expect(readComponentRelease(proof(base, '1.0.1-lite', 'latest.yml'), keys)).toBeNull()
    const other = proof({ ...base, agent: asset(9) })
    expect(readComponentRelease({ ...original, feed: other.feed }, keys)).toBeNull()
    expect(readComponentRelease({ ...original, signature: '' }, keys)).toBeNull()
    expect(readComponentRelease({ ...original, feed: original.feed + '!' }, keys)).toBeNull()
  })

  it('refuses unsupported, malformed and unbounded packages even with a valid signature', () => {
    for (const change of [
      { shell: 'bad' },
      { format: 2 },
      { ui: null },
      { agent: { ...base.agent, size: 2 ** 31 } },
      { ui: { ...base.ui, size: -1 } },
      { remote: { ...base.remote, sha512: '../evil' } },
      { agent: { ...base.agent, sha512: 'a'.repeat(86) + '==' } },
    ]) {
      expect(readComponentRelease(proof({ ...base, ...change }), keys)).toBeNull()
    }
    for (const version of ['../2-lite', '1.01.0-lite', '1.0.0-beta.01.lite']) {
      expect(readComponentRelease(proof(base, version), keys)).toBeNull()
    }
  })

  it('compares authenticated code digests, binds the shell and channel and prevents downgrades', () => {
    const plan = (change: Partial<ComponentSet>, version = '1.0.1-lite') =>
      componentPlan(
        base,
        '1.0.0-lite',
        'stable',
        readComponentRelease(proof({ ...base, ...change }, version), keys),
      )
    expect(plan({ ui: asset(4) })?.changed).toEqual(['ui'])
    expect(plan({ agent: asset(4), remote: asset(5) })?.changed).toEqual(['agent', 'remote'])
    expect(plan({ shell: 'b'.repeat(64) })).toBeNull()
    expect(plan({}, '1.0.1-beta.1.lite')).toBeNull()
    expect(plan({}, '1.0.0-lite')).toBeNull()
    expect(plan({}, '0.9.0-lite')).toBeNull()
    expect(plan({})?.changed).toEqual([])
    expect(
      componentPlan(
        base,
        '0.2.0-beta.1.lite',
        'beta',
        readComponentRelease(proof(base, '0.2.0-lite'), keys),
      )?.changed,
    ).toEqual([])
    expect(
      componentPlan(
        base,
        '1.0.0-beta.7.lite',
        'beta',
        readComponentRelease(proof(base, '1.0.0-beta.8.lite'), keys),
      )?.changed,
    ).toEqual([])
    expect(
      componentPlan(
        base,
        '1.0.0-beta.7.lite',
        'stable',
        readComponentRelease(proof(base, '1.0.0-lite'), keys),
      )?.changed,
    ).toEqual([])
  })
})
