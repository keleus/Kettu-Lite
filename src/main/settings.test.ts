import { defaultAgentPatch, startingAgent } from '@shared/agent-availability'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hostSettingsPart, splitSettingsPatch, withHostSettings } from '@shared/remote/host-admin'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { CATALOG, present } from '@shared/settings-catalog'
import { SettingsStore } from './settings'
import { hostSettings, mergeSettings, validateSettingsPatch } from './settings-schema'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'kettu-settings-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const save = (value: unknown): Promise<void> =>
  writeFile(join(dir, 'settings.json'), typeof value === 'string' ? value : JSON.stringify(value))

describe('the last used agent', () => {
  it('starts new sessions while no default agent was ever set, and never replaces a chosen one', async () => {
    await save({ version: 1, general: { defaultAgent: null } })
    const unset = await SettingsStore.load(dir)
    expect(unset.get().general.defaultAgentUnset).toBe('projectLast')
    expect(startingAgent(unset.get().general)).toBeNull()
    unset.agentUsed('codex~work')
    expect(hostSettings(unset.get(), 'en').defaultAgent).toBe('codex~work')
    await unset.flush()
    expect((await SettingsStore.load(dir)).get().general.lastUsedAgent).toBe('codex~work')

    await save({ version: 1, general: { defaultAgent: 'claude-code' } })
    const chosen = await SettingsStore.load(dir)
    const { general } = chosen.agentUsed('codex')
    expect(general.defaultAgent).toBe('claude-code')
    expect(startingAgent(general)).toBe('claude-code')
    await chosen.flush()
  })

  it('asks each time once the user chose that, and takes nothing but an agent id', async () => {
    const store = await SettingsStore.load(dir)
    store.agentUsed('codex')
    store.agentUsed({ id: 'claude-code' })
    store.agentUsed('not an agent')
    expect(store.get().general.lastUsedAgent).toBe('codex')
    store.update({ general: defaultAgentPatch('ask', store.get().general) })
    expect(startingAgent(store.get().general)).toBeNull()
    store.update({ general: defaultAgentPatch('last', store.get().general) })
    expect(startingAgent(store.get().general)).toBe('codex')
    expect(() => validateSettingsPatch({ general: { defaultAgentUnset: 'other' } })).toThrow()
    await store.flush()
    expect((await SettingsStore.load(dir)).get().general.defaultAgentUnset).toBe('last')
  })

  it('persists the project choice and falls back to the host when the project has no history', async () => {
    const store = await SettingsStore.load(dir)
    expect(store.get().general.defaultAgentUnset).toBe('projectLast')
    store.agentUsed('pi')
    store.update({ general: defaultAgentPatch('last', store.get().general) })
    store.update({ general: defaultAgentPatch('projectLast', store.get().general) })
    await store.flush()
    const { general } = (await SettingsStore.load(dir)).get()
    expect(general.defaultAgentUnset).toBe('projectLast')
    expect(startingAgent(general, 'codex~work')).toBe('codex~work')
    expect(startingAgent(general)).toBe('pi')
    expect(startingAgent({ ...general, defaultAgent: 'opencode' }, 'pi')).toBe('opencode')
    expect(startingAgent({ ...general, defaultAgentUnset: 'ask' }, 'pi')).toBeNull()
    expect(startingAgent({ ...general, defaultAgentUnset: 'last' }, 'codex')).toBe('pi')
  })

  it('is kept by each computer for itself, and an older one goes on asking', () => {
    const here = mergeSettings(DEFAULT_SETTINGS, { general: { lastUsedAgent: 'codex' } })
    const there = mergeSettings(DEFAULT_SETTINGS, { general: { lastUsedAgent: 'pi' } })
    const shown = withHostSettings(here, hostSettingsPart(there))
    expect(startingAgent(shown.general)).toBe('pi')
    expect(startingAgent(here.general)).toBe('codex')

    const older = hostSettingsPart(there)
    delete older.general.defaultAgentUnset
    delete older.general.lastUsedAgent
    const { general } = withHostSettings(here, older)
    expect(startingAgent(general)).toBeNull()
    expect(defaultAgentPatch('ask', general)).toEqual({ defaultAgent: null })
  })
})

