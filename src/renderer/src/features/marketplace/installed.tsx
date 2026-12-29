import { LooksList } from './installed-looks'
import { useHereLooks } from './installed-things'
import { useInstalledWork } from './installed-work'

export function InstalledView() {
  const looks = useHereLooks(true)
  const work = useInstalledWork(looks)
  return (
    <div className="mkt-list">
      <LooksList things={looks} work={work} />
      {work.dialogs}
    </div>
  )
}
