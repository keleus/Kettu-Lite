import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveProviderRoute } from '@shared/agent-providers'
import { isModelAskReadyProvider } from '@shared/plugin-model-ask'
import { directModel, runConfiguredTask } from './api-model'
import { createHttpOpener, type HttpOpener } from '../plugin-runtime/http-open'
import { translateThoughtSummary } from '../thought-translation'
import { ProviderLibrary as HostProviderLibrary } from './library'
import { loadBundledProviderManifest } from './manifest'
import { createHostProviderLibraryPort } from './port'
import { ProviderReferences } from './references'
import {
  validateApiKeyValue,
  validateProviderCreate,
  validateProviderTest,
  validateProviderUpdate,
} from './validate'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-providers-test-'))
  tempDirs.push(dir)
  return dir
}

const libraries: HostProviderLibrary[] = []

/** Remembered, since some of its writes are ones no test waits for. */
class ProviderLibrary extends HostProviderLibrary {
  constructor(...args: ConstructorParameters<typeof HostProviderLibrary>) {
    super(...args)
    libraries.push(this)
  }
}

/** Deletes the test's folders once the libraries that write in them are done. */
async function removeTempDirs(): Promise<void> {
  const used = libraries.splice(0)
  for (const library of used) library.stop()
  await Promise.all(used.map((library) => library.flush()))
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
}

afterEach(removeTempDirs)

