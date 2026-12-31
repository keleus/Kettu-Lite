import { describe, expect, it } from 'vitest'
import {
  createProxyAgent,
  normalizeProxyUrl,
  redactCredentialsInText,
  redactProxyUrl,
} from './proxy-resolve'

describe('proxy URL normalization and redaction', () => {
  it('preserves valid escapes alongside literal percent signs in HTTP credentials', () => {
    const raw = 'b%40t%:pa%ssé中😀é%80%FF%E0%A4%25%'
    const normalized = normalizeProxyUrl(`http://${raw}@proxy.example.com:3128`)!
    expect(normalizeProxyUrl(normalized)).toBe(normalized)
    const { username, password } = new URL(normalized)
    expect(decodeURIComponent(username)).toBe('b@t%')
    expect(decodeURIComponent(password)).toBe('pa%ssé中😀é%80%FF%E0%A4%%')
  })

  it('strips credentials from proxy URLs and arbitrary error messages', () => {
    expect(redactProxyUrl(' alice:secret@127.0.0.1:0')).toBe('http://127.0.0.1:0')
    for (const p of ['', 'http://'])
      for (const a of ['a:p://w', 'a:1/s', 'C\\a:s', 'a:1?s', 'a:1#s'])
        expect(() => createProxyAgent(`${p}${a}@h:8`, true)).toThrow(`Invalid proxy URL: ${p}h:8`)
    expect(redactProxyUrl('not a url')).toBe('not a url')
    expect(redactProxyUrl('http://alice:secret@127.0.0.1:7890')).toBe('http://127.0.0.1:7890')
    expect(redactProxyUrl('socks5://user:p%40ss@127.0.0.1:10808')).toBe('socks5://127.0.0.1:10808')
    expect(
      redactCredentialsInText(
        'Failed to tunnel via http://alice:secret@127.0.0.1:7890: HTTP/1.1 407',
      ),
    ).toBe('Failed to tunnel via http://127.0.0.1:7890: HTTP/1.1 407')
  })
})
