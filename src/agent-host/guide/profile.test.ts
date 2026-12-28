import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempFolder } from '../testing/temp'
import { guideTopics, kettuSkills, type GuideFlags } from './guide'
import { loadBuiltinProfile } from './profile'
import { writeKettuSkills } from './skill-files'

const flags: GuideFlags = {
  computer: false,
  market: false,
  suggest: false,
  memory: false,
  passwords: false,
  disabledGroups: ['artifacts', 'browser', 'memory'],
}
const known = (name: string) => ['list_sessions', 'browser_tabs', 'set_plan'].includes(name)

async function read(home: string, dir?: string) {
  const warnings: string[] = []
  const profile = await loadBuiltinProfile(home, dir, known, (message) => warnings.push(message))
  return { profile, warnings }
}

describe('Lite host policy', () => {
  it('uses only the trusted directory, leaves third-party tools alone, and respects user switches', async () => {
    const home = await tempFolder('kettu-lite-')
    await writeFile(path.join(home, 'instructions.md'), 'not a profile')
    const { profile: defaults } = await read(home)
    expect(defaults.instructions).toBe('')
    expect(defaults.gateway).toBe(true)
    expect(defaults.allowsTool('browser_tabs', 'browser')).toBe(false)
    const dir = path.join(home, 'lite')
    await mkdir(dir)
    await writeFile(
      path.join(dir, 'builtins.json'),
      JSON.stringify({
        gateway: false,
        tools: ['list_sessions', 'browser_tabs'],
        skills: ['kettu-sessions', 'kettu-artifacts'],
      }),
    )
    const { profile, warnings } = await read(home)
    expect(warnings).toEqual([])
    expect(profile.gateway).toBe(false)
    expect(profile.allowsTool('list_sessions', 'sessions')).toBe(true)
    expect(profile.allowsTool('set_plan', 'plan')).toBe(false)
    expect(profile.allowsTool('browser_tabs', 'browser')).toBe(false)
    expect(profile.allowsTool('third_party', 'plugins')).toBe(true)
    expect(profile.allowsSkill('kettu-artifacts')).toBe(false)
    expect(kettuSkills({ ...flags, profile }).map((skill) => skill.name)).toEqual([
      'kettu-sessions',
    ])
    expect(kettuSkills({ ...flags, profile, disabledSkills: ['kettu-sessions'] })).toEqual([])
    expect(guideTopics({ ...flags, profile, disabledSkills: ['kettu-sessions'] })).toEqual([])
    expect(kettuSkills({ ...flags, profile, disabledGroups: ['sessions'] })).toEqual([])
  })

  it.each([
    ['builtins.json', '{'],
    ['builtins.json', '{"extraSkills":["missing"]}'],
    ['builtins.json', '{"extraSkills":["kettu-browser"]}'],
    ['builtins.json', '{"extraSkills":["../secrets"]}'],
    ['mcp.json', '{"mcpServers":{"kettu":{"command":"bad"}}}'],
    ['mcp.json', '{"mcpServers":{"bad":{"command":"x","agents":null}}}'],
    ['mcp.json', '{"mcpServers":{"bad":{"command":"x","agent":["codex"]}}}'],
    ['mcp.json', '{"mcpServers":{"bad":{"command":"x","projects":["relative"]}}}'],
    ['mcp.json', '{"mcpServers":{"bad":{"url":"file:///tmp/wrong"}}}'],
    ['mcp.json', '{"mcpServers":{"bad":{"url":"https://example.org","command":"x"}}}'],
    ['mcp.json', '{"mcpServers":{"bad":{"command":"x","toolsOff":[""]}}}'],
    ['mcp.json', '{"mcpServers":{"bad":{"command":"x","disabled":"yes"}}}'],
    ['mcp.json', ' '.repeat(262145)],
    ['builtins.json', '{"gateway":"no"}'],
    ['builtins.json', '{"tools":"list_sessions"}'],
    ['builtins.json', '{"skills":["unknown"]}'],
    ['builtins.json', '{"descriptions":{"set_plan": "   "}}'],
    ['builtins.json', '{"if_misspelled":"private-input"}'],
    ['instructions.md', Buffer.from([0xff])],
    ['instructions.md', 'x'.repeat(16385)],
    ['instructions.md', 'contains\0nul'],
    [
      'skills/kettu-sessions/SKILL.md',
      '---\nname: kettu-bots\ndescription: private-input\n---\nHello',
    ],
  ] as const)('fails closed if %s is invalid', async (name, content) => {
    const home = await tempFolder('kettu-lite-')
    const file = path.join(home, name)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, content)
    const { profile, warnings } = await read(home, home)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).not.toContain('private-input')
    expect(warnings[0]).not.toContain(home)
    expect(profile.allowsTool('set_plan', 'plan')).toBe(false)
    expect(profile.instructions).toBe('')
    expect(kettuSkills({ ...flags, profile })).toEqual([])
  })

  it('rejects relative or missing explicit roots, directories as files and escaped symlinks', async () => {
    const home = await tempFolder('kettu-lite-')
    const dir = path.join(home, 'config')
    await mkdir(dir)
    await mkdir(path.join(dir, 'instructions.md'))
    for (const root of ['.', 'config', path.join(home, 'missing'), dir]) {
      expect((await read(home, root)).warnings).toHaveLength(1)
    }
    const root = path.join(home, 'lite')
    await mkdir(root)
    await symlink(dir, path.join(root, 'skills'), 'junction')
    await mkdir(path.join(dir, 'kettu-sessions'))
    await writeFile(
      path.join(dir, 'kettu-sessions', 'SKILL.md'),
      '---\ndescription: private-input\n---\nHello',
    )
    const { profile, warnings } = await read(home)
    expect(warnings).toHaveLength(1)
    expect(profile.overrides.size).toBe(0)
    expect(profile.allowsTool('list_sessions', 'sessions')).toBe(false)
  })

  it('does not fall back to permissive defaults for a dangling policy symlink', async () => {
    const home = await tempFolder('kettu-lite-')
    await symlink(path.join(home, 'missing'), path.join(home, 'builtins.json'), 'junction')
    const { profile, warnings } = await read(home, home)
    expect(warnings).toHaveLength(1)
    expect(profile.status().invalidFile).toBe('builtins.json')
    expect(profile.allowsTool('list_sessions', 'sessions')).toBe(false)
  })

  it('prunes generated skill sets only, including when no built-in skills are left', async () => {
    const root = await tempFolder('kettu-lite-')
    for (const name of ['kettu-sessions', 'abcd12345678', '000000000001', '.partial-work']) {
      await mkdir(path.join(root, name))
    }
    const source = path.join(root, 'kettu-sessions', 'SKILL.md')
    await writeFile(source, 'My own file')
    await writeFile(path.join(root, 'builtins.json'), '{"skills":[]}')
    const { profile } = await read(root, root)
    await writeKettuSkills(root, { ...flags, profile }, new Set(['000000000001']))
    expect((await readdir(root)).sort()).toEqual([
      '.partial-work',
      '000000000001',
      'builtins.json',
      'kettu-sessions',
    ])
    expect(await readFile(source, 'utf8')).toBe('My own file')
  })
})
