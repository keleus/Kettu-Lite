// Copied only to the generated benchmark app. Never linked into the user build.
import { Application, type WindowRef } from 'nsh/desktop'
import type { Controller } from './session'

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
export async function measure(s: Controller, win: WindowRef, cycles = 0) {
  const view = globalThis as { lastVisible?: number }
  const complete = () => {
    const text = s
      .blocks()
      .filter((b) => b.role === 'agent')
      .map((b) => b.text())
      .join('')
    for (let i = 0; i < 2; i++) {
      for (let section = 1; section <= 120; section++) {
        const offset = 26 + (i * 120 + section - 1) * 1024
        if (!text.startsWith('## Section ' + section + '\n\n', offset))
          throw new Error('content order')
      }
    }
  }
  const mark = (stage: string) => {
    const state = win.state()
    const blocks = s.blocks()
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
        detached: s.detached(),
        provider: s.agent(),
        messages: blocks.length,
        lastVisible: view.lastVisible,
        units: blocks.reduce(
          (total, e) => (e.role === 'agent' ? total + e.text().length : total),
          0,
        ),
      }),
    )
  }
  async function until(condition: () => boolean) {
    const start = performance.now()
    while (!condition()) {
      if (performance.now() - start > 16000 || s.status() === 'offline' || s.issue())
        throw new Error('run failed')
      await wait(15)
    }
  }
  async function run(name: string, text: string) {
    mark(name + '-start')
    s.submit(text)
    if (!s.job()) throw new Error('no job')
    await until(() => !s.job())
    if (s.issue() || s.blocks().some((x) => x.role === 'status')) throw new Error('agent failure')
    mark(name + '-end')
  }
  try {
    await until(() => s.status() === 'ready')
    await until(() => !!win.state()?.visible)
    if (
      !s
        .workspace()
        .endsWith('/kettu-nsh-sample/Library/Application Support/Kettu NSH Lab/Workspace') ||
      s.rows().length !== 47 ||
      !s.rows().every((row) => row.id.startsWith('kettu/test-')) ||
      !s.agents().includes('codex')
    )
      throw new Error('isolation')
    mark('ready')
    await wait(1700)
    mark('idle')
    await wait(120)
    s.agent.set('codex')
    await run('short', 'NSH_LOCAL_SHORT')
    await wait(900)
    mark('short-idle')
    await wait(120)
    await run('long', 'NSH_LOCAL_LONG')
    await wait(8000)
    mark('long-idle')
    await wait(160)
    win.hide()
    await until(() => s.hidden())
    await wait(1200)
    mark('hidden')
    await wait(120)
    await run('background', 'NSH_LOCAL_BACKGROUND')
    await wait(5000)
    mark('hidden-idle')
    await wait(160)
    view.lastVisible = undefined
    win.show()
    await until(() => !s.hidden())
    await wait(8000)
    mark('restored')
    complete()
    const original = s.selected()!
    await wait(120)
    s.start()
    s.agent.set('demo')
    mark('approval-start')
    s.submit('/permission')
    await until(() => !!s.question())
    await wait(650)
    mark('approval')
    await wait(160)
    s.choose(s.question()!.token, false)
    await until(() => !s.job())
    mark('approval-end')
    await wait(120)
    s.start()
    s.agent.set('pi')
    await run('pi', 'NSH_LOCAL_PI')
    await wait(1400)
    mark('end')
    await wait(160)
    s.open(original)
    await until(() => !s.fetching() && s.blocks().length > 0)
    await wait(2200)
    mark('reloaded')
    complete()
    for (let i = 1; i <= cycles; i++) {
      await wait(120)
      win.hide()
      await until(() => s.hidden())
      await wait(1100)
      mark('sleep-' + i)
      await wait(120)
      if (s.detached()) view.lastVisible = undefined
      win.show()
      await until(() => !s.hidden() && view.lastVisible === s.blocks().length)
      await wait(1100)
      mark('wake-' + i)
    }
    await wait(160)
    win.hide()
    await wait(25000)
    mark('settled')
    await wait(200)
  } catch (e) {
    mark('failed')
    console.error(
      'MEASURE_ERROR',
      String(e),
      s.issue(),
      s.status(),
      s.rows().length,
      s.agents().length,
    )
    await wait(100)
  }
  Application.quit()
}
