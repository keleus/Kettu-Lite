// Generated benchmark builds only. The window is kept behind the desktop.
import { Application, type WindowRef } from 'nsh/desktop'
import type { Controller } from './session'
import type { Navigation } from './navigation'

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
export async function measure(s: Controller, win: WindowRef, n: Navigation) {
  const mark = (stage: string) => {
    const state = win.state()
    console.log(
      'MEASURE',
      JSON.stringify({
        stage,
        visible: state?.visible,
        focused: state?.focused,
        width: state?.contentBounds.size.width,
        height: state?.contentBounds.size.height,
        rust: s.status(),
        node: s.bridge(),
        hidden: s.hidden(),
        mode: n.glow(),
        units: 0,
      }),
    )
  }
  try {
    await wait(1500)
    if (
      !s
        .workspace()
        .endsWith('/kettu-nsh-sample/Library/Application Support/Kettu NSH Lab/Workspace') ||
      s.status() !== 'ready' ||
      s.rows().length !== 47 ||
      !s.rows().every((row) => row.id.startsWith('kettu/test-'))
    )
      throw new Error('profile')
    for (const mode of ['still', 'off', 'drift', 'motion'] as const) {
      n.glow.set(mode)
      await wait(1200)
      if (n.glow() !== mode) throw new Error('mode')
      mark(mode + '-start')
      await wait(4200)
      mark(mode + '-end')
      await wait(180)
    }
    win.hide()
    await wait(2500)
    mark('settled')
    await wait(200)
  } catch {
    mark('failed')
  }
  Application.quit()
}
