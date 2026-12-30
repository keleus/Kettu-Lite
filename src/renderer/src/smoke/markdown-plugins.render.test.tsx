import { cleanup, render } from '@testing-library/react'
import { afterEach, it } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import MarkdownImpl from '@renderer/features/session/markdown/markdown-impl'
import { applyLanguage } from '@renderer/lib/i18n'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(() => cleanup())

it.each(['en', 'zh-CN'] as const)('mounts streaming and settled Markdown (%s)', async (locale) => {
  applyLanguage(locale)
  seedStores()
  await settle()
  const guard = mountGuard()
  const markdown = [
    'Home paths ~/a and ~/b, ~~removed~~ and **中文**.',
    '',
    '<script>alert(1)</script><a href="javascript:alert(2)">bad</a>',
    '',
    '$$x^2$$',
  ].join('\n')
  const reply = (streaming: boolean) => (
    <TooltipProvider>
      <MarkdownImpl markdown={markdown} streaming={streaming} />
    </TooltipProvider>
  )
  try {
    const view = render(reply(true), guard.rootOptions)
    await settle()
    guard.expectNoCrash('Streaming Markdown')
    view.rerender(reply(false))
    await settle()
    guard.expectNoCrash('Settled Markdown')
  } finally {
    guard.restore()
  }
})
