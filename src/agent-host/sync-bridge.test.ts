import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus, HostEvent, Project, SessionSummary } from '@shared/agent-host'
import { DEFAULT_BOT_LIMITS, type BotRemoteAnswer } from '@shared/bots'
import type { HostSyncMemoryEntry } from '@shared/config-sync-bridge'
import type { CommunityListing } from '@shared/market-community'
import type { MarketListing } from '@shared/market-publish'
import type { MarketServer, MarketSkill } from '@shared/marketplace'
import { MEMORY_ENTRIES_PER_LAYER } from '@shared/memory'
import { applyListEdit, DEFAULT_SETTINGS, type HostSettings } from '@shared/settings'
import { BotManager } from './bots/manager'
import type { BotSessionBridge } from './bots/manager-deps'
import { MarketSkillsService, skillsCatalogFile } from './marketplace/skills'
import { MemoryService } from './memory/service'
import { PluginsService } from './plugins/service'
import { emptyPluginsFile, type PluginsFile } from './plugins/store'
import { ProviderLibrary } from './providers/library'
import { RoutinesManager } from './routines/manager'
import { routinesFile } from './storage'
import { AgentHostSyncBridge } from './sync-bridge'
import { emptyWorkflowsFile, WorkflowLibrary } from './workflow/library'

const log = () => {}

let root: string

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'kettu-sync-bridge-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function makeHostSettings(): HostSettings {
  return {
    locale: 'zh-CN',
    initialSetupDone: true,
    agents: {},
    addedAgents: [],
    disabledAgents: [],
    proxy: { mode: 'environment' },
    git: { ...DEFAULT_SETTINGS.git },
    mcp: { kettu: { off: [] } },
    marketplace: { mcp: [], skills: [] },
    startModes: {},
    idleSessions: DEFAULT_SETTINGS.idleSessions,
    workflow: DEFAULT_SETTINGS.workflow,
    startedSessions: DEFAULT_SETTINGS.startedSessions,
    bots: { maxConcurrent: 6, allowAgentHandoff: true },
    usage: { fromComputer: false },
    sessionTitles: true,
    promptSuggestions: true,
    continueAfterLimit: true,
    agentPasswords: false,
    lightModel: { mode: 'small' },
    defaultAgent: 'claude-code',
    computerUse: DEFAULT_SETTINGS.computerUse,
    downloadService: false,
  }
}

function fakeAgent(id: AgentStatus['id'], name: string): AgentStatus {
  return {
    id,
    name,
    harnessId: id as AgentStatus['harnessId'],
    harnessName: name,
    isDefault: true,
    hidden: false,
    disabled: false,
    apiKey: null,
    state: 'ready',
    version: '1.0.0',
    package: null,
    signIn: 'signed-in',
    authMethods: [],
    canLogout: false,
    account: null,
    limits: [],
    detail: null,
    installUrl: null,
    progress: [],
    launchCommand: id,
    binaryOverride: null,
    binaryCommand: null,
    update: null,
    updateCheckedAt: null,
    updateSkipped: false,
    task: null,
    installMethods: [],
    cli: null,
    configDir: null,
    kettuServer: { runs: true, active: true },
    capabilities: {
      loadSession: true,
      listSessions: true,
      resumeSession: true,
      closeSession: true,
      deleteSession: true,
      forkSession: false,
      forkAtMessage: false,
      steering: true,
      reports: false,
      context: false,
      liveContext: false,
      account: false,
      mcpHttp: true,
      prompt: null,
    },
  }
}

function makeFakeBotSessionBridge(): BotSessionBridge {
  let seq = 1
  return {
    deliverReport: vi.fn(async () => {}),
    showReport: vi.fn(async () => {}),
    stopSession: vi.fn(async () => {}),
    createMainSession: vi.fn(async () => ({ sessionId: `main-${seq++}` })),
    createWorkSession: vi.fn(async () => ({ sessionId: `work-${seq++}`, branch: 'main' })),
    sendMessage: vi.fn(async () => {}),
    archiveSession: vi.fn(async () => {}),
    deleteSession: vi.fn(async () => {}),
    refreshRelease: vi.fn(async () => {}),
    releaseBotSessions: vi.fn(async () => []),
    deleteBotSessions: vi.fn(async () => []),
    detachSession: vi.fn(async () => true),
    addBotWorkRequestEntry: vi.fn(),
    settleBotWorkRequestEntry: vi.fn(),
    pendingWorkPermissions: vi.fn(() => []),
    hasActiveMainSession: vi.fn(() => false),
    isSessionWaiting: vi.fn(() => false),
    workState: vi.fn(() => null),
    readLatestReply: vi.fn(async () => null),
    syncBotIdentity: vi.fn(),
    rebindBotSessionsHome: vi.fn(async () => []),
    countBotWorkSessions: () => 0,
    countBotMainSessions: () => 0,
    isBotMainNonEmpty: () => false,
    isSessionRunning: () => false,
    isSessionInFront: () => false,
    markRead: vi.fn(),
    upsertReceiptJob: vi.fn(),
    upsertRequestCard: vi.fn(),
    addHandoffEntry: vi.fn(() => `handoff-${seq++}`),
    updateHandoffEntry: vi.fn(),
  }
}