describe('thread auto-expand settings', () => {
  it('uses defaults and keeps valid stored values on load', async () => {
    const fresh = (await SettingsStore.load(dir)).get().thread
    expect(fresh.autoExpandSteps).toBe(false)
    expect(fresh.autoExpandTools).toBe('none')
    expect(fresh.autoExpandDepth).toBe('details')
    expect(fresh.thoughtExpand).toBe('withBody')

    await save({ version: 1, thread: { autoExpandTools: 'none' } })
    expect((await SettingsStore.load(dir)).get().thread.thoughtExpand).toBe('withBody')

    await save({ version: 1, thread: { thoughtExpand: 'collapsed' } })
    expect((await SettingsStore.load(dir)).get().thread.thoughtExpand).toBe('collapsed')

    await save({
      version: 1,
      thread: {
        autoExpandSteps: true,
        autoExpandTools: 'all',
        autoExpandDepth: 'full',
        thoughtExpand: 'expanded',
      },
    })
    const loaded = (await SettingsStore.load(dir)).get().thread
    expect(loaded.autoExpandSteps).toBe(true)
    expect(loaded.autoExpandTools).toBe('all')
    expect(loaded.autoExpandDepth).toBe('full')
    expect(loaded.thoughtExpand).toBe('expanded')

    await save({
      version: 1,
      thread: {
        autoExpandSteps: 'true',
        autoExpandTools: 'errors',
        autoExpandDepth: 'deep',
        thoughtExpand: true,
      },
    })
    const fallback = (await SettingsStore.load(dir)).get().thread
    expect(fallback.autoExpandSteps).toBe(false)
    expect(fallback.autoExpandTools).toBe('none')
    expect(fallback.autoExpandDepth).toBe('details')
    expect(fallback.thoughtExpand).toBe('withBody')
  })

  it('validates, merges, persists and keeps thread expand settings on the client', async () => {
    const thread = {
      autoExpandSteps: true,
      autoExpandTools: 'failed',
      autoExpandDepth: 'groups',
      thoughtExpand: 'withBody',
    }
    const patch = validateSettingsPatch({ thread })
    expect(patch).toEqual({ thread })
    const next = mergeSettings(DEFAULT_SETTINGS, patch)
    expect(next.thread).toMatchObject(thread)
    expect(splitSettingsPatch(patch)).toEqual({ host: null, client: patch })
    expect(withHostSettings(next, hostSettingsPart(DEFAULT_SETTINGS)).thread).toMatchObject(thread)

    const store = await SettingsStore.load(dir)
    store.update(patch)
    await store.flush()
    expect((await SettingsStore.load(dir)).get().thread).toMatchObject(thread)

    expect(() => validateSettingsPatch({ thread: { autoExpandSteps: 1 } })).toThrow()
    expect(() => validateSettingsPatch({ thread: { autoExpandTools: 'some' } })).toThrow()
    expect(() => validateSettingsPatch({ thread: { autoExpandDepth: 'all' } })).toThrow()
    expect(() => validateSettingsPatch({ thread: { thoughtExpand: true } })).toThrow()
  })
})

describe('plan placement setting', () => {
  it('defaults to board, loads stored modes, and falls back to board on invalid values', async () => {
    expect((await SettingsStore.load(dir)).get().thread.planPlacement).toBe('board')
    for (const mode of ['board', 'header', 'both'] as const) {
      await save({ version: 1, thread: { planPlacement: mode } })
      expect((await SettingsStore.load(dir)).get().thread.planPlacement).toBe(mode)
    }
    for (const bad of ['top', 1, null, {}]) {
      await save({ version: 1, thread: { planPlacement: bad } })
      expect((await SettingsStore.load(dir)).get().thread.planPlacement).toBe('board')
    }
  })

  it('validates, merges, persists, stays client-side, and exposes its settings catalog entry', async () => {
    const patch = validateSettingsPatch({ thread: { planPlacement: 'both' } })
    expect(patch).toEqual({ thread: { planPlacement: 'both' } })
    const next = mergeSettings(DEFAULT_SETTINGS, patch)
    expect(next.thread.planPlacement).toBe('both')
    expect(splitSettingsPatch(patch)).toEqual({ host: null, client: patch })
    expect(withHostSettings(next, hostSettingsPart(DEFAULT_SETTINGS)).thread.planPlacement).toBe(
      'both',
    )

    const entry = CATALOG['conversation.plan-placement']
    expect(entry.section).toBe('conversation')
    expect(entry.part).toBe('desktop')
    expect(entry.kind).toBe('choice')
    expect(entry.get?.(DEFAULT_SETTINGS, null)).toBe('board')
    expect(entry.patch?.('header', DEFAULT_SETTINGS, null)).toEqual({
      thread: { planPlacement: 'header' },
    })

    const store = await SettingsStore.load(dir)
    store.update(patch)
    await store.flush()
    expect((await SettingsStore.load(dir)).get().thread.planPlacement).toBe('both')

    for (const bad of ['top', 0, null, []]) {
      expect(() => validateSettingsPatch({ thread: { planPlacement: bad } })).toThrow()
    }
  })
})

