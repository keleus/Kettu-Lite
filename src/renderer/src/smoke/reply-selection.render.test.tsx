import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, it } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { ReplyToSelection } from '@renderer/features/session/reply-selection'
import { applyLanguage } from '@renderer/lib/i18n'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(() => cleanup())

it.each(['en', 'zh-CN'] as const)('mounts reply selection while typing (%s)', async (locale) => {
  applyLanguage(locale)
  seedStores()
  await settle()
  const guard = mountGuard()
  const thread = document.createElement('div')
  const input = document.createElement('textarea')
  document.body.append(thread, input)
  try {
    render(
      <TooltipProvider>
        <ReplyToSelection
          sessionId="selection-session"
          agentName="Agent"
          content={{ current: thread }}
          viewport={{ current: thread }}
          commenting
        />
      </TooltipProvider>,
      guard.rootOptions,
    )
    input.focus()
    fireEvent.keyUp(input, { key: 'a' })
    fireEvent(document, new Event('selectionchange'))
    await settle()
    guard.expectNoCrash('Reply selection')
  } finally {
    thread.remove()
    input.remove()
    guard.restore()
  }
})