async function getBotOrNull(bots: BotManager, botId: string) {
  return bots.get(botId).catch(() => null)
}

interface PluginPackageSpec {
  id: string
  name: string
  version: string
  files: Record<string, string | Buffer>
}

async function createTestHarness(options?: {
  projects?: Project[]
  marketPackages?: Record<string, PluginPackageSpec>
  pluginSecrets?: Record<string, Record<string, string>>
  providerSecretKeys?: Record<string, string>
}) {
  const userDataPath = path.join(root, `host-${Math.random().toString(36).slice(2, 8)}`)
  await mkdir(userDataPath, { recursive: true })

  const settings = { skills: [] as MarketSkill[], servers: [] as MarketServer[] }
  const hostSettings = makeHostSettings()
  const events: HostEvent[] = []
  const providerChangedCalls: number[] = []
  const customSkillsChangedCalls: number[] = []
  const pluginsChangedCalls: number[] = []
  const pluginSecrets: Record<string, Record<string, string>> = structuredClone(
    options?.pluginSecrets ?? {},
  )
  const providerKeys: Record<string, string> = { ...(options?.providerSecretKeys ?? {}) }
  const marketPackages = options?.marketPackages ?? {}
  const projects = options?.projects ?? []

  const marketSkills = new MarketSkillsService({
    userDataPath,
    file: skillsCatalogFile(userDataPath, log),
    log,
    platform: process.platform === 'win32' ? 'win32' : 'darwin',
    home: userDataPath,
    settings: () => settings.skills,
    agents: () => [],
    configFolder: () => null,
    codexSkills: async () => null,
    kettu: async () => {
      throw new Error('not used')
    },
  })

  let workflowsSaved = emptyWorkflowsFile()
  const workflows: WorkflowLibrary = new WorkflowLibrary({
    dir: path.join(userDataPath, 'workflows'),
    file: {
      load: async () => structuredClone(workflowsSaved),
      save: (value) => {
        workflowsSaved = structuredClone(value)
      },
      flush: async () => {},
    },
    knownTools: () => ({ mcp: new Set(), skills: new Set() }),
    log,
    pluginOn: (id) => plugins.on(id),
  })
  await workflows.load()

  let pluginsSaved: PluginsFile = emptyPluginsFile()
  const listingFor = (spec: PluginPackageSpec): MarketListing => ({
    id: spec.id,
    handle: 'kettu',
    slug: spec.name,
    name: spec.name,
    kind: 'agent-plugin',
    description: `${spec.name} plugin`,
    visibility: 'public',
    official: false,
    version: spec.version,
    versions: [spec.version],
    installs: 0,
    updatedAt: '2026-12-08T00:00:00Z',
    mine: false,
  })

  const plugins: PluginsService = new PluginsService({
    userDataPath,
    file: {
      load: async () => structuredClone(pluginsSaved),
      save: (value) => {
        pluginsSaved = structuredClone(value)
      },
      flush: async () => {},
    },
    log,
    appVersion: '0.3.0',
    settings: async () => ({ skills: [...settings.skills], servers: [...settings.servers] }),
    editSettings: async (edit) => {
      if (edit.skills) settings.skills = applyListEdit(settings.skills, edit.skills)
      if (edit.servers) settings.servers = applyListEdit(settings.servers, edit.servers)
    },
    keepSkill: (id, name, files) => marketSkills.keepFiles(id, name, files),
    workflows: {
      install: (text, origin) => workflows.installPlugin(text, origin),
      remove: (id, keep) => workflows.removePlugin(id, keep),
      changed: () => workflows.pluginChanged(),
    },
    kettu: async (listingId) => {
      const spec = marketPackages[listingId]
      if (!spec) throw new Error(`Listing ${listingId} not found`)
      return {
        listing: listingFor(spec),
        files: Object.entries(spec.files).map(([filePath, data]) => ({
          path: filePath,
          data: typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data),
        })),
      }
    },
    listing: async (listingId): Promise<CommunityListing> => {
      const spec = marketPackages[listingId]
      if (!spec) return { state: 'gone' }
      return { state: 'listed', listing: listingFor(spec), server: null, bundle: null }
    },
    secretsSet: (pluginId) => Object.keys(pluginSecrets[pluginId] ?? {}),
    changed: () => {
      pluginsChangedCalls.push(Date.now())
    },
  })
  await plugins.load()

  const bots = new BotManager({
    userDataPath,
    platform: 'darwin',
    hostName: () => 'Test Mac',
    settings: () => hostSettings,
    projects: () => projects,
    agents: () => [fakeAgent('claude-code', 'Claude Code'), fakeAgent('codex', 'Codex')],
    sessions: makeFakeBotSessionBridge(),
    remote: async (): Promise<BotRemoteAnswer> => ({ ok: true, data: [] }),
    emit: (event) => events.push(event),
    log,
  })
  await bots.load()

  const routines = new RoutinesManager({
    userDataPath,
    file: routinesFile(userDataPath, log),
    threads: null,
    sessions: {
      createRun: async () => ({ id: 'run-1' }) as SessionSummary,
      cancel: async () => {},
      delete: async () => {},
      has: () => false,
      runHold: () => null,
      settledRunHold: async () => null,
      summary: () => null,
    },
    agents: {
      limits: () => [],
      modelOption: () => undefined,
      readLimits: async () => {},
      name: (id) => id,
      added: () => hostSettings.addedAgents,
    },
    log,
    resolveProject: async (p) => p,
    events: {
      changed: (routine) => events.push({ type: 'routine.changed', routine }),
      removed: (routineId) => events.push({ type: 'routine.removed', routineId }),
      run: () => {},
      attention: () => {},
      working: () => {},
      paused: () => {},
    },
  })
  await routines.load()

  const providers = new ProviderLibrary({
    userDataPath,
    saveSecretKey: async (providerId, apiKey) => {
      if (apiKey === null) delete providerKeys[providerId]
      else providerKeys[providerId] = apiKey
    },
    log,
  })
  await providers.load()
  providers.trustList()
  providers.setSecretKeys(providerKeys)
  providers.onChange(() => {
    providerChangedCalls.push(Date.now())
  })

  const memory = new MemoryService({
    root: path.join(userDataPath, 'memory'),
    log,
    projects: () => projects.map((project) => ({ path: project.path, name: project.name })),
    claudeAgents: () => [],
  })
  await memory.load()

  const appliedProjectMetas: Array<{
    projectPath: string
    patch: {
      name?: string | null
      icon?: Project['icon'] | null
      scripts?: Project['scripts']
      pinnedAt?: number | null
      groupName?: string | null
    }
  }> = []
  const projectGroups: Array<{ id: string; name: string; order: number }> = []

  const bridge = new AgentHostSyncBridge({
    plugins,
    marketSkills,
    bots,
    routines,
    providers,
    memory,
    listProjects: () => projects,
    listProjectGroups: () => projectGroups,
    applyProjectMeta: (projectPath, patch) => {
      appliedProjectMetas.push({ projectPath, patch: structuredClone(patch) })
      const target = projects.find((project) => project.path === projectPath)
      if (!target) return
      if (typeof patch.name === 'string') target.name = patch.name
      if (patch.icon !== undefined) target.icon = patch.icon ?? undefined
      if (patch.scripts !== undefined) target.scripts = structuredClone(patch.scripts)
      if (patch.pinnedAt !== undefined) {
        target.pinnedAt = patch.pinnedAt ?? undefined
      }
      if (patch.groupName !== undefined) {
        if (patch.groupName === null || patch.groupName.trim() === '') {
          delete target.groupId
        } else {
          let existing = projectGroups.find(
            (g) => g.name.toLowerCase() === patch.groupName!.trim().toLowerCase(),
          )
          if (!existing) {
            existing = {
              id: `grp-${projectGroups.length + 1}`,
              name: patch.groupName.trim(),
              order: projectGroups.length,
            }
            projectGroups.push(existing)
          }
          target.groupId = existing.id
        }
      }
    },
    onCustomSkillsChanged: () => {
      customSkillsChangedCalls.push(Date.now())
    },
    onPluginsChanged: () => {
      pluginsChangedCalls.push(Date.now())
    },
    log,
  })

  return {
    userDataPath,
    settings,
    hostSettings,
    marketSkills,
    plugins,
    bots,
    routines,
    providers,
    memory,
    projects,
    projectGroups,
    appliedProjectMetas,
    bridge,
    events,
    pluginSecrets,
    providerKeys,
    providerChangedCalls,
    customSkillsChangedCalls,
    pluginsChangedCalls,
    dispose: async () => {
      await bots.dispose()
      await routines.shutdown()
    },
  }
}

