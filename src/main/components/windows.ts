// A UI update uses the same trusted main-frame URL. Wait for every window to save and then
// for each new page to lift its launch cover before releasing the old lazy chunks.
import type { BrowserWindow, WebContents } from 'electron'
import { appPageUrl } from '../app-page'
import { sendEvent } from '../events'
import { liveContents } from '../live-contents'
import { appWindows, reloadMainWindow } from '../window'
import type { ComponentArchive } from './archive.mts'

interface WindowProbe {
  id: number
  answer(contents: WebContents, ready: boolean): void
}

const PREPARE_TIMEOUT_MS = 5000
const LAUNCH_TIMEOUT_MS = 45_000

function isMainPage(page: WebContents): boolean {
  return (
    !page.isDestroyed() &&
    !page.isCrashed() &&
    page.getURL().split(/[?#]/, 1)[0] === appPageUrl('index.html')
  )
}

export class ComponentWindows {
  active: ComponentArchive | null = null
  private previous: ComponentArchive | null | undefined
  private nextId = 0
  private probe: WindowProbe | null = null
  private readonly loading = new Map<WebContents, (ready: boolean) => void>()

  /** Undefined means the built-in file. Null is a missing asset in a signed archive. */
  async read(name: string): Promise<Buffer | null | undefined> {
    if (name !== 'index.html' && !name.startsWith('assets/')) return undefined
    if (this.active?.files.has(name)) return this.active.read(name)
    if (name !== 'index.html' && this.previous !== undefined) {
      if (this.previous === null) return undefined
      if (this.previous.files.has(name)) return this.previous.read(name)
    }
    return this.active ? null : undefined
  }

  prepared(page: WebContents, id: unknown, ready: unknown): void {
    if (this.probe && id === this.probe.id && typeof ready === 'boolean')
      this.probe.answer(page, ready)
  }

  interactive(page: WebContents): void {
    this.loading.get(page)?.(isMainPage(page))
  }

  private async prepare(pages: WebContents[]): Promise<boolean> {
    const pending = new Set(pages)
    const id = ++this.nextId
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), PREPARE_TIMEOUT_MS)
      this.probe = {
        id,
        answer(page, ready) {
          if (!pending.delete(page)) return
          if (!ready || !pending.size) {
            clearTimeout(timer)
            resolve(ready)
          }
        },
      }
      for (const page of pages) sendEvent(page, 'update:prepare-window', id)
    }).finally(() => {
      this.probe = null
    })
  }

  watch(page: WebContents): Promise<boolean> {
    return new Promise((resolve) => {
      const failed = (): void => done(false)
      const loadFailed = (
        _event: Electron.Event,
        code: number,
        _message: string,
        _url: string,
        main: boolean,
      ): void => {
        if (main && code !== -3) failed()
      }
      const timer = setTimeout(failed, LAUNCH_TIMEOUT_MS)
      const done = (ready: boolean): void => {
        clearTimeout(timer)
        this.loading.delete(page)
        page.off('did-fail-load', loadFailed)
        page.off('render-process-gone', failed)
        page.off('destroyed', failed)
        resolve(ready)
      }
      this.loading.set(page, done)
      page.on('did-fail-load', loadFailed)
      page.once('render-process-gone', failed)
      page.once('destroyed', failed)
    })
  }

  async apply(next: ComponentArchive | null, allowed: () => boolean): Promise<boolean> {
    if (this.loading.size || this.probe) return false
    const windows = appWindows()
    const pages = windows.flatMap((window) => liveContents(window) ?? [])
    const safe = (window: BrowserWindow): boolean => {
      const page = liveContents(window)
      return !!page && pages.includes(page) && isMainPage(page) && !page.isLoadingMainFrame()
    }
    if (!allowed() || !pages.length || !windows.every(safe) || !(await this.prepare(pages)))
      return false
    if (!allowed() || !windows.every(safe) || !appWindows().every(safe)) return false
    this.previous = this.active
    this.active = next
    try {
      const started = pages.map((page) => this.watch(page))
      for (const window of windows) reloadMainWindow(window)
      if (!(await Promise.all(started)).every(Boolean))
        throw new Error('Updated window did not start')
      return true
    } catch (error) {
      this.active = this.previous
      for (const window of appWindows()) reloadMainWindow(window)
      throw error
    } finally {
      this.previous = undefined
    }
  }
}
