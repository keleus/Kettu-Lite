import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { DEFAULT_SKILL_PROMPT } from '@shared/kettu-builtin'
import { replyCardsPrompt, type ReplyCardMode, type ReplyCardOffer } from '@shared/reply-cards'
import { builtinSkillIndex, GUIDE_TOOL, type GuideFlags } from '../guide/guide'
import { PLAN_TOOL } from '../plan-tool'
import { INFRA_TOOLS } from './service-catalog'
import { TOOL_GROUPS } from './tool-groups'

interface PromptOptions {
  native: boolean
  plan: boolean
  cards?: { mode: ReplyCardMode; offers: readonly ReplyCardOffer[] }
}

export function sessionToolPrompt(
  tools: readonly Tool[],
  flags: GuideFlags,
  { native, plan, cards }: PromptOptions,
): string {
  const mode = flags.skillPrompt ?? DEFAULT_SKILL_PROMPT
  const parts: string[] = []
  if (mode !== 'manual') {
    const names = new Set(tools.map((tool) => tool.name))
    if (native || names.has(GUIDE_TOOL)) {
      const groups = new Set<string>()
      for (const name of names) {
        const group = TOOL_GROUPS.get(name)
        if (group && !INFRA_TOOLS.has(name)) groups.add(group)
      }
      parts.push(builtinSkillIndex(flags, native, groups))
    }
    if (plan && names.has(PLAN_TOOL) && (mode === 'proactive' || cards?.mode === 'auto')) {
      parts.push(
        'For multi-stage work, start and update one live plan with `set_plan` if no other tracker is in use. Skip duplicate step cards.',
      )
    }
  }
  // Reply cards have their own explicit preference, independent of skill discovery.
  if (cards) parts.push(replyCardsPrompt(cards.mode, cards.offers))
  return parts.filter(Boolean).join('\n\n')
}
