import { offeredProviderModels } from '@shared/providers'
import type { ApiModel } from '@shared/settings'
import type { HttpOpener } from '../plugin-runtime/http-open'
import { askProvider } from '../plugin-runtime/model-request'
import type { SmallModelRequest, SmallModelAnswer } from '../outline-titles'
import type { HiddenRuntime } from '../reports'
import type { ProviderLibraryService } from './index'
import {
  runHiddenLightTask,
  type LightTarget,
  type RunHiddenLightTaskInput,
  type RunHiddenLightTaskResult,
} from '../light-model'

export interface ApiRuntime {
  name: string
  ask(request: SmallModelRequest): Promise<SmallModelAnswer>
}
export type LightRuntime = HiddenRuntime | ApiRuntime
export type ApiResolver = (choice: ApiModel) => ApiRuntime

export function directModel(
  library: Pick<ProviderLibraryService, 'get' | 'getSecretKey'>,
  open: HttpOpener,
  choice: ApiModel,
): ApiRuntime {
  const provider = library.get(choice.providerId)
  if (!provider?.apiOnly || provider.disabled || provider.key.unconfirmed)
    throw new Error('API provider unavailable')
  const model = offeredProviderModels(provider).find((m) => m.id === choice.model)
  if (!model) throw new Error('API model unavailable')
  const key = library.getSecretKey(provider.id)
  if (!key && provider.authKind !== 'none' && !provider.isLocal)
    throw new Error('API key unavailable')
  return {
    name: provider.name,
    async ask(request) {
      const timeout = AbortSignal.timeout(
        Math.max(1, request.maxTimeoutMs ?? request.timeoutMs ?? 60000),
      )
      const reply = await askProvider({
        open,
        provider,
        key,
        model,
        custom: true,
        question: {
          system: null,
          messages: [{ role: 'user', content: request.prompt }],
          maxTokens: null,
        },
        onText: () => {},
        signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout,
      })
      if (!reply.text.trim() || reply.truncated) throw new Error('Incomplete API response')
      return { messages: [reply.text], model: model.id }
    },
  }
}

export type TaskTarget = LightTarget | { agentId: null; name: string; model: LightTarget['model'] }
export type TaskResult<T> = Omit<RunHiddenLightTaskResult<T>, 'target'> & { target: TaskTarget }
export async function runConfiguredTask<T>(
  input: Omit<RunHiddenLightTaskInput<T>, 'run'> & {
    api?: ApiResolver
    run(runtime: LightRuntime, target: TaskTarget): Promise<T>
  },
): Promise<TaskResult<T>> {
  if (input.setting.mode !== 'api') return runHiddenLightTask(input)
  if (!input.api) throw new Error('API provider unavailable')
  const runtime = input.api(input.setting)
  const target: TaskTarget = {
    agentId: null,
    name: runtime.name,
    model: { model: input.setting.model, small: false, pinned: true },
  }
  return { target, value: await input.run(runtime, target), fallback: null }
}
