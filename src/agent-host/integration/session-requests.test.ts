import { afterEach, expect, it } from 'vitest'
import { startTestHost, type TestHost } from '../testing/harness'

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

it('routes notification answerPermission for bot_work through BotManager', async () => {
  const host = await startTestHost()
  hosts.push(host)
  const window = host.connect()
  await window.request('projects.add', { path: host.project })
  const bot = await window.request('bots.create', {
    name: 'Reviewer',
    handle: 'reviewer',
    agentId: 'fake-agent',
    grants: [{ kind: 'project', hostId: null, path: host.project, level: 'read' }],
  })
  const { sessionId: mainId } = await window.request('bots.sendMain', {
    botId: bot.id,
    text: 'Ready',
  })
  await window.open(mainId)
  await window.untilStatus(mainId, 'ready')

  // 1. OS 通知快捷审批直接传入 bot_work 的 sessionId 时，同样经 BotManager 走双向消卡链路。
  const work = await window.request('bots.dispatch', {
    botId: bot.id,
    targetHostId: null,
    projectPath: host.project,
    title: 'Check PR',
    prompt: '/permission',
    agentId: 'fake-agent',
  })
  const workId = work.sessionId!
  await window.open(workId)
  await window.until(
    () =>
      window.summary(workId)?.permissionCount === 1 &&
      window.summary(mainId)?.permissionCount === 1,
  )
  // 普通工具权限已由 Bot 接管/上报，不应计入 bot_work 的 directPermissionCount。
  expect(window.summary(workId)?.directPermissionCount).toBeUndefined()

  const workReq = (await window.request('sessions.requests', { sessionId: workId })).entries.find(
    (e) => e.kind === 'tool' && e.permission,
  )
  if (workReq?.kind !== 'tool' || !workReq.permission) {
    throw new Error('Expected pending tool permission on bot_work')
  }
  host.host.answerPermission(workId, workReq.permission.requestId, 'allow-once')

  await window.until(
    () =>
      window.summary(workId)?.permissionCount === 0 &&
      window.summary(mainId)?.permissionCount === 0 &&
      window.summary(workId)?.status === 'ready',
  )
  expect((await window.request('bots.get', { botId: bot.id })).needsYouCount).toBe(0)

  await expect(
    window.request('browser.answerOrigin', {
      sessionId: workId,
      entryId: 'old-request',
      decision: 'session',
    }),
  ).rejects.toMatchObject({ code: 'unavailable' })

  // 3. addBotWorkRequestEntry 复用了 allowOnceOption：对表单/多行复杂命令不发无效 allowOnce 通知按钮。
  const beforeNotices = host.sent.length
  const sessions = (
    host.host as unknown as {
      sessions: {
        addBotWorkRequestEntry: (
          mainSessionId: string,
          draft: Record<string, unknown>,
        ) => Promise<string | null>
      }
    }
  ).sessions
  await sessions.addBotWorkRequestEntry(mainId, {
    kind: 'bot_work_request',
    workSessionId: workId,
    workSessionTitle: 'Check PR',
    workAgentId: 'fake-agent',
    workHostId: null,
    workHostName: 'Mac',
    toolTitle: 'Fill credentials',
    toolKind: 'other',
    locations: [],
    permission: {
      requestId: 'req-form-no-allow-once',
      options: [
        { id: 'allow-once', name: 'Submit', kind: 'allow_once' },
        { id: 'reject-once', name: 'Cancel', kind: 'reject_once' },
      ],
      elicitation: { kind: 'form', server: 'yunxiao', message: 'Token required', fields: [] },
    },
    permissionResult: null,
  })
  const formAttention = host.sent
    .slice(beforeNotices)
    .find((m) => m.type === 'host:attention' && m.kind === 'permission')
  expect(formAttention).toBeDefined()
  expect(
    formAttention && 'allowOnce' in formAttention ? formAttention.allowOnce : undefined,
  ).toBeUndefined()

  // A command of the work session: the Bot's notice shows the command, not the title beside it.
  const beforeCommand = host.sent.length
  await sessions.addBotWorkRequestEntry(mainId, {
    kind: 'bot_work_request',
    workSessionId: workId,
    workSessionTitle: 'Check PR',
    workAgentId: 'fake-agent',
    workHostId: null,
    workHostName: 'Mac',
    toolTitle: 'Clean up old files',
    toolKind: 'execute',
    locations: [],
    rawInput: 'rm -r out',
    permission: {
      requestId: 'req-command-title',
      options: [
        { id: 'allow-once', name: 'Allow', kind: 'allow_once' },
        { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
      ],
    },
    permissionResult: null,
  })
  expect(
    host.sent
      .slice(beforeCommand)
      .find((m) => m.type === 'host:attention' && m.kind === 'permission'),
  ).toMatchObject({
    body: 'Wants to run rm -r out',
    parts: { kind: 'run', command: 'rm -r out' },
    allowOnce: { requestId: 'req-command-title', optionId: 'allow-once' },
  })

  // 4. bot_work 触发控制交接（control_ask）时，允许用户直接调用 control.answerAsk 放行，不再被 assertUserWritable 误拦。
  const controlSessions = (
    host.host as unknown as {
      sessions: {
        controlAsked: (
          sessionId: string,
          ask: { surface: 'browser'; step: 'sign_in'; target: string | null; reason: string },
        ) => void
      }
    }
  ).sessions
  controlSessions.controlAsked(workId, {
    surface: 'browser',
    step: 'sign_in',
    target: 'devops.aliyun.com',
    reason: '需要登录后继续评审',
  })
  await window.until(() => window.summary(workId)?.directPermissionCount === 1)
  const askEntry = (await window.request('sessions.requests', { sessionId: workId })).entries.find(
    (e) => e.kind === 'control_ask' && e.outcome === null,
  )
  if (askEntry?.kind !== 'control_ask') {
    throw new Error('Expected pending control_ask entry on bot_work')
  }
  await window.request('control.answerAsk', {
    sessionId: workId,
    entryId: askEntry.id,
    outcome: 'done',
  })
  expect(host.sent).not.toContainEqual({
    type: 'host:browser-ask-answer',
    sessionId: workId,
    outcome: 'done',
  })

  // 5. sessions.cancelContinue is allowed on bot_private bot_work sessions (never rejected with
  //    `restricted`), while write actions like sessions.prompt remain restricted (#6531).
  const cancelContinueTarget = (
    host.host as unknown as {
      sessions: {
        records: Map<
          string,
          {
            lastTurn?: {
              reason: string
              endedAt: number
              error?: string
              limit?: { window: string; label: string; account: string; resetsAt: number | null }
              continuesAt?: number | null
            }
          }
        >
        live: Map<
          string,
          {
            record: {
              lastTurn?: {
                reason: string
                endedAt: number
                error?: string
                limit?: { window: string; label: string; account: string; resetsAt: number | null }
                continuesAt?: number | null
              }
            }
          }
        >
        touch: (sessionId: string) => void
      }
    }
  ).sessions
  const resetAt = Date.now() + 72 * 3_600_000
  const limitLastTurn = {
    reason: 'limit',
    endedAt: Date.now(),
    error: 'Third-party quota reached. Resets in 72h31m53s.',
    limit: {
      window: 'seven_day',
      label: 'Weekly',
      account: 'fake-agent',
      resetsAt: resetAt,
    },
    continuesAt: resetAt,
  }
  const workRecord =
    cancelContinueTarget.live.get(workId)?.record ?? cancelContinueTarget.records.get(workId)
  if (!workRecord) throw new Error('Expected bot_work record')
  workRecord.lastTurn = limitLastTurn
  cancelContinueTarget.touch(workId)
  await window.until(() => window.summary(workId)?.lastTurn?.continuesAt === resetAt)

  await expect(
    window.request('sessions.cancelContinue', { sessionId: workId }),
  ).resolves.toBeUndefined()
  await window.until(() => window.summary(workId)?.lastTurn?.continuesAt === null)

  // Write actions on bot_private bot_work still fail closed with `restricted`.
  await expect(
    window.request('sessions.prompt', {
      sessionId: workId,
      content: [{ type: 'text', text: 'unauthorized write' }],
    }),
  ).rejects.toMatchObject({ code: 'restricted' })
}, 20_000)
