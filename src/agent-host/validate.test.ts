import { describe, expect, it } from 'vitest'
import { createValidators } from './validate'

describe('sessions.sideAccess', () => {
  const validate = createValidators('darwin')['sessions.sideAccess']

  it.each(['read', 'ask', 'follow'])('accepts %s and drops unknown fields', (access) => {
    expect(validate({ sessionId: 's', access, extra: true })).toEqual({ sessionId: 's', access })
  })

  it.each(['all', 'full', null, undefined])('rejects invalid access %s', (access) => {
    expect(() => validate({ sessionId: 's', access })).toThrow()
  })
})
