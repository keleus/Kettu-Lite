// Session.fetch cancels manual redirects without returning a Response. Use the
// ClientRequest redirect event so release downloads and link icons can validate each hop.
import type { ClientRequestConstructorOptions, Session } from 'electron'

export const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308])
// eslint-disable-next-line no-control-regex -- reject control characters in Location headers
export const HEADER_CONTROL_RE = /[\u0000-\u001f\u007f]/

/** Minimal subset of Electron's `IncomingMessage`. */
export interface SessionResponse {
  statusCode: number
  headers: Record<string, string | string[]>
  on(event: 'data', listener: (chunk: Buffer) => void): unknown
  on(event: 'end', listener: () => void): unknown
  on(event: 'aborted', listener: () => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
}

/** Minimal subset of Electron's `ClientRequest`. */
export interface SessionRequest {
  on(
    event: 'redirect',
    listener: (
      statusCode: number,
      method: string,
      redirectUrl: string,
      responseHeaders: Record<string, string[]>,
    ) => void,
  ): unknown
  on(event: 'response', listener: (response: SessionResponse) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'abort', listener: () => void): unknown
  followRedirect(): void
  abort(): void
  end(): unknown
}

export interface SessionRequestDeps {
  request(options: ClientRequestConstructorOptions): SessionRequest
  session: Session
}

export class RedirectBlockedError extends Error {
  constructor() {
    super('Redirect blocked by request policy')
    this.name = 'RedirectBlockedError'
  }
}

export const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([204, 205, 304])

export function abortError(signal?: AbortSignal | null): Error {
  if (signal?.reason instanceof Error) return signal.reason
  return new DOMException('Aborted', 'AbortError')
}

export function toHeaders(raw: Record<string, string | string[] | undefined>): Headers {
  const headers = new Headers()
  for (const [key, value] of Object.entries(raw)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        try {
          headers.append(key, item)
        } catch {
          // Ignore malformed response headers from third-party hosts.
        }
      }
    } else if (typeof value === 'string') {
      try {
        headers.set(key, value)
      } catch {
        // Ignore malformed response headers from third-party hosts.
      }
    }
  }
  return headers
}

export function requestViaElectronNet(
  deps: SessionRequestDeps,
  url: string,
  init: RequestInit & { onRedirect?: (target: string) => boolean },
): Promise<Response> {
  const signal = init.signal ?? undefined
  if (signal?.aborted) return Promise.reject(abortError(signal))
  const method = init.method ?? 'GET'
  if (method !== 'GET' && method !== 'HEAD')
    return Promise.reject(new Error('Expected GET or HEAD'))
  return new Promise<Response>((resolve, reject) => {
    let settled = false
    let blocked = false
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null
    let streamClosed = false
    let req: SessionRequest | null = null

    const detachAbort = (): void => {
      signal?.removeEventListener('abort', onAbort)
    }

    const finishReject = (error: unknown): void => {
      if (settled) return
      settled = true
      streamClosed = true
      detachAbort()
      reject(error)
    }

    const closeStreamWithError = (error: unknown): void => {
      if (streamClosed) return
      streamClosed = true
      detachAbort()
      try {
        streamController?.error(error)
      } catch {
        // Stream may already be errored or cancelled.
      }
    }

    const onAbort = (): void => {
      const err = abortError(signal)
      req?.abort()
      if (!settled) {
        finishReject(err)
      } else {
        closeStreamWithError(err)
      }
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    try {
      req = deps.request({
        method,
        ...(init.headers && { headers: Object.fromEntries(new Headers(init.headers).entries()) }),
        url,
        session: deps.session,
        credentials: init.credentials ?? 'omit',
        cache: init.cache ?? 'no-store',
        redirect: 'manual',
      })
    } catch (error) {
      finishReject(error)
      return
    }

    const activeReq = req

    activeReq.on('redirect', (statusCode, _method, redirectUrl, responseHeaders) => {
      if (settled || signal?.aborted) {
        activeReq.abort()
        return
      }
      if (!init.onRedirect) {
        // The caller validates each Location before initiating another request.
        if (
          init.redirect === 'manual' &&
          REDIRECT_STATUSES.has(statusCode) &&
          typeof redirectUrl === 'string' &&
          redirectUrl.length > 0 &&
          !HEADER_CONTROL_RE.test(redirectUrl)
        ) {
          const headers = toHeaders(responseHeaders ?? {})
          try {
            headers.set('location', redirectUrl)
          } catch {
            blocked = true
            activeReq.abort()
            finishReject(new RedirectBlockedError())
            return
          }
          settled = true
          streamClosed = true
          detachAbort()
          activeReq.abort()
          resolve(new Response(null, { status: statusCode, headers }))
          return
        }
        blocked = true
        activeReq.abort()
        finishReject(new RedirectBlockedError())
        return
      }
      // Fail closed: follow local redirects only when the synchronous guard explicitly allows them.
      let allowed = false
      try {
        allowed = init.onRedirect(redirectUrl) === true
      } catch {
        // Keep allowed = false if the redirect guard throws.
      }
      if (allowed) {
        activeReq.followRedirect()
        return
      }
      blocked = true
      activeReq.abort()
      finishReject(new RedirectBlockedError())
    })

    activeReq.on('response', (res) => {
      if (settled) return
      const status = res.statusCode
      if (!Number.isInteger(status) || status < 200 || status > 599) {
        activeReq.abort()
        finishReject(new Error(`Invalid HTTP status code: ${String(status)}`))
        return
      }
      const headers = toHeaders(res.headers)
      if (method === 'HEAD' || NULL_BODY_STATUSES.has(status)) {
        settled = true
        streamClosed = true
        detachAbort()
        res.on('error', () => {})
        resolve(new Response(null, { status, headers }))
        return
      }
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller
          // Attach 'end' before 'data' as required by Electron's IncomingMessage contract.
          res.on('end', () => {
            if (streamClosed) return
            streamClosed = true
            detachAbort()
            try {
              controller.close()
            } catch {
              // Already closed or cancelled.
            }
          })
          res.on('error', (error) => {
            closeStreamWithError(error)
          })
          res.on('aborted', () => {
            closeStreamWithError(abortError(signal))
          })
          res.on('data', (chunk) => {
            if (streamClosed) return
            try {
              controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))
            } catch {
              // Stream cancelled or closed concurrently.
            }
          })
        },
        cancel() {
          if (streamClosed) return
          streamClosed = true
          detachAbort()
          activeReq.abort()
        },
      })
      settled = true
      resolve(new Response(body, { status, headers }))
    })

    // Keep an 'error' listener attached for the request's full lifetime so post-abort errors
    // from Chromium's SimpleURLLoader never become unhandled EventEmitter exceptions.
    activeReq.on('error', (error) => {
      if (!settled) {
        finishReject(blocked ? new RedirectBlockedError() : error)
      } else if (!streamClosed) {
        closeStreamWithError(error)
      }
    })

    activeReq.on('abort', () => {
      if (!settled) {
        finishReject(blocked ? new RedirectBlockedError() : abortError(signal))
      }
    })

    // No 'close' listener: Electron's ClientRequest is a Writable, and a GET ends its write side at
    // once, so 'close' comes before the response and says nothing about the connection.
    try {
      activeReq.end()
    } catch (error) {
      finishReject(error)
    }
  })
}