describe('Kettu 内置 MCP 能力组与单工具裁剪配置校验与合并', () => {
  it('validates, persists and forwards the built-in skill prompt mode', async () => {
    const patch = (skillPrompt: unknown) =>
      validateSettingsPatch({ mcp: { kettu: { skillPrompt } } })
    await save({ version: 1, mcp: { kettu: { skillPrompt: 'unknown' } } })
    const store = await SettingsStore.load(dir)
    expect(store.get().mcp.kettu.skillPrompt).toBe('auto')
    for (const invalid of ['unknown', null, false, ['auto']]) expect(() => patch(invalid)).toThrow()
    for (const mode of ['proactive', 'auto', 'manual']) {
      store.update(patch(mode))
      store.update({ mcp: { kettu: { off: ['codex'] } } })
      await store.flush()
      const saved = (await SettingsStore.load(dir)).get()
      expect(hostSettings(saved, 'en').mcp.kettu.skillPrompt).toBe(mode)
      expect(saved.mcp.kettu.disabledTools).toEqual(DEFAULT_SETTINGS.mcp.kettu.disabledTools)
    }
  })

  it('按字段增量合并 mcp.kettu，改 disabledGroups/disabledTools 不覆盖 off，反之亦然', () => {
    const base = mergeSettings(
      DEFAULT_SETTINGS,
      validateSettingsPatch({ mcp: { kettu: { off: ['codex'] } } }),
    )
    const withFilters = mergeSettings(
      base,
      validateSettingsPatch({
        mcp: {
          kettu: {
            disabledGroups: ['devices', 'devices', 'bots'],
            disabledTools: ['browser_evaluate', 'browser_evaluate'],
          },
        },
      }),
    )
    expect(withFilters.mcp.kettu).toMatchObject({
      off: ['codex'],
      disabledGroups: ['devices', 'bots'],
      disabledTools: ['browser_evaluate'],
    })

    // 仅更新 off 时保留 disabledGroups 与 disabledTools
    const afterOff = mergeSettings(
      withFilters,
      validateSettingsPatch({ mcp: { kettu: { off: [] } } }),
    )
    expect(afterOff.mcp.kettu).toMatchObject({
      off: [],
      disabledGroups: ['devices', 'bots'],
      disabledTools: ['browser_evaluate'],
    })

    // An explicit opt-in to every available tool must survive a restart.
    const cleared = mergeSettings(
      afterOff,
      validateSettingsPatch({ mcp: { kettu: { disabledGroups: [], disabledTools: [] } } }),
    )
    expect(cleared.mcp.kettu.off).toEqual([])
    expect(cleared.mcp.kettu.disabledGroups).toEqual([])
    expect(cleared.mcp.kettu.disabledTools).toEqual([])
    expect(cleared.mcp.kettu.external).toBeDefined()
  })

  it('keeps old session opt-outs without coupling the new switches after migration', async () => {
    const kettu = { disabledGroups: ['sessions'] }
    const marketplace = { disabledBuiltinSkills: ['kettu-sessions'] }
    await save({ version: 1, mcp: { kettu }, marketplace })
    const legacy = (await SettingsStore.load(dir)).get()
    expect(legacy.mcp.kettu.disabledGroups).toEqual([
      'sessions',
      'delegation',
      'sessionManagement',
      'decision',
      'inbox',
    ])
    expect(legacy.marketplace.disabledBuiltinSkills).toEqual([
      'kettu-sessions',
      'kettu-delegation',
      'kettu-session-management',
      'kettu-decision',
      'kettu-inbox',
    ])
    await save({ version: 1, mcp: { kettu: { ...kettu, splitSessions: true } }, marketplace })
    const split = (await SettingsStore.load(dir)).get()
    expect(split.mcp.kettu.disabledGroups).toEqual(['sessions'])
    expect(split.marketplace.disabledBuiltinSkills).toEqual(['kettu-sessions'])
  })

  it('starts quiet and distinguishes an explicit empty filter from a missing filter', async () => {
    expect(DEFAULT_SETTINGS.mcp.kettu.disabledGroups).not.toContain('genui')
    expect(DEFAULT_SETTINGS.mcp.kettu.disabledGroups).not.toContain('sessions')
    expect(DEFAULT_SETTINGS.mcp.kettu.disabledTools).toContain('post_inbox')
    expect(DEFAULT_SETTINGS.general.promptSuggestions).toBe(false)
    expect(DEFAULT_SETTINGS.general.replyCards).toBe('ask')
    await save({ version: 1, mcp: { kettu: { off: [] } } })
    expect((await SettingsStore.load(dir)).get().mcp.kettu).toEqual(DEFAULT_SETTINGS.mcp.kettu)
    await save({ version: 1, mcp: { kettu: { disabledGroups: [], disabledTools: [] } } })
    expect((await SettingsStore.load(dir)).get().mcp.kettu).toMatchObject({
      disabledGroups: [],
      disabledTools: [],
    })
  })
})

describe('Remote Desktop in Lite', () => {
  it('keeps the old switch unavailable on every platform', () => {
    const entry = CATALOG['remote.remote-desktop']
    expect(entry.section).toBe('remote')
    expect(entry.row).toBe('remote-desktop')
    expect(entry.part).toBe('desktop')
    expect(entry.kind).toBe('info')
    expect(entry.access).toBeUndefined()
    expect(entry.patch).toBeUndefined()

    const baseCtx = {
      cloud: true,
      agents: [],
      harnesses: [],
      modes: {},
      plugins: [],
    }
    expect(present(entry, { ...baseCtx, desktop: true, platform: 'darwin' }, null)).toBe(false)
    expect(present(entry, { ...baseCtx, desktop: true, platform: 'win32' }, null)).toBe(false)
    expect(present(entry, { ...baseCtx, desktop: true, platform: 'linux' }, null)).toBe(false)
    expect(present(entry, { ...baseCtx, desktop: false, platform: 'darwin' }, null)).toBe(false)
  })
})
