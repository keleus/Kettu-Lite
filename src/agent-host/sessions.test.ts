import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { harnessOf, type AgentId, type ConfigOption, type StopReason } from '@shared/thread'
import type { AgentManager } from './agents'
import { buildCatalog, modelCatalogScopeOf } from './catalog'
import { AgentRequestError, type SessionOptions } from './connection'
import { Diagnostics } from './diagnostics'
import type { Projects } from './projects'
import type { ScratchFolders } from './scratch'
import { SessionManager } from './sessions'
import type { SessionEvents, SessionManagerDeps } from './sessions/deps'
import { returnedFile, sessionsFile, type SessionRecord } from './storage'
import { EMPTY_SESSION } from './threads/model'
import type { ThreadStore } from './threads/store'

const RM_TEMP_OPTIONS = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 } as const

let dir: string
const managers: SessionManager[] = []

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'kettu-sessions-'))
})

afterEach(async () => {
  const created = managers.splice(0)
  for (const sessions of created) sessions.shutdown()
  await Promise.all(created.map((sessions) => sessions.flush()))
  await rm(dir, RM_TEMP_OPTIONS)
})

const log = () => {}

const BUILTIN_CATALOG_BY_ID = new Map(buildCatalog(null).map((def) => [def.id, def]))

function manager(extra: {
  agents: Record<string, unknown>
  mcp: SessionManagerDeps['mcp']
  settings: Record<string, unknown>
  diagnostics: Diagnostics
  threads?: Partial<ThreadStore>
}) {
  const file = sessionsFile(dir, log)
  const sessions = new SessionManager({
    platform: 'darwin',
    agents: {
      modelCatalogScope: (agentId: AgentId) =>
        modelCatalogScopeOf(BUILTIN_CATALOG_BY_ID.get(harnessOf(agentId))),
      ...extra.agents,
    } as unknown as AgentManager,
    projects: {
      list: () => [],
      resolveDirectory: async (folder: string) => folder,
      add: async () => {},
    } as unknown as Projects,
    scratch: { contains: () => false } as unknown as ScratchFolders,
    file,
    returned: returnedFile(dir, log),
    portOpen: () => false,
    threads: (extra.threads ?? null) as ThreadStore | null,
    reportsDir: path.join(dir, 'reports'),
    diagnostics: extra.diagnostics,
    git: () => null,
    events: new Proxy({}, { get: () => () => {} }) as SessionEvents,
    settings: () => ({ startModes: {}, ...extra.settings }) as never,
    mcp: extra.mcp,
  })
  managers.push(sessions)
  return { sessions, file }
}

