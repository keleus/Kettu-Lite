// A host uses one immutable profile for discovery, dispatch and skill materialization.
import { lstat, open, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { BUILTIN_SKILL_GROUP, REMOVED_GROUPS } from '@shared/kettu-builtin'
import { SKILL_NAME } from '@shared/marketplace'
import type { LiteProfileStatus } from '@shared/lite'
import { parseProfileServers, type ProfileServers } from '../marketplace/profile-servers'
import { skillFields } from '../marketplace/skill-catalog'

interface SkillOverride {
  description: string
  body: string
}

interface ProfileOptions {
  mcp?: ProfileServers
  gateway?: boolean
  instructions?: string
  tools?: ReadonlySet<string>
  skills?: ReadonlySet<string>
  extraSkills?: ReadonlySet<string>
  descriptions?: ReadonlyMap<string, string>
  overrides?: ReadonlyMap<string, SkillOverride>
}

export class BuiltinProfile {
  readonly mcp: ProfileServers
  readonly gateway: boolean
  readonly instructions: string
  readonly extraSkills: ReadonlySet<string>
  readonly overrides: ReadonlyMap<string, SkillOverride>

  constructor(
    private readonly options: ProfileOptions = {},
    private readonly directory = '',
    private readonly invalidFile?: string,
  ) {
    this.mcp = options.mcp ?? { servers: [], keys: new Map() }
    this.gateway = options.gateway ?? true
    this.instructions = options.instructions ?? ''
    this.extraSkills = options.extraSkills ?? new Set()
    this.overrides = options.overrides ?? new Map()
  }

  sameSkills(other: BuiltinProfile): boolean {
    const selection = ({ skills, tools, overrides, extraSkills }: ProfileOptions) => ({
      skills,
      tools,
      overrides,
      extraSkills,
    })
    return isDeepStrictEqual(selection(this.options), selection(other.options))
  }

  status(): LiteProfileStatus {
    return {
      directory: this.directory,
      gateway: this.gateway,
      ...(this.mcp.servers.length && {
        configuredServers: this.mcp.servers.map(({ name }) => name),
      }),
      ...(this.extraSkills.size && { configuredSkills: [...this.extraSkills] }),
      ...(this.invalidFile && { invalidFile: this.invalidFile }),
    }
  }

  allowsTool(name: string, group: string | undefined): boolean {
    if (!group || group === 'plugins') return true
    return !REMOVED_GROUPS.has(group) && (this.options.tools?.has(name) ?? true)
  }

  allowsSkill(name: string): boolean {
    if (!Object.hasOwn(BUILTIN_SKILL_GROUP, name)) return false
    const group = BUILTIN_SKILL_GROUP[name]!
    return !REMOVED_GROUPS.has(group) && (this.options.skills?.has(name) ?? true)
  }

  describe(tool: Tool): Tool {
    const description = this.options.descriptions?.get(tool.name)
    return description ? { ...tool, description } : tool
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function names(value: unknown, known: (name: string) => boolean): ReadonlySet<string> | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every((name) => typeof name === 'string' && known(name))) {
    throw new Error('Invalid allowlist')
  }
  return new Set(value)
}

function parsePolicy(text: string, knownTool: (name: string) => boolean): ProfileOptions {
  const data: unknown = JSON.parse(text)
  if (
    !record(data) ||
    Object.keys(data).some(
      (key) => !['tools', 'skills', 'extraSkills', 'descriptions', 'gateway'].includes(key),
    )
  ) {
    throw new Error('Invalid profile')
  }
  if (data.gateway !== undefined && typeof data.gateway !== 'boolean') {
    throw new Error('Invalid gateway setting')
  }
  const descriptions = new Map<string, string>()
  if (data.descriptions !== undefined) {
    if (!record(data.descriptions)) throw new Error('Invalid descriptions')
    for (const [name, value] of Object.entries(data.descriptions)) {
      if (!knownTool(name) || typeof value !== 'string' || !value.trim() || value.length > 2048) {
        throw new Error('Invalid tool description')
      }
      descriptions.set(name, value.trim())
    }
  }
  return {
    gateway: data.gateway,
    tools: names(data.tools, knownTool),
    extraSkills: names(
      data.extraSkills,
      (name) => SKILL_NAME.test(name) && !name.startsWith('kettu-'),
    ),
    skills: names(data.skills, (name) => Object.hasOwn(BUILTIN_SKILL_GROUP, name)),
    descriptions,
  }
}

// Only read fixed names under the trusted directory. Never discover profiles from a project.
async function readOptional(
  root: string,
  relative: string,
  limit: number,
): Promise<string | undefined> {
  const file = path.join(root, relative)
  let resolved: string
  try {
    resolved = await realpath(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // A dangling policy symlink is an unreadable policy, not a request for defaults.
      const entry = await lstat(file).catch((failure: NodeJS.ErrnoException) => {
        if (failure.code === 'ENOENT') return null
        throw failure
      })
      if (!entry) return undefined
    }
    throw error
  }
  const local = path.relative(root, resolved)
  if (path.isAbsolute(local) || local.startsWith('..' + path.sep) || local === '..') {
    throw new Error('Outside profile directory')
  }
  const info = await stat(resolved)
  if (!info.isFile() || info.size > limit) throw new Error('Invalid profile file')
  const handle = await open(resolved, 'r')
  try {
    const bytes = Buffer.alloc(limit + 1)
    let size = 0
    while (size <= limit) {
      const { bytesRead } = await handle.read(bytes, size, bytes.length - size)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size > limit || bytes.subarray(0, size).includes(0)) throw new Error('Invalid profile file')
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))
  } finally {
    await handle.close()
  }
}

