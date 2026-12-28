// The network proxy's fields.

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  checkCustomProxyUrl,
  normalizeCustomProxyUrl,
  type CustomProxyUrlIssue,
} from '@shared/settings'
import { wrongBypassRanges } from '@shared/proxy-bypass'
import { BypassNote } from './bypass-note'
import { ProxyTestRow } from './proxy-test-row'
import { ControlError, Segmented, SetInput } from './controls'
import { BlockLine } from './rows'
import { useApply } from './use-apply'
import { useSettings } from './use-settings'

const isComposing = (event: KeyboardEvent<HTMLInputElement>): boolean =>
  event.nativeEvent.isComposing || event.keyCode === 229

export function Proxy({ label }: { label: ReactNode }) {
  const { t } = useTranslation('settings')
  const settings = useSettings()
  const proxy = settings.proxy
  const [apply, error] = useApply()
  const [prevProxy, setPrevProxy] = useState(proxy)
  const [url, setUrl] = useState(proxy.mode === 'custom' ? proxy.url : '')
  const [noProxy, setNoProxy] = useState(proxy.mode === 'custom' ? proxy.noProxy : '')
  const [urlIssue, setUrlIssue] = useState<CustomProxyUrlIssue | null>(() =>
    proxy.mode === 'custom' ? checkCustomProxyUrl(proxy.url) : null,
  )
  // Custom shows its fields before any URL is saved; the setting changes once a valid URL is in.
  const [choosing, setChoosing] = useState(false)
  if (proxy !== prevProxy) {
    setPrevProxy(proxy)
    if (proxy.mode === 'custom') {
      setUrl(proxy.url)
      setNoProxy(proxy.noProxy)
      setUrlIssue(checkCustomProxyUrl(proxy.url))
    } else {
      setChoosing(false)
      setUrlIssue(null)
    }
  }
  const custom = proxy.mode === 'custom' || choosing
  const inUse = proxy.mode === 'custom'
  const urlInput = useRef<HTMLInputElement>(null)
  const noteId = useId()
  const bypassNoteId = useId()

  const save = (): boolean => {
    const trimmed = url.trim()
    const issue = checkCustomProxyUrl(trimmed)
    if (issue) {
      setUrlIssue(issue)
      return false
    }
    const normalized = normalizeCustomProxyUrl(trimmed)
    if (normalized !== url) setUrl(normalized)
    setUrlIssue(null)
    const trimmedNoProxy = noProxy.trim()
    if (proxy.mode === 'custom' && proxy.url === normalized && proxy.noProxy === trimmedNoProxy) {
      return true
    }
    apply({
      proxy: {
        mode: 'custom',
        url: normalized,
        noProxy: trimmedNoProxy,
      },
    })
    return true
  }

  const choose = (mode: 'environment' | 'custom') => {
    if (mode === 'environment') {
      setChoosing(false)
      setUrlIssue(null)
      if (proxy.mode !== 'environment') apply({ proxy: { mode: 'environment' } })
    } else if (url.trim()) {
      if (!save()) setChoosing(true)
    } else {
      setChoosing(true)
      requestAnimationFrame(() => urlInput.current?.focus())
    }
  }
  const liveCheck = custom ? checkCustomProxyUrl(url) : null
  const liveIssue =
    urlIssue ??
    (liveCheck === 'socks-credentials' || liveCheck === 'path-query-fragment' ? liveCheck : null)
  const invalid = liveIssue !== null
  const note =
    liveIssue === 'socks-credentials'
      ? 'advanced.proxy.socksCredentials'
      : liveIssue === 'path-query-fragment'
        ? 'advanced.proxy.pathQueryFragment'
        : liveIssue === 'invalid'
          ? 'advanced.proxy.invalid'
          : inUse
            ? null
            : 'advanced.proxy.environmentNote'
  return (
    <>
      <BlockLine text={label}>
        <ControlError error={error} />
        <Segmented
          label={t('advanced.proxy.name')}
          value={custom ? 'custom' : 'environment'}
          options={[
            { value: 'environment', label: t('advanced.proxy.useEnvironment') },
            { value: 'custom', label: t('advanced.proxy.custom') },
          ]}
          onChange={choose}
        />
      </BlockLine>
      {custom && (
        <div className="k-subrows ui-ss-rise">
          <label className="k-subrow">
            <span className="ui-sg-label">
              <b>{t('advanced.proxy.url')}</b>
            </span>
            <SetInput
              ref={urlInput}
              value={url}
              placeholder="http://proxy.example.com:8080"
              spellCheck={false}
              aria-invalid={invalid || undefined}
              aria-describedby={note ? noteId : undefined}
              onChange={(e) => {
                const next = e.target.value
                setUrl(next)
                const nextIssue = checkCustomProxyUrl(next)
                if (nextIssue === 'socks-credentials' || nextIssue === 'path-query-fragment') {
                  setUrlIssue(nextIssue)
                } else if (urlIssue) {
                  setUrlIssue(null)
                }
              }}
              onBlur={() => (url.trim() || proxy.mode === 'custom') && save()}
              onKeyDown={(e) => e.key === 'Enter' && !isComposing(e) && save()}
              className="k-input--wide"
            />
          </label>
          <label className="k-subrow">
            <span className="ui-sg-label">
              <b>{t('advanced.proxy.noProxyFor')}</b>
            </span>
            <SetInput
              value={noProxy}
              aria-invalid={wrongBypassRanges(noProxy).length > 0 || undefined}
              aria-describedby={bypassNoteId}
              placeholder="localhost, 127.0.0.1, .internal"
              spellCheck={false}
              onChange={(e) => setNoProxy(e.target.value)}
              onBlur={() => url.trim() && save()}
              onKeyDown={(e) => e.key === 'Enter' && !isComposing(e) && save()}
              className="k-input--wide"
            />
          </label>
          <BypassNote id={bypassNoteId} list={noProxy} />
          <ProxyTestRow
            url={url}
            disabled={!url.trim() || invalid}
            resetKey={`custom:${url.trim()}`}
          />
          {/* Mounted while the fields show, so a screen reader hears each change of its text. */}
          <p id={noteId} role="status" className="k-subnote" data-invalid={invalid || undefined}>
            {note && t(note)}
          </p>
        </div>
      )}
      {!custom && (
        <div className="k-subrows">
          <ProxyTestRow resetKey="environment" />
        </div>
      )}
    </>
  )
}
