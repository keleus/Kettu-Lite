import { decodeProviderModelChoice, encodeProviderModelChoice } from '@shared/agent-providers'
import type { ModelProvider } from '@shared/providers'
import type { AgentId } from '@shared/thread'
import type { PickerModel } from '@renderer/components/affect/model-picker'
import type { pickerModels } from '@renderer/features/session/composer/picker-models'

export interface SideModelHints {
  /** Optional "Main chat" tag shown beside the main conversation's active model. */
  mainModelTag?: {
    agentId: AgentId
    modelId: string
    providerId: string | null
    label: string
  } | null
  /** Optional context-too-long disabling for models of the same agent whose window is known. */
  tooLongContext?: {
    agentId: AgentId
    used: number
    label: string
  } | null
}

interface ModelRows {
  direct: PickerModel[]
  more: PickerModel[]
}

export function sideModelRows(
  rows: ModelRows,
  agentId: AgentId | null,
  main: SideModelHints['mainModelTag'],
  context: SideModelHints['tooLongContext'],
  providers: readonly ModelProvider[],
  byValue: ReturnType<typeof pickerModels>['byValue'],
): ModelRows {
  if (!agentId || (agentId !== main?.agentId && agentId !== context?.agentId)) return rows
  const mainId =
    main?.agentId !== agentId
      ? null
      : main.providerId
        ? encodeProviderModelChoice(main.providerId, main.modelId)
        : main.modelId
  const decorate = (row: PickerModel): PickerModel => {
    const tagged = main && row.id === mainId ? { ...row, tag: main.label } : row
    if (context?.agentId !== agentId || context.used <= 0 || row.disabled) return tagged
    const choice = decodeProviderModelChoice(row.id)
    const limit = choice
      ? providers
          .find((provider) => provider.id === choice.providerId)
          ?.models.find((model) => model.id === choice.modelId)?.contextWindow
      : byValue.get(row.id)?.choice.contextWindow
    if (typeof limit !== 'number' || limit <= 0 || limit >= context.used) return tagged
    return {
      ...tagged,
      disabled: true,
      description: context.label,
      caption: context.label,
      speed: undefined,
      quality: undefined,
      cost: undefined,
      hideUnratedLabel: true,
    }
  }
  return { direct: rows.direct.map(decorate), more: rows.more.map(decorate) }
}
