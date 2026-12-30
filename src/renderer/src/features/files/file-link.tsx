import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react'
import {
  BrowserIcon,
  Download01Icon,
  File01Icon,
  FolderOpenIcon,
  Link01Icon,
  LinkSquare02Icon,
  SidebarRightIcon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import { isMarkdownPath } from '@shared/files'
import type { IconGapProps } from '@shared/markdown-icon-link-gap'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@renderer/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { SessionIdContext } from '@renderer/features/session/media/grants'
import { ReplyContext } from '@renderer/features/session/markdown/live'
import { BrowserIcon as DefaultBrowserIcon } from '@renderer/features/session/markdown/web-link'
import { useSideChat } from '@renderer/features/side-window/side-context'
import { fileManagerName, isMod, isWeb } from '@renderer/lib/platform'
import { openFile, revealFolder } from '@renderer/stores/files'
import { loadSiteIcons, useDefaultBrowser } from '@renderer/stores/site-icons'
import {
  canDownloadFromProject,
  downloadHostArchive,
  downloadHostFile,
  downloadProjectArchive,
  downloadProjectFile,
  transferHostIdOf,
} from '@renderer/stores/transfers'
import { isDetectedDirectory, type FilePreviewSource } from './file-hover-cache'
import {
  formatFileTarget,
  formatLineRange,
  normalizeLineRange,
  shouldReadAsText,
} from './file-hover-model'
import { FileHoverPreview } from './file-hover-preview'
import { fileLinkActions, fileLinkClickTarget } from './file-link-actions'
import { FileTypeIcon } from './file-type-icon'
import { ProjectPathContext, type AgentFileRef, type FileRef, type OutsideFile } from './file-refs'
import { HTML_PREVIEW_EXTENSION } from '@shared/html-preview'
import { revealMediaByName } from './file-location'
import { projectFileAction } from './project-file'
import { useHtmlPreview } from './html-preview'
import {
  canPreviewOutside,
  openConfirmedFile,
  openOutsideSessionFile,
  openSessionFile,
  sessionPage,
} from './session-file'
import {
  copyFilePathText,
  hostFilePath,
  locateOutsideFile,
  openFileInDefaultApp,
  showFileInManager,
  type LocalFileAccessScope,
} from './operations'
import { nameOf } from './paths'
import { useLocalWslDistroForPath } from './wsl-local'

/** An HTML file that the session can serve to the system browser. */
interface PagePreview {
  inBrowser: () => void
}

/** The file chip keeps the source accessible from its menu and hover card even for HTML pages. */
function FileChip({
  path,
  line,
  endLine = null,
  folder = false,
  label: customLabel,
  projectPath,
  hostFile,
  localScope,
  previewSource,
  onOpen,
  onOpenEntry = null,
  onDetectedFolder,
  onDownload = null,
  page = null,
  'data-icon-gap-start': iconGapStart,
  'data-icon-gap-end': iconGapEnd,
}: {
  path: string
  line: number | null
  endLine?: number | null
  /** 是否以文件夹样式与交互渲染（文件夹图标、目录悬浮预览与文件树定位）。 */
  folder?: boolean
  /** Optional custom display text from a Markdown link; falls back to filename and line suffix. */
  label?: ReactNode
  projectPath: string
  /** The file's path as its host writes it, without any line suffix. */
  hostFile: string
  /** Optional host-verified root scope enforced when opening or revealing a local file. */
  localScope?: LocalFileAccessScope
  previewSource: FilePreviewSource
  onOpen: (() => void) | null
  onOpenEntry?: ((path: string, folder: boolean) => void) | null
  onDetectedFolder?: () => void
  onDownload?: (() => void) | null
  page?: PagePreview | null
} & IconGapProps) {
  const { t } = useTranslation('files')
  const [menuOpen, setMenuOpen] = useState(false)
  const [hoverOpen, setHoverOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  // A wrapped inline reference has a box per line; anchor the preview to the first line.
  const firstLine = useMemo(
    () => ({
      getBoundingClientRect: () =>
        triggerRef.current?.getClientRects()[0] ??
        triggerRef.current?.getBoundingClientRect() ??
        new DOMRect(),
      get contextElement() {
        return triggerRef.current ?? undefined
      },
    }),
    [],
  )
  const range = folder ? null : normalizeLineRange(line, endLine)
  const lineLabel = formatLineRange(range)
  const target = formatFileTarget(path, range)
  const markdown = !folder && isMarkdownPath(path)
  // A line reference points at the source even when the whole page has a browser preview.
  const previewPage = page !== null && range === null
  const reveal =
    !folder &&
    previewSource.kind === 'project' &&
    !previewSource.sessionId &&
    projectFileAction(projectPath, path, line) === 'reveal'
  const wslDistro = useLocalWslDistroForPath(projectPath)
  const { localFile } = fileLinkActions({ projectPath, hostFile, web: isWeb, wslDistro })
  const handleMenuOpenChange = (next: boolean) => {
    setMenuOpen(next)
    if (next) setHoverOpen(false)
  }
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    setHoverOpen(false)
    const destination = fileLinkClickTarget({ localFile, mod: isMod(event), previewPage })
    if (destination === 'browser' && page) {
      page.inBrowser()
      return
    }
    if (destination === 'default-app' || (folder && localFile)) {
      event.preventDefault()
      if (folder) showFileInManager(localFile!, localScope)
      else openFileInDefaultApp(localFile!, localScope)
      return
    }
    if (onOpen) onOpen()
  }
  const trigger = (
    <ContextMenuTrigger
      className="select-auto"
      render={
        <button
          ref={triggerRef}
          type="button"
          data-file-ref=""
          data-folder-ref={folder ? '' : undefined}
          data-icon-gap-start={!previewPage ? iconGapStart : undefined}
          data-icon-gap-end={!previewPage ? iconGapEnd : undefined}
          title={hoverOpen || menuOpen ? undefined : target}
          aria-label={
            reveal
              ? `${t('preview.showIn', { name: fileManagerName() })}: ${target}`
              : t(previewPage ? 'link.openInBrowser' : markdown ? 'link.preview' : 'link.open', {
                  target,
                })
          }
          onClick={handleClick}
        />
      }
    />
  )
  const label = (
    /* A button lays out as an inline block, so the line is drawn by an inline span inside it,
       at the same depth as a link's. */
    <span data-kettu-slot="link" className="thread-link">
      <FileTypeIcon
        path={path}
        folder={folder}
        className="relative -top-[1.5px] mr-1.5 inline-block size-4 align-middle"
      />
      {customLabel !== undefined ? (
        customLabel
      ) : (
        <>
          {nameOf(path.replaceAll('\\', '/'))}
          {lineLabel && <span className="text-tertiary">:{lineLabel}</span>}
        </>
      )}
    </span>
  )
  const chip = (
    <ContextMenu open={menuOpen} onOpenChange={handleMenuOpenChange}>
      <FileHoverPreview
        source={previewSource}
        path={path}
        range={range}
        kind={folder ? 'folder' : 'file'}
        onOpen={onOpen}
        onOpenEntry={onOpenEntry}
        onDetectedFolder={onDetectedFolder}
        open={hoverOpen}
        onOpenChange={setHoverOpen}
        suppressed={menuOpen}
        anchor={firstLine}
        trigger={trigger}
      >
        {label}
      </FileHoverPreview>
      <ContextMenuContent className="min-w-56">
        {page && onOpen && <PageItems page={page} onOpen={onOpen} />}
        {markdown && onOpen && (
          <ContextMenuItem onClick={onOpen}>
            <HugeiconsIcon icon={SidebarRightIcon} strokeWidth={1.9} aria-hidden />
            {t('preview.inSidePanel')}
          </ContextMenuItem>
        )}
        {localFile && (
          <>
            {!folder && (
              <ContextMenuItem onClick={() => openFileInDefaultApp(localFile, localScope)}>
                <HugeiconsIcon icon={LinkSquare02Icon} strokeWidth={1.9} aria-hidden />
                {t('preview.openWithDefault')}
              </ContextMenuItem>
            )}
            <ContextMenuItem onClick={() => showFileInManager(localFile, localScope)}>
              <HugeiconsIcon icon={FolderOpenIcon} strokeWidth={1.9} aria-hidden />
              {t('preview.showIn', { name: fileManagerName() })}
            </ContextMenuItem>
          </>
        )}
        {onDownload && (
          <ContextMenuItem onClick={onDownload}>
            <HugeiconsIcon icon={Download01Icon} strokeWidth={1.9} aria-hidden />
            {folder ? t('transfer.downloadZip') : t('transfer.download')}
          </ContextMenuItem>
        )}
        <ContextMenuItem onClick={() => copyFilePathText(hostFile)}>
          <HugeiconsIcon icon={Link01Icon} strokeWidth={1.9} aria-hidden />
          {t('tree.copyPath')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
  if (!previewPage) return chip
  return (
    <PageLink
      chip={chip}
      preview={page.inBrowser}
      data-icon-gap-start={iconGapStart}
      data-icon-gap-end={iconGapEnd}
    />
  )
}

function PageLink({
  chip,
  preview,
  'data-icon-gap-start': iconGapStart,
  'data-icon-gap-end': iconGapEnd,
}: { chip: ReactNode; preview: () => void } & IconGapProps) {
  const { t } = useTranslation('files')
  return (
    <span className="ks-ref-page" data-icon-gap-start={iconGapStart} data-icon-gap-end={iconGapEnd}>
      {chip}
      <Tooltip>
        <TooltipTrigger
          delay={500}
          render={
            <button
              type="button"
              className="ks-page-btn focus-ring"
              aria-label={t('htmlPreview.inDefault')}
              onClick={preview}
            />
          }
        >
          <HugeiconsIcon icon={BrowserIcon} size={13} strokeWidth={1.9} aria-hidden />
          {t('htmlPreview.preview')}
        </TooltipTrigger>
        <TooltipContent>{t('htmlPreview.inDefault')}</TooltipContent>
      </Tooltip>
    </span>
  )
}

/** The browser preview and the original source are always separate menu actions. */
function PageItems({ page, onOpen }: { page: PagePreview; onOpen: () => void }) {
  const { t } = useTranslation('files')
  const browser = useDefaultBrowser()
  useEffect(loadSiteIcons, [])
  return (
    <>
      <ContextMenuItem onClick={page.inBrowser}>
        <DefaultBrowserIcon browser={browser} className="size-3.75" />
        {t('htmlPreview.inDefault')}
      </ContextMenuItem>
      <ContextMenuItem onClick={onOpen}>
        <HugeiconsIcon icon={File01Icon} strokeWidth={1.9} aria-hidden />
        {t('htmlPreview.openFile')}
      </ContextMenuItem>
      <ContextMenuSeparator />
    </>
  )
}

/**
 * A file reference in a reply, drawn like the thread's links: the file's icon and name over one
 * line, with a scrollable preview on hover on desktop.
 */
export function FileLink({
  file,
  label,
  'data-icon-gap-start': iconGapStart,
  'data-icon-gap-end': iconGapEnd,
}: { file: FileRef & { projectPath: string }; label?: ReactNode } & IconGapProps) {
  const sessionId = useContext(SessionIdContext)
  const fileRoot = file.root ?? file.projectPath
  const htmlPreviewAllowed = useHtmlPreview(sessionId, fileRoot)
  const targetKey = `${fileRoot}\0${file.path}`
  const [detectedFolderKey, setDetectedFolderKey] = useState<string | null>(null)
  const range = normalizeLineRange(file.line, file.endLine)
  const grantSessionId = file.granted && sessionId ? sessionId : undefined
  const previewSource = useMemo<FilePreviewSource>(
    () => ({
      kind: 'project',
      projectPath: fileRoot,
      path: file.path,
      ...(!file.folder && shouldReadAsText(file.path, range) && { asText: true }),
      ...(grantSessionId && { sessionId: grantSessionId }),
    }),
    [fileRoot, file.path, file.folder, range, grantSessionId],
  )
  const localScope = useMemo<LocalFileAccessScope>(
    () => ({
      projectPath: fileRoot,
      relativePath: file.path,
      ...(grantSessionId && { sessionId: grantSessionId }),
    }),
    [fileRoot, file.path, grantSessionId],
  )
  const isFolder =
    file.folder === true || detectedFolderKey === targetKey || isDetectedDirectory(previewSource)
  const page = !isFolder && htmlPreviewAllowed ? sessionPage(sessionId, file) : null
  const rootOption = file.root ? { root: file.root } : undefined
  const folderOptions = {
    ...rootOption,
    ...(grantSessionId && { sessionId: grantSessionId }),
  }
  return (
    <FileChip
      path={file.path}
      line={file.line}
      endLine={file.endLine ?? null}
      folder={isFolder}
      label={label}
      projectPath={fileRoot}
      hostFile={hostFilePath(fileRoot, file.path)}
      localScope={localScope}
      previewSource={previewSource}
      onOpen={
        isFolder
          ? () => revealFolder(file.projectPath, file.path, folderOptions)
          : page
            ? () =>
                openFile(file.projectPath, file.path, file.line, {
                  preview: true,
                  ...folderOptions,
                })
            : () => openSessionFile(sessionId, file)
      }
      onOpenEntry={(entryPath, entryFolder) => {
        if (entryFolder) revealFolder(file.projectPath, entryPath, folderOptions)
        else openSessionFile(sessionId, { ...file, path: entryPath, folder: false, line: null })
      }}
      onDetectedFolder={() => setDetectedFolderKey(targetKey)}
      onDownload={
        canDownloadFromProject(fileRoot)
          ? isFolder
            ? () => void downloadProjectArchive(fileRoot, [file.path])
            : () => void downloadProjectFile(fileRoot, file.path)
          : null
      }
      page={page ? { inBrowser: page } : null}
      data-icon-gap-start={iconGapStart}
      data-icon-gap-end={iconGapEnd}
    />
  )
}

/** A link to a file or folder of the session agent's own folder, drawn the same; files open read-only. */
export function AgentFileLink({
  file,
  label,
  'data-icon-gap-start': iconGapStart,
  'data-icon-gap-end': iconGapEnd,
}: { file: AgentFileRef; label?: ReactNode } & IconGapProps) {
  const targetKey = `${file.sessionId}\0${file.path}`
  const [detectedFolderKey, setDetectedFolderKey] = useState<string | null>(null)
  const previewSource = useMemo<FilePreviewSource>(
    () => ({ kind: 'agent', sessionId: file.sessionId, path: file.path }),
    [file.sessionId, file.path],
  )
  const isFolder =
    file.folder === true || detectedFolderKey === targetKey || isDetectedDirectory(previewSource)
  return (
    <FileChip
      path={file.path}
      line={file.line}
      endLine={file.endLine ?? null}
      folder={isFolder}
      label={label}
      projectPath={file.projectPath}
      hostFile={file.path}
      previewSource={previewSource}
      onOpen={
        isFolder
          ? null
          : () =>
              openFile(file.projectPath, file.path, file.line, {
                preview: true,
                preferReader: true,
                agent: { sessionId: file.sessionId, agentId: file.agentId },
              })
      }
      onDetectedFolder={() => setDetectedFolderKey(targetKey)}
      onDownload={(() => {
        if (!canDownloadFromProject(file.projectPath)) return null
        const hostId = transferHostIdOf(file.projectPath)
        if (!hostId) return null
        return isFolder
          ? () => void downloadHostArchive(hostId, [file.path])
          : () => void downloadHostFile(hostId, file.path)
      })()}
      data-icon-gap-start={iconGapStart}
      data-icon-gap-end={iconGapEnd}
    />
  )
}

// A local path from a reply always needs permission before opening outside the project.
export function OutsideFileLink({
  file,
  label,
  'data-icon-gap-start': iconGapStart,
  'data-icon-gap-end': iconGapEnd,
}: { file: OutsideFile; label?: ReactNode } & IconGapProps) {
  const { t } = useTranslation('files')
  const { path, folder, remote } = file
  const replyId = useContext(ReplyContext)
  const sideChat = useSideChat()
  const sessionId = sideChat?.mainId ?? replyId
  const projectPath = useContext(ProjectPathContext)
  const hostId = remote && !folder && projectPath ? transferHostIdOf(projectPath) : null
  const download = hostId ? () => void downloadHostFile(hostId, path) : null
  const local = !remote && !folder
  const page = local && HTML_PREVIEW_EXTENSION.test(path)
  const preview = local && !page && canPreviewOutside(path)
  const range = normalizeLineRange(file.line, file.endLine)
  const previewPage = page && range === null
  const reveal = local && range === null && revealMediaByName(path)
  const lineLabel = formatLineRange(range)
  const showIn = t('preview.showIn', { name: fileManagerName() })
  const copy = () => copyFilePathText(path)
  const locate = () => locateOutsideFile(path)
  const open = () => openOutsideSessionFile(sessionId, projectPath, path, file.line)
  const browser = () => openConfirmedFile(path, true)
  const inPanel = () => openOutsideSessionFile(sessionId, projectPath, path, file.line, true)
  const action = remote
    ? t(download ? 'transfer.download' : 'tree.copyPath')
    : folder || reveal
      ? showIn
      : previewPage
        ? t('htmlPreview.inDefault')
        : preview || page
          ? t('preview.inSidePanel')
          : t('preview.openWithDefault')
  const chip = (
    <ContextMenu>
      <ContextMenuTrigger
        className="select-auto"
        render={
          <button
            type="button"
            data-file-ref=""
            data-folder-ref={folder ? '' : undefined}
            data-icon-gap-start={!previewPage ? iconGapStart : undefined}
            data-icon-gap-end={!previewPage ? iconGapEnd : undefined}
            title={`${formatFileTarget(path, range)}\n${t('link.outside')}`}
            aria-label={`${action}: ${path} (${t('link.outside')})`}
            onClick={(event) => {
              if (remote) (download ?? copy)()
              else if (folder) locate()
              else if (isMod(event)) openConfirmedFile(path)
              else open()
            }}
          />
        }
      >
        <span data-kettu-slot="link" className="thread-link">
          <FileTypeIcon
            path={path}
            folder={folder}
            className="relative -top-[1.5px] mr-1.5 inline-block size-4 align-middle"
          />
          {label ?? (
            <>
              {nameOf(path.replaceAll('\\', '/'))}
              {lineLabel && <span className="text-tertiary">:{lineLabel}</span>}
            </>
          )}
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-56">
        <ContextMenuGroup>
          <ContextMenuLabel>{t('link.outside')}</ContextMenuLabel>
          {download && (
            <ContextMenuItem onClick={download}>
              <HugeiconsIcon icon={Download01Icon} strokeWidth={1.9} aria-hidden />
              {t('transfer.download')}
            </ContextMenuItem>
          )}
          {page && <PageItems page={{ inBrowser: browser }} onOpen={inPanel} />}
          {preview && (
            <ContextMenuItem onClick={inPanel}>
              <HugeiconsIcon icon={SidebarRightIcon} strokeWidth={1.9} aria-hidden />
              {t('preview.inSidePanel')}
            </ContextMenuItem>
          )}
          {local && (
            <ContextMenuItem onClick={() => openConfirmedFile(path)}>
              <HugeiconsIcon icon={LinkSquare02Icon} strokeWidth={1.9} aria-hidden />
              {t('preview.openWithDefault')}
            </ContextMenuItem>
          )}
          {!remote && (
            <ContextMenuItem onClick={locate}>
              <HugeiconsIcon icon={FolderOpenIcon} strokeWidth={1.9} aria-hidden />
              {showIn}
            </ContextMenuItem>
          )}
          <ContextMenuItem onClick={copy}>
            <HugeiconsIcon icon={Link01Icon} strokeWidth={1.9} aria-hidden />
            {t('tree.copyPath')}
          </ContextMenuItem>
        </ContextMenuGroup>
      </ContextMenuContent>
    </ContextMenu>
  )
  return previewPage ? (
    <PageLink
      chip={chip}
      preview={browser}
      data-icon-gap-start={iconGapStart}
      data-icon-gap-end={iconGapEnd}
    />
  ) : (
    chip
  )
}
