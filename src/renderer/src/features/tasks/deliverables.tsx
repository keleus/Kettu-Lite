// A task's files and links, with text labels for historical document handoffs.

import { useTranslation } from 'react-i18next'
import type { TaskDeliverable } from '@shared/workflow'
import { mapWslPathToWindows } from '@shared/wsl-path'
import { parseFileRef } from '@renderer/features/files/file-refs'
import { isDocumentFile, openProjectFile } from '@renderer/features/files/project-file'
import { FileTypeIcon } from '@renderer/features/files/file-type-icon'
import { nameOf } from '@renderer/features/files/paths'
import { openConfirmedFile } from '@renderer/features/files/session-file'
import { useLocalWslDistroForPath } from '@renderer/features/files/wsl-local'
import { ConfirmedLink } from '@renderer/features/session/link-confirm'
import { cn } from '@renderer/lib/utils'
import { revealFolder, useFilesStore } from '@renderer/stores/files'

function deliverableKey(item: TaskDeliverable): string {
  switch (item.kind) {
    case 'pull_request':
    case 'link':
      return `${item.kind}:${item.url}`
    case 'document':
      return `document:${item.artifactId}`
    case 'file':
      return `file:${item.path}`
  }
}

export function DeliverableRows({
  deliverables,
  projectPath,
  local,
  className,
}: {
  deliverables: TaskDeliverable[]
  projectPath: string | null
  local: boolean
  className?: string
}) {
  if (deliverables.length === 0) return null
  return (
    <ul className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      {deliverables.map((item) => (
        <li key={deliverableKey(item)} className="min-w-0 text-small text-(--thread-text)">
          <Row item={item} projectPath={projectPath} local={local} />
        </li>
      ))}
    </ul>
  )
}

function Row({
  item,
  projectPath,
  local,
}: {
  item: TaskDeliverable
  projectPath: string | null
  local: boolean
}) {
  const { t } = useTranslation('tasks')
  switch (item.kind) {
    case 'pull_request':
      return <ConfirmedLink url={item.url} />
    case 'link':
      return (
        <>
          <ConfirmedLink url={item.url}>{item.title}</ConfirmedLink>
          <Detail text={item.detail} />
        </>
      )
    case 'document':
      return (
        <>
          <span>{item.title}</span>
          <Detail text={t('deliverables.version', { version: item.version })} />
        </>
      )
    case 'file':
      return <FileDeliverableRow item={item} projectPath={projectPath} local={local} />
  }
}

function FileDeliverableRow({
  item,
  projectPath,
  local,
}: {
  item: Extract<TaskDeliverable, { kind: 'file' }>
  projectPath: string | null
  local: boolean
}) {
  const inside = projectPath ? parseFileRef(item.path, projectPath, true) : null
  const wslDistro = useLocalWslDistroForPath(projectPath)
  const knownFolder = useFilesStore((s) =>
    projectPath && inside
      ? s.byProject[projectPath]?.knownFolders.has(inside.path) === true
      : false,
  )
  const isFolder = inside?.trailingSlash === true || knownFolder
  const displayPath = item.path.replace(/\/+$/, '') || item.path
  const mappedLocalPath = local
    ? item.path
    : wslDistro
      ? mapWslPathToWindows(item.path, wslDistro)
      : null
  const open =
    projectPath && inside
      ? isFolder
        ? () => revealFolder(projectPath, inside.path)
        : () => openProjectFile(projectPath, inside.path, null, { preview: true })
      : local && !isFolder && isDocumentFile(item.path)
        ? () => openConfirmedFile(item.path)
        : mappedLocalPath
          ? () => void window.kettu.shell.showItem(mappedLocalPath)
          : null
  const label = (
    <>
      <FileTypeIcon
        path={displayPath}
        folder={isFolder}
        className="relative -top-[1.5px] mr-1.5 inline-block size-4 align-middle"
      />
      {item.title}
    </>
  )
  return (
    <>
      {open ? (
        <button type="button" title={item.path} className="text-left" onClick={open}>
          <span className="thread-link">{label}</span>
        </button>
      ) : (
        <span title={item.path}>{label}</span>
      )}
      <Detail
        text={item.detail ?? (nameOf(displayPath) === item.title ? null : nameOf(displayPath))}
      />
    </>
  )
}

function Detail({ text }: { text: string | null }) {
  if (!text) return null
  return <span className="text-(--thread-faint)"> · {text}</span>
}
