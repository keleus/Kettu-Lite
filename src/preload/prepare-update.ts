// Keep the id private to this preload. A page can veto its own reload, never approve another one.
import { send, subscribe } from './ipc'

declare const window: EventTarget

let composing = false
let pending = 0
let prepare: (() => Promise<boolean>) | null = null

window.addEventListener(
  'compositionstart',
  () => {
    composing = true
  },
  true,
)
window.addEventListener(
  'compositionend',
  () => {
    composing = false
  },
  true,
)

export function prepareWindowUpdate(listener: () => Promise<boolean>): () => void {
  prepare = listener
  return () => {
    if (prepare === listener) prepare = null
  }
}

export function trackSubmission<T>(method: string, request: Promise<T>): Promise<T> {
  if (
    !/^(?:sessions|tasks|bots|permissions|decisions)\.(?:send|create|prompt|start|answer|respond|steer|queue|checkSend)/.test(
      method,
    )
  )
    return request
  pending++
  return request.finally(() => {
    pending--
  })
}

subscribe('update:prepare-window')(async (id) => {
  let ready = false
  try {
    if (!composing && !pending && prepare) ready = await prepare()
  } catch {
    ready = false
  } finally {
    send('update:window-prepared', id, ready === true && !composing && !pending)
  }
})