describe('Codex suggestions after resuming a session', () => {
  const savedCodexEnv = process.env.KETTU_CODEX_SUGGEST

  afterEach(() => {
    if (savedCodexEnv === undefined) delete process.env.KETTU_CODEX_SUGGEST
    else process.env.KETTU_CODEX_SUGGEST = savedCodexEnv
  })

  it('defaults Codex to zero-extra-request marker suggestions, pins route across resumes, honors KETTU_CODEX_SUGGEST=fork|off, suppresses collaboration plan mode, and sanitizes persisted threads (#7560)', async () => {
    delete process.env.KETTU_CODEX_SUGGEST
    const repo = path.join(dir, 'repo-codex-marker')
    await mkdir(repo, { recursive: true })

    function codexHarness(
      options: {
        kettuMcp?: boolean
        collaborationMode?: 'default' | 'plan'
        promptSuggestions?: boolean
        failResume?: () => boolean
        promptResults?: Array<{
          stopReason?: StopReason
          markerSuggestion?: { text: string | null; status: 'hit' | 'miss' | 'malformed' }
          turnId?: string
        }>
        threads?: NonNullable<Parameters<typeof manager>[0]>['threads']
        preSeed?: SessionRecord[]
      } = {},
    ) {
      const mcpCalls: Array<{ kind: 'servers' | 'guide'; suggests: unknown; plan: unknown }> = []
      const newSessionOptions: SessionOptions[] = []
      const resumeSessionOptions: SessionOptions[] = []
      const sampleCalls: Array<{ sessionId: string; expectedTurnId: string | null | undefined }> =
        []
      const diagLogs: string[] = []
      let nextThread = 0
      let promptIndex = 0

      const buildConfig = (): ConfigOption[] => [
        {
          id: 'mode',
          name: 'Mode',
          category: 'mode',
          type: 'select',
          value: 'agent-full-access',
          choices: [{ value: 'agent-full-access', name: 'Full access' }],
        },
        {
          id: 'collaboration_mode',
          name: 'Collaboration',
          category: 'other',
          type: 'select',
          value: options.collaborationMode ?? 'default',
          choices: [
            { value: 'default', name: 'Default' },
            { value: 'plan', name: 'Plan' },
          ],
        },
      ]

      const connection = {
        isClosed: false,
        closed: new Promise<void>(() => {}),
        ownInstructions: true,
        register: () => {},
        unregister: () => {},
        reopen: () => {},
        newSession: async (_cwd: string, opts: SessionOptions = {}) => {
          newSessionOptions.push(opts)
          return { sessionId: `codex-thr-${++nextThread}`, config: buildConfig() }
        },
        resumeSession: async (id: string, _cwd: string, opts: SessionOptions = {}) => {
          resumeSessionOptions.push(opts)
          if (options.failResume?.()) {
            throw new AgentRequestError('agent_error', 'thread not found', -32002)
          }
          return { sessionId: id, config: buildConfig() }
        },
        loadSession: async (_id: string, _cwd: string, opts: SessionOptions = {}) => {
          resumeSessionOptions.push(opts)
          return { config: buildConfig() }
        },
        closeSession: async () => {},
        sampleNextMessage: vi.fn(
          async (
            sessionId: string,
            _prompt: string,
            _signal: AbortSignal,
            expectedTurnId?: string | null,
          ) => {
            sampleCalls.push({ sessionId, expectedTurnId })
            return { text: 'Sample fallback suggestion', sourceTurnId: expectedTurnId ?? 't-1' }
          },
        ),
        prompt: async () => {
          const current = promptIndex++
          const next = options.promptResults?.[current] ?? {}
          return {
            stopReason: next.stopReason ?? ('end_turn' as StopReason),
            tokens: null,
            models: [],
            turnId: next.turnId ?? `turn-${current + 1}`,
            ...(next.markerSuggestion ? { markerSuggestion: next.markerSuggestion } : {}),
          }
        },
        cancel: async () => {},
        setConfigOption: async () => buildConfig(),
      }
      const runtime = {
        agentId: 'codex' as const,
        kettu: options.kettuMcp !== false,
        init: {
          version: '0.175.0',
          capabilities: {
            mcpHttp: true,
            resumeSession: true,
            loadSession: true,
            forkSession: true,
            closeSession: true,
            prompt: { image: false, audio: false, embeddedContext: false },
          },
        },
        connection,
      }
      const agents = {
        has: () => true,
        isDisabled: () => false,
        assertEnabled: () => {},
        name: () => 'Codex',
        runningConfig: () => null,
        environmentConfig: () => null,
        sessionsChanged: () => {},
        restoreConfig: (_id: string, config: unknown[]) => config,
        status: () => ({ capabilities: runtime.init.capabilities, limits: [] }),
        whileOpening: (_id: string, p: Promise<unknown>) => p,
        signedIn: () => {},
        authRequired: () => {},
        offersFullAccess: () => true,
        hasContext: () => false,
        refreshLimits: async () => {},
        runtime: () => runtime,
        ensureReady: async () => runtime,
      }
      const mcp = {
        servers: (
          _sid: string,
          _rec: SessionRecord,
          _conn: unknown,
          suggests: unknown,
          plan?: boolean,
        ) => {
          mcpCalls.push({ kind: 'servers', suggests, plan })
          return [
            {
              type: 'http' as const,
              name: 'kettu',
              url: 'http://127.0.0.1:9999/mcp',
              headers: [],
              prompt: `prompt:${String(suggests)}:${String(plan)}`,
            },
          ]
        },
        library: async () => [],
        detached: () => {},
        turnEnded: () => {},
        guide: (_id: string, suggests: unknown, plan?: boolean) => {
          mcpCalls.push({ kind: 'guide', suggests, plan })
          return `guide:${String(suggests)}:${String(plan)}`
        },
      }
      const diag = new Diagnostics()
      const origLog = diag.log.bind(diag)
      diag.log = (level, message) => {
        diagLogs.push(message)
        origLog(level, message)
      }
      const hostSettings = { promptSuggestions: options.promptSuggestions ?? true }
      const { sessions, file } = manager({
        agents,
        mcp,
        settings: hostSettings,
        diagnostics: diag,
        ...(options.threads ? { threads: options.threads } : {}),
      })
      return {
        sessions,
        file,
        mcpCalls,
        newSessionOptions,
        resumeSessionOptions,
        sampleCalls,
        diagLogs,
        hostSettings,
        promptCount: () => promptIndex,
        preSeed: async () => {
          if (!options.preSeed) return
          file.save({ version: 1, sessions: options.preSeed })
          await file.flush()
        },
      }
    }

    // 1. Default route uses marker with zero sampleNextMessage calls, pins 'marker', and logs content-free metrics.
    const secretSuggestion = 'Deploy codex-secret-pipeline now'
    const markerRun = codexHarness({
      promptResults: [
        { markerSuggestion: { text: secretSuggestion, status: 'hit' } },
        { markerSuggestion: { text: null, status: 'miss' } },
        { markerSuggestion: { text: null, status: 'malformed' } },
      ],
    })
    await markerRun.sessions.load()
    const created = await markerRun.sessions.create({
      agentId: 'codex',
      projectPath: repo,
      prompt: [{ type: 'text', text: 'Implement feature' }],
    })
    await vi.waitFor(async () =>
      expect((await markerRun.sessions.snapshot(created.id)).session.suggestion).toBe(
        secretSuggestion,
      ),
    )
    expect(markerRun.mcpCalls).toContainEqual({ kind: 'servers', suggests: 'marker', plan: true })
    expect(markerRun.newSessionOptions[0]?.codexSuggestRoute).toBe('marker')
    expect(markerRun.newSessionOptions[0]?.suggestMarkerPrompt).toBeUndefined()
    expect(markerRun.sampleCalls).toHaveLength(0)
    expect(markerRun.sessions.markerSuggestionCounts).toEqual({ hit: 1, miss: 0, malformed: 0 })

    // Missing marker silently leaves suggestion empty without falling back to sampleNextMessage.
    await markerRun.sessions.queue(created.id, [{ type: 'text', text: 'Second turn' }])
    await vi.waitFor(() => expect(markerRun.sessions.markerSuggestionCounts.miss).toBe(1))
    expect((await markerRun.sessions.snapshot(created.id)).session.suggestion).toBeNull()
    expect(markerRun.sampleCalls).toHaveLength(0)

    // Malformed marker silently leaves suggestion empty.
    await markerRun.sessions.queue(created.id, [{ type: 'text', text: 'Third turn' }])
    await vi.waitFor(() => expect(markerRun.sessions.markerSuggestionCounts.malformed).toBe(1))
    expect((await markerRun.sessions.snapshot(created.id)).session.suggestion).toBeNull()
    expect(markerRun.diagLogs.join('\n')).not.toContain(secretSuggestion)

    await markerRun.file.flush()
    const savedMarker = (await markerRun.file.load()).sessions.find((s) => s.id === created.id)
    expect(savedMarker?.suggestRoute).toBe('marker')

    // Turning suggestions off also removes the marker prompt on resume.
    process.env.KETTU_CODEX_SUGGEST = 'fork'
    markerRun.hostSettings.promptSuggestions = false
    await (
      markerRun.sessions as unknown as {
        closeAll(records: SessionRecord[], keep: boolean): Promise<void>
      }
    ).closeAll([savedMarker!], true)
    markerRun.mcpCalls.length = 0
    await markerRun.sessions.queue(created.id, [{ type: 'text', text: 'Resume turn' }])
    await vi.waitFor(() => expect(markerRun.mcpCalls.length).toBeGreaterThanOrEqual(1))
    expect(markerRun.mcpCalls).toContainEqual({ kind: 'servers', suggests: 'none', plan: true })
    expect(markerRun.sampleCalls).toHaveLength(0)

    // 2. When Kettu MCP is off for Codex, standalone suggestMarkerPrompt is passed directly.
    delete process.env.KETTU_CODEX_SUGGEST
    const noMcpRun = codexHarness({
      kettuMcp: false,
      promptResults: [{ markerSuggestion: { text: 'Run tests', status: 'hit' } }],
    })
    await noMcpRun.sessions.load()
    const noMcpSession = await noMcpRun.sessions.create({
      agentId: 'codex',
      projectPath: repo,
      prompt: [{ type: 'text', text: 'No MCP turn' }],
    })
    await vi.waitFor(async () =>
      expect((await noMcpRun.sessions.snapshot(noMcpSession.id)).session.suggestion).toBe(
        'Run tests',
      ),
    )
    expect(noMcpRun.newSessionOptions[0]?.suggestMarkerPrompt).toContain(
      '<!--kettu-next: MESSAGE-->',
    )

    // 3. KETTU_CODEX_SUGGEST=fork pins 'fork', omits marker prompt, and falls back to sampleNextMessage.
    process.env.KETTU_CODEX_SUGGEST = 'fork'
    const forkRun = codexHarness()
    await forkRun.sessions.load()
    const forkSession = await forkRun.sessions.create({
      agentId: 'codex',
      projectPath: repo,
      prompt: [{ type: 'text', text: 'Use fork fallback' }],
    })
    await vi.waitFor(async () =>
      expect((await forkRun.sessions.snapshot(forkSession.id)).session.suggestion).toBe(
        'Sample fallback suggestion',
      ),
    )
    expect(forkRun.mcpCalls).toContainEqual({ kind: 'servers', suggests: 'none', plan: true })
    expect(forkRun.sampleCalls).toEqual([{ sessionId: 'codex-thr-1', expectedTurnId: 'turn-1' }])
    await forkRun.file.flush()
    expect(
      (await forkRun.file.load()).sessions.find((s) => s.id === forkSession.id)?.suggestRoute,
    ).toBe('fork')

    // 4. KETTU_CODEX_SUGGEST=off pins 'off' and disables suggestions completely.
    process.env.KETTU_CODEX_SUGGEST = 'off'
    const offRun = codexHarness({
      promptResults: [{ markerSuggestion: { text: 'Ignored when off', status: 'hit' } }],
    })
    await offRun.sessions.load()
    const offSession = await offRun.sessions.create({
      agentId: 'codex',
      projectPath: repo,
      prompt: [{ type: 'text', text: 'No suggestions' }],
    })
    await vi.waitFor(() => expect(offRun.promptCount()).toBe(1))
    await vi.waitFor(async () =>
      expect((await offRun.sessions.snapshot(offSession.id)).session.status).toBe('ready'),
    )
    expect(offRun.mcpCalls).toContainEqual({ kind: 'servers', suggests: 'none', plan: true })
    expect((await offRun.sessions.snapshot(offSession.id)).session.suggestion).toBeNull()
    expect(offRun.sampleCalls).toHaveLength(0)
    await offRun.file.flush()
    expect(
      (await offRun.file.load()).sessions.find((s) => s.id === offSession.id)?.suggestRoute,
    ).toBe('off')

    // 5. Codex collaboration plan mode suppresses marker suggestions and metrics.
    delete process.env.KETTU_CODEX_SUGGEST
    const planRun = codexHarness({
      collaborationMode: 'plan',
      promptResults: [{ markerSuggestion: { text: 'Ignored in plan mode', status: 'hit' } }],
    })
    await planRun.sessions.load()
    const planSession = await planRun.sessions.create({
      agentId: 'codex',
      projectPath: repo,
      prompt: [{ type: 'text', text: 'Draft implementation plan' }],
    })
    await vi.waitFor(() => expect(planRun.promptCount()).toBe(1))
    await vi.waitFor(async () =>
      expect((await planRun.sessions.snapshot(planSession.id)).session.status).toBe('ready'),
    )
    expect((await planRun.sessions.snapshot(planSession.id)).session.suggestion).toBeNull()
    expect(planRun.sessions.markerSuggestionCounts).toEqual({ hit: 0, miss: 0, malformed: 0 })

    // 6. Legacy Codex session without suggestRoute keeps 'fork' on resume (no cache bust) and
    //    upgrades to 'marker' when renewed with a fresh thread; persisted stray markers are stripped.
    let shouldFailResume = false
    const legacyHead = { agentId: 'codex' as const, acpSessionId: 'codex-legacy-1' }
    const legacyPage = {
      head: legacyHead,
      session: EMPTY_SESSION,
      entries: [
        {
          kind: 'user' as const,
          id: 'e:1',
          content: [{ type: 'text' as const, text: 'Earlier turn' }],
          at: 1,
        },
        {
          kind: 'agent' as const,
          id: 'e:2',
          markdown: 'Stored Codex reply.\n<!--kettu-next: Stray stored marker-->',
          attachments: [],
          streaming: false,
        },
      ],
      from: 0,
      older: null,
      plan: null,
    }
    const legacyThreads = {
      page: async () => legacyPage,
      tail: async () => legacyPage,
      entry: async () => ({ head: legacyHead, entry: legacyPage.entries[1]! }),
      load: async () => ({
        head: legacyHead,
        session: EMPTY_SESSION,
        entries: legacyPage.entries.map((entry, pos) => ({ pos, entry })),
        setAside: [],
      }),
      write: async () => {},
      flush: async () => {},
      close: async () => {},
    }
    const legacyRun = codexHarness({
      failResume: () => shouldFailResume,
      threads: legacyThreads,
      preSeed: [
        {
          id: 'legacy-codex',
          agentId: 'codex',
          acpSessionId: 'codex-legacy-1',
          projectPath: repo,
          title: 'Legacy Codex',
          createdAt: 1,
          updatedAt: 1,
          lastViewedAt: null,
          parentId: null,
          origin: 'user',
          description: null,
          branch: null,
        },
      ],
    })
    await legacyRun.preSeed()
    await legacyRun.sessions.load()

    const initialSnap = await legacyRun.sessions.snapshot('legacy-codex')
    expect(initialSnap.entries[1]).toMatchObject({
      kind: 'agent',
      markdown: 'Stored Codex reply.',
    })

    await legacyRun.sessions.prompt('legacy-codex', [{ type: 'text', text: 'Resume legacy' }])
    await vi.waitFor(() => expect(legacyRun.sampleCalls).toHaveLength(1))
    expect(legacyRun.mcpCalls).toContainEqual({ kind: 'servers', suggests: 'none', plan: true })

    await legacyRun.sessions.flush()
    legacyRun.sessions.shutdown()
    shouldFailResume = true
    const renewedRun = codexHarness({
      failResume: () => shouldFailResume,
      threads: legacyThreads,
      promptResults: [{ markerSuggestion: { text: 'Run checks', status: 'hit' } }],
    })
    await renewedRun.sessions.load()
    await renewedRun.sessions.prompt('legacy-codex', [{ type: 'text', text: 'Renew legacy' }])
    await vi.waitFor(async () =>
      expect((await renewedRun.sessions.snapshot('legacy-codex')).session.suggestion).toBe(
        'Run checks',
      ),
    )
    expect(renewedRun.mcpCalls).toContainEqual({ kind: 'servers', suggests: 'marker', plan: true })
    await renewedRun.file.flush()
    expect(
      (await renewedRun.file.load()).sessions.find((s) => s.id === 'legacy-codex')?.suggestRoute,
    ).toBe('marker')
  })
})