describe('AgentHostSyncBridge', () => {
  it('reports rejected memory upserts and still updates existing entries at capacity', async () => {
    const h = await createTestHarness()
    try {
      const { bridge, memory, userDataPath } = h
      const dir = path.join(userDataPath, 'memory', 'global')
      await mkdir(dir, { recursive: true })
      await Promise.all(
        Array.from({ length: MEMORY_ENTRIES_PER_LAYER }, (_, i) =>
          writeFile(path.join(dir, `note-${i}.md`), `---\ntitle: Note ${i}\n---\nOld\n`),
        ),
      )
      const entry: HostSyncMemoryEntry = {
        kind: 'memory',
        layer: 'global',
        id: 'note-0',
        title: 'Updated',
        description: 'Synced note',
        body: 'New body',
        source: { agentId: null, sessionId: null },
        updatedAt: 1_700_000_000_000,
      }
      const result = await bridge.applyChanges({
        memoryUpserts: [{ ...entry, id: 'memory' }, { ...entry, id: 'extra' }, entry],
      })
      expect(result.outcomes?.memoryUpserts).toMatchObject([
        { status: 'failed', reason: expect.stringMatching(/invalid/i) },
        { status: 'failed', reason: expect.stringMatching(/limit/i) },
        { status: 'applied' },
      ])
      expect(result.warnings).toHaveLength(2)
      expect(await memory.get({ layer: 'global' }, 'extra')).toBeNull()
      expect((await memory.get({ layer: 'global' }, 'note-0'))?.body).toBe(entry.body)
    } finally {
      await h.dispose()
    }
  })

  it('marks memory and failed plugins unavailable while syncing bots', async () => {
    const h = await createTestHarness()
    try {
      const brokenBridge = new AgentHostSyncBridge({
        plugins: {
          listForSync: async () => {
            throw new Error('plugins store crashed')
          },
          syncUpsert: async () => {
            throw new Error('plugins write crashed')
          },
          syncRemove: async () => ({ removed: false }),
        },
        marketSkills: h.marketSkills,
        bots: h.bots,
        routines: h.routines,
        providers: h.providers,
        listProjects: () => [],
      })

      const snap = await brokenBridge.readSnapshot()
      expect(new Set(snap.unavailableScopes)).toEqual(
        new Set(['memory.global', 'memory.project', 'memory.bot', 'plugins']),
      )
      expect(snap.warnings.some((w) => w.includes('plugins store crashed'))).toBe(true)

      const applyRes = await brokenBridge.applyChanges({
        pluginUpserts: [
          {
            id: 'kettu:broken',
            source: { kind: 'kettu', id: 'broken' },
            name: 'broken',
            title: 'broken',
            version: '1.0.0',
            revision: '1.0.0',
            origin: null,
            enabled: true,
            values: {},
            hasScript: false,
            permissions: [],
            needsCredentials: false,
          },
        ],
        botUpserts: [
          {
            kind: 'bot_persona',
            id: 'bot-isolated1',
            name: '隔离验证 Bot',
            handle: 'isolated-bot',
            description: '即便插件失败也应落盘',
            avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
            agentId: 'claude-code',
            model: null,
            effort: null,
            roleMarkdown: '# OK',
            limits: { ...DEFAULT_BOT_LIMITS },
          },
        ],
      })
      expect(applyRes.warnings.some((w) => w.includes('plugins write crashed'))).toBe(true)
      expect((await getBotOrNull(h.bots, 'bot-isolated1'))?.name).toBe('隔离验证 Bot')
    } finally {
      await h.dispose()
    }
  })
})
