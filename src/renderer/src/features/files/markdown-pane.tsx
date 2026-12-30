import { useCallback, useId, useMemo, useState } from 'react'
import { Copy01Icon, Search01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { isMarkdownPath } from '@shared/files'
import { HTML_PREVIEW_EXTENSION } from '@shared/html-preview'
import { TextCodePreview } from './file-hover-preview'
import { normalizeLineRange } from './file-hover-model'
import { extractMarkdownHeadings, MIN_TOC_HEADINGS } from '@shared/markdown-toc'
import { emitAppEvent } from '@renderer/app/events'
import { MarkdownTocTrigger } from '@renderer/components/markdown-toc'
import { lazyPart } from '@renderer/components/lazy-part'
import { Button } from '@renderer/components/ui/button'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { useCopied } from '@renderer/features/session/entries/use-copied'
import {
  PaneBody,
  PaneContext,
  PaneEmpty,
  PaneIcon,
  PanelButton,
} from '@renderer/features/shell/panel-button'
import { errorMessage, hostAt } from '@renderer/lib/host'
import { isWeb } from '@renderer/lib/platform'
import { sessionFolder } from '@renderer/lib/session-folder'
import type { MarkdownTab } from '@renderer/stores/markdown-preview'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { changeDocs, docKey, shownDoc, useViewStore } from '@renderer/stores/view'
import MarkdownReader from './markdown-reader'
import { canPreviewOutside, openConfirmedFile } from './session-file'
import { FileTypeIcon } from './file-type-icon'

const OutsideMedia = lazyPart(() =>
  import('./file-preview').then((module) => ({ default: module.OutsideMedia })),
)

/** A snapshot has no writable file, project media grant, or passage actions. */
export default function MarkdownPane({
  panel,
  projectPath,
}: {
  panel: string
  projectPath: string | null
}) {
  const tab = useViewStore((s) => shownDoc(s, panel))
  if (tab?.kind !== 'markdown') return null
  return (
    <PaneBody key={tab.id} data-files-panel={docKey(tab)}>
      {'path' in tab.content &&
      (tab.approvedMedia ||
        (tab.approvedText !== undefined && HTML_PREVIEW_EXTENSION.test(tab.content.path))) ? (
        <div className="kp-doc">
          <PaneContext>
            <span className="truncate text-xs" title={tab.content.path}>
              {tab.content.path}
            </span>
          </PaneContext>
          <div className="kp-doc__body flex flex-col">
            {tab.approvedMedia ? (
              <OutsideMedia path={tab.content.path} grant={tab.approvedMedia} />
            ) : (
              <TextCodePreview
                path={tab.content.path}
                text={tab.approvedText ?? ''}
                range={normalizeLineRange(tab.content.line)}
                contentKey={tab.id}
                onOpen={null}
              />
            )}
          </div>
        </div>
      ) : 'path' in tab.content && tab.approvedText === undefined ? (
        <OutsideDocument panel={panel} tab={tab} {...tab.content} />
      ) : (
        <Snapshot tab={tab} projectPath={projectPath} />
      )}
    </PaneBody>
  )
}

function Snapshot({ tab, projectPath }: { tab: MarkdownTab; projectPath: string | null }) {
  const { t } = useTranslation(['files', 'common'])
  const { content } = tab
  const text = 'text' in content ? content.text : (tab.approvedText ?? '')
  const line = 'path' in content ? content.line : null
  const [copied, copy] = useCopied()
  const tocId = useId()
  const [tocOpen, setTocOpen] = useState(false)
  const headings = useMemo(() => extractMarkdownHeadings(text), [text])
  const [anchor, setAnchor] = useState(() => (line ? { line, ratio: 0 } : null))
  const consumeAnchor = useCallback(() => setAnchor(null), [])
  const key = docKey(tab)
  const title = 'path' in content ? content.path : content.name || t('preview.markdown')
  if (!text.trim()) return <PaneEmpty title={t('hoverPreview.empty')} />
  return (
    <div className="kp-doc">
      <PaneContext
        tools={
          <>
            <PanelButton
              label={t('reader.find.label')}
              onClick={() => emitAppEvent({ kind: 'find-in-file', target: key })}
            >
              <PaneIcon icon={Search01Icon} />
            </PanelButton>
            <PanelButton
              label={copied ? t('common:actions.copied') : t('preview.copyMarkdown')}
              onClick={() => copy(text)}
            >
              <PaneIcon icon={copied ? Tick02Icon : Copy01Icon} />
            </PanelButton>
          </>
        }
      >
        {headings.length >= MIN_TOC_HEADINGS && (
          <MarkdownTocTrigger
            open={tocOpen}
            count={headings.length}
            variant="bar"
            controlsId={tocId}
            onToggle={() => setTocOpen(!tocOpen)}
          />
        )}
        <span className="truncate text-xs" title={title}>
          {title}
        </span>
      </PaneContext>
      <div className="kp-doc__body">
        <MarkdownReader
          viewKey={key}
          text={text}
          preview={null}
          projectPath={'path' in content ? null : projectPath}
          sessionId={tab.sessionId}
          initialAnchor={anchor}
          onConsumeInitialAnchor={consumeAnchor}
          tocHeadings={headings}
          tocOpen={tocOpen}
          tocPanelId={tocId}
          onTocOpenChange={setTocOpen}
        />
      </div>
    </div>
  )
}

/** Only the owner pressing the button for the full local path can request its contents. */
function OutsideDocument({
  panel,
  tab,
  projectPath,
  path,
}: {
  panel: string
  tab: MarkdownTab
  projectPath: string
  path: string
}) {
  const { t } = useTranslation(['files', 'common'])
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const read = async () => {
    const active = () => {
      const session = useSessionsStore.getState().byId[tab.sessionId]
      const shown = shownDoc(useViewStore.getState(), panel)
      return (
        !isWeb &&
        session &&
        !session.bot &&
        hostOfSession(session) === null &&
        sessionFolder(session) === projectPath &&
        canPreviewOutside(path) &&
        shown?.kind === 'markdown' &&
        shown.id === tab.id
      )
    }
    setReading(true)
    setError(null)
    try {
      if (!active()) throw new Error(t('preview.openFailed'))
      const file = await hostAt(null, 'files.statOutside', { projectPath, path })
      if (!file || file.kind !== 'file' || file.path !== path) throw new Error(t('preview.missing'))
      if (!active()) return
      const asText = isMarkdownPath(path) || HTML_PREVIEW_EXTENSION.test(path)
      const result = await hostAt(null, 'fs.read', { path, asText })
      if (!active()) return
      if (!asText && result.kind === 'media' && 'grant' in result) {
        changeDocs(panel, (doc) =>
          doc.kind === 'markdown' && doc.id === tab.id
            ? { ...doc, approvedMedia: result.grant }
            : doc,
        )
        return
      }
      if (!asText || result.kind !== 'text') {
        setError(t(result.kind === 'too-large' ? 'preview.tooLargeTitle' : 'preview.binaryTitle'))
        return
      }
      changeDocs(panel, (doc) =>
        doc.kind === 'markdown' && doc.id === tab.id ? { ...doc, approvedText: result.text } : doc,
      )
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setReading(false)
    }
  }
  if (reading) return <Skeleton className="m-4 h-12" />
  return (
    <PaneEmpty
      icon={<FileTypeIcon path={path} className="size-6" />}
      title={t('preview.outsideTitle')}
      text={<bdi className="whitespace-pre-wrap [overflow-wrap:anywhere]">{path}</bdi>}
    >
      {error && (
        <span role="alert" className="text-danger">
          {error}
        </span>
      )}
      <Button className="mt-3" size="sm" variant="outline" onClick={() => void read()}>
        {error ? t('common:actions.retry') : t('preview.readOnce')}
      </Button>
      {error && (
        <Button size="sm" variant="ghost" onClick={() => openConfirmedFile(path)}>
          {t('preview.openWithDefault')}
        </Button>
      )}
    </PaneEmpty>
  )
}
