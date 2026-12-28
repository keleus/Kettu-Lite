import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Caller } from '../artifacts/tools'
import { guideText, kettuSkills } from '../guide/guide'
import { INBOX_TOOLS, InboxTools, POST_INBOX_TOOL, type PostInboxRequest } from './tools'

// Valid 1x1 PNG bytes.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)

const dirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-inbox-tools-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('InboxTools (post_inbox)', () => {
  it('immediately returns { id, status: "open" } and resolves image and HTML previews', async () => {
    const dir = await makeTempDir()
    await writeFile(path.join(dir, 'option-a.png'), PNG_1X1)
    const posted: PostInboxRequest[] = []

    const tools = new InboxTools({
      renderPreviewPng: async () => ({ bytes: new Uint8Array(PNG_1X1), width: 720, height: 480 }),
      post: (_sessionId, req) => {
        posted.push(req)
        return { id: 'ibx-test00000001', title: req.title, status: 'open' }
      },
    })

    const caller: Caller = { sessionId: 'sess-1', project: dir, folder: dir }
    const result = await tools.call(caller, POST_INBOX_TOOL, {
      kind: 'default_chosen',
      title: 'Picked compact sidebar density',
      context: 'Applied compact density while finishing the refactor.',
      options: [
        {
          id: 'compact',
          title: 'Compact',
          recommended: true,
          preview: { image: 'option-a.png' },
        },
        {
          id: 'cozy',
          title: 'Cozy',
          preview: { html: '<div style="padding:12px">Cozy</div>' },
        },
      ],
      facts: [{ label: 'Changed', value: '3 files', mono: true }],
    })

    expect(result.isError).toBeUndefined()
    expect(result.structuredContent).toMatchObject({
      ok: true,
      id: 'ibx-test00000001',
      status: 'open',
    })
    expect(posted).toHaveLength(1)
    const req = posted[0]!
    expect(req.renderKind).toBe('pick')
    expect(req.options?.[0]?.preview).toMatchObject({
      kind: 'image',
      mimeType: 'image/png',
      width: 1,
      height: 1,
    })
    expect(req.options?.[1]?.preview).toMatchObject({
      kind: 'html',
      width: 720,
      height: 480,
    })
    expect(req.options?.[1]?.preview?.htmlBlob).toMatch(/^[0-9a-f]{64}$/)
    expect(req.options?.[1]?.preview?.pngBlob).toMatch(/^[0-9a-f]{64}$/)
    expect(req.blobs.length).toBeGreaterThanOrEqual(2)
  })

  it('refuses new Inbox artifact links and previews before posting', async () => {
    const posted: PostInboxRequest[] = []
    const tools = new InboxTools({
      post: (_sessionId, request) => {
        posted.push(request)
        return { id: 'ibx-test', title: request.title, status: 'open' }
      },
    })
    const caller: Caller = { sessionId: 'sess-1', project: '/repo' }
    for (const extra of [
      { artifacts: [{ id: 'art_1' }] },
      { options: [{ id: 'a', title: 'A', preview: { artifact: 'art_1', frame: 'frame_1' } }] },
    ]) {
      const response = await tools.call(caller, POST_INBOX_TOOL, {
        kind: 'report',
        title: 'Review',
        ...extra,
      })
      expect(response.isError).toBe(true)
    }
    expect(posted).toHaveLength(0)
  })

  it('refuses invalid inputs, unsafe link schemes, and path traversal in image previews', async () => {
    const dir = await makeTempDir()
    const outside = await makeTempDir()
    await writeFile(path.join(outside, 'secret.png'), PNG_1X1)

    const tools = new InboxTools({
      post: () => ({ id: 'ibx-nope', title: 'Nope', status: 'open' }),
    })
    const caller: Caller = { sessionId: 'sess-1', project: dir, folder: dir }

    // Unknown argument
    const unknownArg = await tools.call(caller, POST_INBOX_TOOL, {
      kind: 'hand_off',
      title: 'Step',
      extra: 1,
    })
    expect(unknownArg.isError).toBe(true)

    // Unsafe javascript: URL
    const unsafeUrl = await tools.call(caller, POST_INBOX_TOOL, {
      kind: 'hand_off',
      title: 'Click',
      link: { label: 'Bad', url: 'javascript:alert(1)' },
    })
    expect(unsafeUrl.isError).toBe(true)

    // Path traversal outside working directory
    const traversal = await tools.call(caller, POST_INBOX_TOOL, {
      kind: 'default_chosen',
      title: 'Escape',
      options: [
        {
          id: 'a',
          title: 'Secret',
          preview: { image: path.relative(dir, path.join(outside, 'secret.png')) },
        },
      ],
    })
    expect(traversal.isError).toBe(true)

    // Non-image bytes rejected
    await writeFile(path.join(dir, 'fake.png'), 'not a real png')
    const fakeImg = await tools.call(caller, POST_INBOX_TOOL, {
      kind: 'default_chosen',
      title: 'Fake',
      options: [{ id: 'a', title: 'Fake', preview: { image: 'fake.png' } }],
    })
    expect(fakeImg.isError).toBe(true)
  })

  it('defaults plain report posts to report renderKind while preserving explicit approval and options', async () => {
    const dir = await makeTempDir()
    const posted: PostInboxRequest[] = []
    const tools = new InboxTools({
      post: (_sessionId, req) => {
        posted.push(req)
        return { id: `ibx-${posted.length}`, title: req.title, status: 'open' }
      },
    })
    const caller: Caller = { sessionId: 'sess-1', project: dir, folder: dir }

    const plainReport = await tools.call(caller, POST_INBOX_TOOL, {
      kind: 'report',
      title: 'Finished migration',
      context: '**All checks passed**\n- `typecheck` green',
    })
    expect(plainReport.isError).toBeUndefined()

    const explicitApproval = await tools.call(caller, POST_INBOX_TOOL, {
      kind: 'report',
      renderKind: 'approval',
      title: 'Ready to deploy to staging?',
    })
    expect(explicitApproval.isError).toBeUndefined()

    const reportWithOptions = await tools.call(caller, POST_INBOX_TOOL, {
      kind: 'report',
      title: 'Tests pass; pick next step',
      options: [
        { id: 'merge', title: 'Merge PR', recommended: true },
        { id: 'wait', title: 'Hold for review' },
      ],
    })
    expect(reportWithOptions.isError).toBeUndefined()

    expect(posted.map((p) => p.renderKind)).toEqual(['report', 'approval', 'decision'])
  })

  it('documents Inbox terminology, forbids routine recaps, and does not claim finished turns auto-post', () => {
    const tool = INBOX_TOOLS.find((entry) => entry.name === POST_INBOX_TOOL)
    expect(tool).toBeDefined()
    expect(tool?.title).toContain('Inbox')
    expect(tool?.description).toContain('Inbox')
    expect(tool?.description).toContain('Skip routine progress')
    expect(tool?.description).not.toMatch(/already post to Inbox automatically/i)

    const guideFlags = {
      computer: false,
      market: false,
      suggest: false,
      memory: false,
      passwords: false,
    }
    const sessionsGuide = guideText('sessions', guideFlags)
    expect(sessionsGuide).toContain('post_inbox')
    expect(sessionsGuide).not.toMatch(/already post to Inbox automatically/i)

    const sessionsSkill = kettuSkills(guideFlags).find((skill) => skill.name === 'kettu-sessions')
    expect(sessionsSkill?.text).toContain('post_inbox')
    expect(sessionsSkill?.text).not.toMatch(/already post to Inbox automatically/i)
    expect(tool?.description).toContain('items')
    expect(sessionsGuide).toContain('items')
  })

  it('supports post_inbox with items while building legacy Markdown context and keeping non-item posts unchanged', async () => {
    const dir = await makeTempDir()
    const posted: PostInboxRequest[] = []
    const tools = new InboxTools({
      post: (_sessionId, req) => {
        posted.push(req)
        return { id: `ibx-${posted.length}`, title: req.title, status: 'open' }
      },
    })
    const caller: Caller = { sessionId: 'sess-1', project: dir, folder: dir }

    // Without items: intro and items remain undefined, context stays verbatim.
    const plain = await tools.call(caller, POST_INBOX_TOOL, {
      kind: 'hand_off',
      title: 'Rotate token',
      context: 'Put the new token in Keychain.',
    })
    expect(plain.isError).toBeUndefined()
    expect(posted[0]?.intro).toBeUndefined()
    expect(posted[0]?.items).toBeUndefined()
    expect(posted[0]?.context).toBe('Put the new token in Keychain.')

    // With items: intro stores original prose, context contains full Markdown fallback for legacy clients.
    const multi = await tools.call(caller, POST_INBOX_TOOL, {
      kind: 'hand_off',
      title: '2 feedback items for you',
      context: 'Triaged 41 items; 2 need a call.',
      items: [
        {
          id: 'dst',
          title: 'DST reminder offset',
          tag: 'User impact',
          context: 'In `schedule.ts`.',
          choices: [
            { id: 'fix', title: 'Fix now', recommended: true },
            { id: 'later', title: 'Move to 1.5' },
          ],
        },
        {
          id: 'week',
          title: 'Weekly view on home',
          choices: [
            { id: 'opt', title: 'Setting', recommended: true },
            { id: 'no', title: 'Skip' },
          ],
        },
      ],
    })
    expect(multi.isError).toBeUndefined()
    expect(posted[1]?.intro).toBe('Triaged 41 items; 2 need a call.')
    expect(posted[1]?.items).toHaveLength(2)
    expect(posted[1]?.context).toContain('Triaged 41 items; 2 need a call.')
    expect(posted[1]?.context).toContain('1. **DST reminder offset** (User impact)')
    expect(posted[1]?.context).toContain('Fix now (Recommended)')
    expect(posted[1]?.context).toContain('2. **Weekly view on home**')

    // Rejects mixing items and options in the same post.
    const mixed = await tools.call(caller, POST_INBOX_TOOL, {
      kind: 'hand_off',
      title: 'Invalid mix',
      options: [{ id: 'a', title: 'A' }],
      items: [{ id: 'q1', title: 'Q1', choices: [{ id: 'c1', title: 'Yes' }] }],
    })
    expect(mixed.isError).toBe(true)
  })
})
