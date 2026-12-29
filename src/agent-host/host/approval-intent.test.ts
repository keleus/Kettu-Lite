import { describe, expect, it } from 'vitest'
import { cleanIntent, intentPrompt } from './approval-intent'

describe('approval summaries', () => {
  it('redacts credentials and escapes direction and zero-width marks before asking the model', () => {
    const command =
      "echo a\u200bb\u202ec\r\ncurl -H 'Authorization: Bearer abc.def.ghi123' https://example.test"
    const prompt = intentPrompt(command, 'en')
    expect(prompt).toContain('a⟦U+200B⟧b⟦U+202E⟧c⟦CR⟧')
    expect(prompt).not.toContain('abc.def.ghi123')
    expect(prompt).not.toMatch(/[\u200b\u202e]/)
    expect(intentPrompt('echo \u001b[8mhidden', 'en')).toBeNull()
  })

  it('keeps both ends of long commands without sending partial Unicode characters', () => {
    const command =
      'echo ' + 'x'.repeat(7994) + '\u{1f331}' + 'a'.repeat(3000) + '\u{1f331}' + 'b'.repeat(3999)
    const prompt = intentPrompt(command, 'en')!
    const excerpt = JSON.parse(prompt.split('\n').at(-1)!) as string
    expect(excerpt).toContain('[omitted]')
    expect(excerpt).not.toMatch(/[\ud800-\udfff]/u)
    expect(excerpt.startsWith('echo ')).toBe(true)
    expect(excerpt.endsWith('b'.repeat(3999))).toBe(true)
  })

  it('rejects hidden model output and never cuts an emoji in half', () => {
    expect(cleanIntent('Looks safe\u202e')).toBeNull()
    expect(cleanIntent('Bearer abc.def.ghi123')).not.toContain('abc.def.ghi123')
    expect(cleanIntent('x'.repeat(319) + '\u{1f331}')).toBe('x'.repeat(319))
  })
})
