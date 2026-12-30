// The empty side panel previews the files, Git changes, terminal, side chats and attached devices.
import { useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChangedFile } from '@shared/git'
import { ChangeBadge } from '@renderer/features/files/change-badge'
import { useFileChanges } from '@renderer/features/files/changes'
import { FileTypeIcon } from '@renderer/features/files/file-type-icon'
import { useChanges } from '@renderer/features/git/use-git-data'
import { useFilesStore } from '@renderer/stores/files'
import { useGitStore } from '@renderer/stores/git'
import { changeSquares, changedLines, topLines, type FileLine } from './surface-picture-lines'

export type PictureId = 'terminal' | 'side' | 'files' | 'git' | 'devices'

/** How many of the changed files the Git card lists. */
const LISTED_CHANGES = 2
/** A sheet with nothing on it yet. */
function BlankPaper() {
  return (
    <span className="ksc-paper ksc-blank">
      <i />
      <i />
      <i />
    </span>
  )
}

function TerminalPicture({ folder }: { folder: string | null }) {
  return (
    <span className="ksc-paper ksc-term">
      {folder && <span className="ksc-term__folder">{folder}</span>}
      <span>
        <b>❯</b>
        <i />
      </span>
    </span>
  )
}

function SidePicture() {
  return (
    <>
      <span className="ksc-paper ksc-main">
        <i className="w-[44%]" />
        <i className="w-[36%]" />
        <i className="w-[40%]" />
      </span>
      <span className="ksc-mini">
        <i />
        <i className="w-[88%]" />
        <i className="w-[64%]" />
      </span>
    </>
  )
}

function DevicesPicture() {
  const apps = Array.from({ length: 6 }, (_, index) => <i key={index} />)
  return (
    <span className="ksc-devices">
      <span className="ksc-tablet">{apps}</span>
      <span className="ksc-phone">{apps}</span>
    </span>
  )
}

function FilesPicture({ projectPath }: { projectPath: string }) {
  const paths = useFilesStore((s) => s.byProject[projectPath]?.paths)
  const { byPath } = useFileChanges(projectPath)
  const lines = useMemo<FileLine[]>(
    () => (byPath.size > 0 ? changedLines(byPath) : topLines(paths ?? [])),
    [byPath, paths],
  )
  if (lines.length === 0) return <BlankPaper />
  return (
    <span className="ksc-paper ksc-files">
      {lines.map((line) => (
        <span key={line.path} data-inside={line.inside || undefined}>
          <FileTypeIcon
            path={line.path}
            folder={line.folder}
            open={line.folder && !!line.open}
            projectPath={projectPath}
            className="size-3.5"
          />
          <span className="ksc-name">{line.name}</span>
          {line.status && <ChangeBadge status={line.status} className="ksc-files__badge" />}
        </span>
      ))}
    </span>
  )
}

function ChangeLine({ file }: { file: ChangedFile }) {
  const { added, removed } = changeSquares(file.insertions, file.deletions)
  return (
    <span>
      <span className="ksc-name">{file.path.slice(file.path.lastIndexOf('/') + 1)}</span>
      <span className="ksc-squares">
        {Array.from({ length: 5 }, (_, index) => (
          <i
            key={index}
            data-change={index < added ? 'added' : index < added + removed ? 'removed' : undefined}
          />
        ))}
      </span>
    </span>
  )
}

function GitPicture({ projectPath }: { projectPath: string }) {
  const { t } = useTranslation('shell')
  const inRepo = useGitStore((s) => !!s.status[projectPath]?.repo)
  const branch = useGitStore((s) => {
    const head = s.status[projectPath]?.head
    return head?.branch ?? head?.oid?.slice(0, 7) ?? null
  })
  const { data } = useChanges(projectPath, inRepo)
  if (!inRepo) return <BlankPaper />
  return (
    <span className="ksc-paper ksc-git">
      {branch && (
        <span>
          <span className="ksc-name ksc-git__branch">{branch}</span>
        </span>
      )}
      {data?.slice(0, LISTED_CHANGES).map((file) => (
        <ChangeLine key={file.path} file={file} />
      ))}
      {data?.length === 0 && (
        <span className="ksc-git__clean">{t('surfaces.cards.noChanges')}</span>
      )}
    </span>
  )
}

/** The picture of a kind. One that cannot be opened now shows nothing of the project. */
export function SurfacePicture({
  id,
  off,
  projectPath,
}: {
  id: PictureId
  off: boolean
  projectPath: string | null
}) {
  let picture: ReactNode
  if (id === 'terminal') {
    const folder = projectPath?.split(/[\\/]/).filter(Boolean).at(-1) ?? null
    picture = <TerminalPicture folder={off ? null : folder} />
  } else if (id === 'side') picture = <SidePicture />
  else if (id === 'devices') picture = <DevicesPicture />
  else if (off || projectPath === null) picture = <BlankPaper />
  else if (id === 'files') picture = <FilesPicture projectPath={projectPath} />
  else picture = <GitPicture projectPath={projectPath} />
  return (
    <span className="ksc-picture" data-kind={id} aria-hidden>
      {picture}
    </span>
  )
}