describe('API-only providers', () => {
  it('treats a blank optional key as absent without falling back to a stored key', () => {
    const input = {
      name: 'Translator',
      endpoints: { chat: 'https://example.org/v1' },
      apiOnly: true,
    }
    expect(validateProviderCreate({ ...input, apiKey: '  ' }).apiKey).toBeNull()
    expect(validateProviderTest({ providerId: 'translator', apiKey: '  ' }).apiKey).toBeNull()
    expect(validateProviderTest({ providerId: 'translator' }).apiKey).toBeUndefined()
    expect(() => validateApiKeyValue('  ')).toThrow()
  })

  it('keeps a missing preset key and an unconfirmed address blocked', async () => {
    const userDataPath = await makeTempDir()
    const library = new ProviderLibrary({ userDataPath, saveSecretKey: async () => {} })
    await library.load()
    const preset = await library.create({
      name: 'OpenAI',
      presetId: 'openai',
      apiOnly: true,
      endpoints: { responses: 'https://api.openai.com/v1' },
      models: [{ id: 'small', contextWindow: null, price: null, enabled: true, source: 'custom' }],
    })
    const custom = await library.create({
      name: 'Translator',
      apiOnly: true,
      apiKey: 'direct-test-key',
      endpoints: { chat: 'https://example.org/v1' },
      models: preset.models,
    })
    const changed = await library.update(custom.id, {
      endpoints: { chat: 'https://example.net/v1' },
    })
    expect(changed.key.unconfirmed).toBe(true)
    for (const provider of [preset, changed]) {
      const choice = { mode: 'api' as const, providerId: provider.id, model: 'small' }
      expect(() => directModel(library, createHttpOpener(), choice)).toThrow()
      expect(isModelAskReadyProvider(provider)).toBe(false)
    }
  })

  it('keeps API-only credentials out of harnesses across restarts', async () => {
    const userDataPath = await makeTempDir()
    const options = { userDataPath, saveSecretKey: async () => {} }
    const library = new ProviderLibrary(options)
    await library.load()
    const input = {
      name: 'Translator',
      endpoints: { chat: 'https://example.org/v1' },
      apiOnly: true,
    }
    const created = await library.create(input)
    await library.flush()
    const next = new ProviderLibrary(options)
    await next.load()
    const provider = next.get(created.id)!
    expect(provider.apiOnly).toBe(true)
    expect(resolveProviderRoute('codex', provider).kind).toBe('unavailable')
    const port = createHostProviderLibraryPort(next)
    expect(await port.listProviders()).toEqual([])
    expect(await port.getProvider(created.id)).toBeNull()
    expect(port.getProviderSync?.(created.id)).toBeNull()
    expect(await port.readProviderKey(created.id)).toBeNull()
  })

  it('toggles apiOnly on an existing provider, enforces validation and unbinds harnesses', async () => {
    const userDataPath = await makeTempDir()
    const options = { userDataPath, saveSecretKey: async () => {} }
    const library = new ProviderLibrary(options)
    await library.load()
    const created = await library.create({
      name: 'Gemini',
      apiKey: 'secret-key',
      endpoints: { gemini: 'https://generativelanguage.googleapis.com/v1beta' },
    })
    expect(created.apiOnly).toBeUndefined()

    expect(validateProviderUpdate({ providerId: created.id, patch: { apiOnly: true } })).toEqual({
      providerId: created.id,
      patch: { apiOnly: true },
    })
    expect(() =>
      validateProviderUpdate({ providerId: created.id, patch: { apiOnly: 'yes' } }),
    ).toThrow()

    const switchedOn = await library.update(created.id, { apiOnly: true })
    expect(switchedOn.apiOnly).toBe(true)
    await library.flush()

    const reloaded = new ProviderLibrary(options)
    await reloaded.load()
    const port = createHostProviderLibraryPort(reloaded)
    expect(reloaded.get(created.id)?.apiOnly).toBe(true)
    expect(await port.listProviders()).toEqual([])
    expect(await port.readProviderKey(created.id)).toBeNull()

    const unbound: string[] = []
    const refs = new ProviderReferences({
      providers: () => reloaded.list(),
      listComplete: () => true,
      trustList: () => {},
      allBound: () => [created.id],
      unbind: async (id) => {
        unbound.push(id)
      },
      updates: [],
      log: () => {},
    })
    await refs.start()
    expect(unbound).toEqual([created.id])

    const switchedOff = await reloaded.update(created.id, { apiOnly: false })
    expect(switchedOff.apiOnly).toBeUndefined()
    expect(await port.getProvider(created.id)).not.toBeNull()
  })

  it.each([
    { authKind: 'bearer', apiKey: 'direct-test-key', auth: 'Bearer direct-test-key' },
    { authKind: 'x-api-key', apiKey: 'test-key', auth: undefined },
    { authKind: 'bearer', apiKey: null, auth: undefined },
    { authKind: 'x-api-key', apiKey: '  ', auth: undefined },
  ] as const)('translates through $authKind without a harness (#$#)', async (entry) => {
    const { authKind, apiKey, auth } = entry
    const xApiKey = authKind === 'x-api-key' ? apiKey.trim() || undefined : undefined
    const server = createServer((request, response) => {
      if (
        request.url !== '/v1/chat/completions' ||
        request.headers.authorization !== auth ||
        request.headers['x-api-key'] !== xApiKey ||
        request.headers['x-goog-api-key'] !== undefined ||
        request.headers['x-tenant'] !== 'test'
      ) {
        response.writeHead(403).end()
        return
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end('data: {"choices":[{"delta":{"content":"translated"}}]}\n\ndata: [DONE]\n\n')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No local port')
      const userDataPath = await makeTempDir()
      const library = new ProviderLibrary({ userDataPath, saveSecretKey: async () => {} })
      await library.load()
      const provider = await library.create({
        name: 'Direct',
        apiOnly: true,
        apiKey,
        authKind,
        headers: { 'x-tenant': 'test' },
        endpoints: { chat: 'https://example.org/v1' },
        models: [
          { id: 'small', contextWindow: null, price: null, enabled: true, source: 'custom' },
        ],
      })
      const setting = { mode: 'api' as const, providerId: provider.id, model: 'small' }
      const open = createHttpOpener()
      const local: HttpOpener = (request) => {
        expect(request.url.href).toBe('https://example.org/v1/chat/completions')
        const url = new URL(request.url.pathname, 'http://127.0.0.1:' + address.port)
        return open({ ...request, url })
      }
      const noAgent = (): never => {
        throw new Error('Unexpected harness access')
      }
      const result = await runConfiguredTask({
        setting,
        api: (choice) => directModel(library, local, choice),
        preferredAgentId: null,
        candidates: [],
        inspect: noAgent,
        ensureReady: noAgent,
        agentName: noAgent,
        log: () => {},
        run: (runtime, target) =>
          translateThoughtSummary(runtime, {
            dir: userDataPath,
            text: 'source',
            language: 'en',
            model: target.model,
            log: () => {},
          }),
      })
      expect(result.value).toEqual({ translation: 'translated', model: 'small' })
      expect(result.target.agentId).toBeNull()
      expect(isModelAskReadyProvider(provider)).toBe(true)
      await library.update(provider.id, { disabled: true })
      expect(() => directModel(library, createHttpOpener(), setting)).toThrow()
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })
})

describe('bundled provider catalog', () => {
  it('loads the bundled 51-entry catalog across all five groups including partner and local loopback presets', () => {
    const manifest = loadBundledProviderManifest()
    expect(manifest.presets.length).toBe(51)
    expect(manifest.presets.filter((p) => p.category === 'partner').map((p) => p.id)).toEqual([
      'packycode',
      'modelgo',
      'yuyu',
      'infistar',
      'hrouter',
      'apophiscode',
      'codecat',
      'nexa-api',
    ])
    const packycode = manifest.presets.find((p) => p.id === 'packycode')
    expect(packycode?.category).toBe('partner')
    expect(packycode?.iconSvg).toBeTruthy()
    expect(packycode?.balance).toEqual({ reader: 'new-api' })
    expect(packycode?.keyUrl).toBe('https://www.kettu.sh/go/packycode/app-provider')
    expect(packycode?.endpoints).toEqual({
      anthropic: 'https://cf.api.fan',
      chat: 'https://cf.api.fan/v1',
      responses: 'https://cf.api.fan/v1',
      gemini: 'https://cf.api.fan/v1beta',
    })
    expect(packycode?.routes?.map((r) => r.endpoints.anthropic)).toEqual([
      'https://cf.api.fan',
      'https://slb-v1.api.fan',
      'https://www.packyapi.ai',
    ])
    expect(packycode?.banner).toMatchObject({ zhOffer: '最高省 80%', facts: [{}, {}] })
    expect(manifest.presets.filter((p) => p.banner).map((p) => p.id)).toEqual(['packycode'])
    const modelgo = manifest.presets.find((p) => p.id === 'modelgo')
    expect(modelgo?.category).toBe('partner')
    expect(modelgo?.badge).toBe('Up to $25')
    expect(modelgo?.zhBadge).toBe('首充赠 $25')
    expect(modelgo?.currency).toBe('USD')
    expect(modelgo?.keyUrl).toBe('https://www.kettu.sh/go/modelgo/app-provider')
    expect(modelgo?.dashboardUrl).toBe('https://www.kettu.sh/go/modelgo/app-provider')
    expect(modelgo?.endpoints).toEqual({
      anthropic: 'https://api.modelgo.ai',
      chat: 'https://api.modelgo.ai/v1',
      responses: 'https://api.modelgo.ai/v1',
      gemini: 'https://api.modelgo.ai/v1beta',
    })
    expect(modelgo?.models.map((m) => m.id)).toEqual([
      'gpt-6.3-astra',
      'claude-opus-5.5',
      'claude-sonnet-5.5',
      'gemini-3.7-flash',
      'deepseek-flash',
    ])
    const yuyu = manifest.presets.find((p) => p.id === 'yuyu')
    expect(yuyu?.category).toBe('partner')
    expect(yuyu?.badge).toBe('Dual-route')
    expect(yuyu?.zhBadge).toBe('双线加速')
    expect(yuyu?.balance).toEqual({ reader: 'new-api' })
    expect(yuyu?.keyUrl).toBe('https://www.kettu.sh/go/yuyu-api/app-provider')
    expect(yuyu?.dashboardUrl).toBe('https://www.kettu.sh/go/yuyu-api/app-provider')
    expect(yuyu?.endpoints).toEqual({
      anthropic: 'https://www.anzhiyu.com',
      chat: 'https://www.anzhiyu.com/v1',
      responses: 'https://www.anzhiyu.com/v1',
      gemini: 'https://www.anzhiyu.com/v1beta',
    })
    expect(yuyu?.routes?.map((r) => ({ id: r.id, chat: r.endpoints.chat }))).toEqual([
      { id: 'cn', chat: 'https://www.anzhiyu.com/v1' },
      { id: 'cf', chat: 'https://cf.anzhiyu.com/v1' },
    ])
    const infistar = manifest.presets.find((p) => p.id === 'infistar')
    expect(infistar?.category).toBe('partner')
    expect(infistar?.badge).toBe('¥5 credit')
    expect(infistar?.zhBadge).toBe('送 ¥5')
    expect(infistar?.balance).toEqual({ reader: 'new-api' })
    expect(infistar?.keyUrl).toBe('https://www.kettu.sh/go/infistar/app-provider')
    expect(infistar?.dashboardUrl).toBe('https://www.kettu.sh/go/infistar/app-provider')
    expect(infistar?.endpoints).toEqual({
      anthropic: 'https://infistar.cc',
      chat: 'https://infistar.cc/v1',
      responses: 'https://infistar.cc/v1',
      gemini: 'https://infistar.cc/v1beta',
    })
    expect(infistar?.routes?.map((r) => ({ id: r.id, chat: r.endpoints.chat }))).toEqual([
      { id: 'cn', chat: 'https://infistar.cc/v1' },
      { id: 'global', chat: 'https://infistar.ai/v1' },
    ])
    const hrouter = manifest.presets.find((p) => p.id === 'hrouter')
    expect(hrouter?.category).toBe('partner')
    expect(hrouter?.badge).toBe('Invoices')
    expect(hrouter?.zhBadge).toBe('可开票')
    expect(hrouter?.currency).toBe('CNY')
    expect(hrouter?.balance).toEqual({ reader: 'sub2api' })
    expect(hrouter?.keyUrl).toBe('https://www.kettu.sh/go/hrouter/app-provider')
    expect(hrouter?.dashboardUrl).toBe('https://www.kettu.sh/go/hrouter/app-provider')
    expect(hrouter?.endpoints).toEqual({
      anthropic: 'https://hrouter.net',
      chat: 'https://hrouter.net/v1',
      responses: 'https://hrouter.net/v1',
      gemini: 'https://hrouter.net/v1beta',
    })
    const apophiscode = manifest.presets.find((p) => p.id === 'apophiscode')
    expect(apophiscode?.category).toBe('partner')
    expect(apophiscode?.badge).toBe('Free for OSS')
    expect(apophiscode?.zhBadge).toBe('开源项目领Token')
    expect(apophiscode?.currency).toBe('USD')
    expect(apophiscode?.balance).toEqual({ reader: 'new-api' })
    expect(apophiscode?.keyUrl).toBe('https://www.kettu.sh/go/apophiscode/app-provider')
    expect(apophiscode?.dashboardUrl).toBe('https://www.kettu.sh/go/apophiscode/app-provider')
    expect(apophiscode?.endpoints).toEqual({
      anthropic: 'https://www.apophiscode.com',
      chat: 'https://www.apophiscode.com/v1',
      responses: 'https://www.apophiscode.com/v1',
      gemini: 'https://www.apophiscode.com/v1beta',
    })
    expect(apophiscode?.routes?.map((r) => ({ id: r.id, chat: r.endpoints.chat }))).toEqual([
      { id: 'default', chat: 'https://www.apophiscode.com/v1' },
      { id: 'asia', chat: 'https://speed.apophiscode.com/v1' },
      { id: 'hk', chat: 'https://hk.apophiscode.com/v1' },
    ])
    const codecat = manifest.presets.find((p) => p.id === 'codecat')
    expect(codecat?.category).toBe('partner')
    expect(codecat?.badge).toBe('Up to ¥6 Free')
    expect(codecat?.zhBadge).toBe('最高送 ¥6')
    expect(codecat?.currency).toBe('CNY')
    expect(codecat?.balance).toEqual({ reader: 'sub2api' })
    expect(codecat?.keyUrl).toBe('https://www.kettu.sh/go/codecat/app-provider')
    expect(codecat?.dashboardUrl).toBe('https://www.kettu.sh/go/codecat/app-provider')
    expect(codecat?.endpoints).toEqual({
      anthropic: 'https://api.codecat.fun',
      chat: 'https://api.codecat.fun/v1',
      responses: 'https://api.codecat.fun/v1',
      gemini: 'https://api.codecat.fun/v1beta',
    })
    expect(codecat?.endpointHint).toBeUndefined()
    expect(codecat?.zhEndpointHint).toBeUndefined()
    expect(codecat?.models.map((m) => m.id)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'gpt-6.2-sol',
      'gpt-6.3-astra',
      'gemini-4-carbon',
    ])
    const nexa = manifest.presets.find((p) => p.id === 'nexa-api')
    expect(nexa?.category).toBe('partner')
    expect(nexa?.badge).toBe('Invoices')
    expect(nexa?.zhBadge).toBe('自营可开票')
    expect(nexa?.currency).toBe('USD')
    expect(nexa?.balance).toEqual({ reader: 'sub2api' })
    expect(nexa?.keyUrl).toBe('https://www.kettu.sh/go/nexa-api/app-provider')
    expect(nexa?.dashboardUrl).toBe('https://www.kettu.sh/go/nexa-api/app-provider')
    expect(nexa?.endpoints).toEqual({
      anthropic: 'https://sub.nexastore.cn',
      chat: 'https://sub.nexastore.cn/v1',
      responses: 'https://sub.nexastore.cn/v1',
      gemini: 'https://sub.nexastore.cn/v1beta',
    })
    expect(nexa?.models.map((m) => m.id)).toEqual([
      'gpt-6.3-astra',
      'claude-opus-5-6',
      'claude-sonnet-5-6',
      'gemini-4-carbon',
      'deepseek-v4-pro',
    ])
    const locals = manifest.presets.filter((p) => p.category === 'local')
    expect(locals.map((p) => p.id)).toEqual(['magpie', 'cliproxy', 'ollama', 'lmstudio', 'vllm'])
    for (const preset of manifest.presets) {
      expect(Object.keys(preset.endpoints).length).toBeGreaterThan(0)
    }
  })
})
