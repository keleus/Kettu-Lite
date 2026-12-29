import '../marketplace/market-styles'
import { useTranslation } from 'react-i18next'
import { BUILTIN_SKILL_PREFIX, parseItem } from '@renderer/features/marketplace/model'
import { SkillPage } from '@renderer/features/marketplace/skill-page'
import { settingsBack } from '@renderer/stores/view'
import McpSkills from './mcp-skills'

export default function BuiltinGuide({ item }: { item: string }) {
  const { t } = useTranslation('settings')
  const ref = parseItem(item)
  if (ref?.kind !== 'skill' || !ref.id.startsWith(BUILTIN_SKILL_PREFIX)) return <McpSkills />
  return (
    <div className="mkt h-auto! @container/ui-as-main">
      <SkillPage
        id={ref.id}
        tab="installed"
        back={{ label: t('sections.mcp-skills'), onBack: settingsBack }}
      />
    </div>
  )
}