function parseSkill(text: string, name: string): SkillOverride {
  const fields = skillFields(text, name)
  const lines = text.split(/\r?\n/)
  const end = lines.findIndex((line, index) => index > 0 && /^(---|\.\.\.)\s*$/.test(line))
  const body = lines
    .slice(end + 1)
    .join('\n')
    .trim()
  if (end < 1 || fields.name !== name || !body) throw new Error('Invalid skill')
  return { description: fields.description, body }
}

/** A malformed configuration cannot silently give the agent access to additional tools. */
export async function loadBuiltinProfile(
  userDataPath: string,
  directory: string | undefined,
  knownTool: (name: string) => boolean,
  warn: (message: string) => void,
): Promise<BuiltinProfile> {
  let source = 'KETTU_LITE_CONFIG_DIR'
  const configured = directory || path.join(userDataPath, 'lite')
  try {
    if (!path.isAbsolute(configured)) throw new Error('Expected an absolute path')
    const root = await realpath(configured).catch((error: NodeJS.ErrnoException) => {
      if (!directory && error.code === 'ENOENT') return null
      throw error
    })
    if (root === null) return new BuiltinProfile({}, configured)
    source = 'builtins.json'
    const policy = await readOptional(root, source, 64 * 1024)
    const options = policy === undefined ? {} : parsePolicy(policy, knownTool)
    source = 'mcp.json'
    const servers = await readOptional(root, source, 256 * 1024)
    if (servers !== undefined) options.mcp = parseProfileServers(servers)
    source = 'instructions.md'
    const instructions = (await readOptional(root, source, 16 * 1024))?.trim()
    const overrides = new Map<string, SkillOverride>()
    const profile = new BuiltinProfile({ ...options, instructions, overrides }, configured)
    for (const name of Object.keys(BUILTIN_SKILL_GROUP)) {
      if (!profile.allowsSkill(name)) continue
      source = 'skills/' + name + '/SKILL.md'
      const text = await readOptional(root, source, 64 * 1024)
      if (text !== undefined) overrides.set(name, parseSkill(text, name))
    }
    if (profile.extraSkills.size > 128) {
      source = 'builtins.json'
      throw new Error('Too many local skills')
    }
    for (const name of profile.extraSkills) {
      source = 'skills/' + name + '/SKILL.md'
      const text = await readOptional(root, source, 64 * 1024)
      if (text === undefined) throw new Error('Missing local skill')
      overrides.set(name, parseSkill(text, name))
    }
    return profile
  } catch {
    warn(
      'Invalid or unreadable Kettu Lite configuration (' +
        source +
        '). Built-ins disabled until the next valid reload.',
    )
    return new BuiltinProfile(
      { tools: new Set(), skills: new Set(), gateway: false },
      path.isAbsolute(configured) ? configured : 'KETTU_LITE_CONFIG_DIR',
      source,
    )
  }
}
