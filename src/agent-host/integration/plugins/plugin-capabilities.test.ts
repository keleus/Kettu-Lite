import { afterEach, describe, expect, it, vi } from 'vitest'
import { startTestHost, type TestHost } from '../../testing/harness'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tempFolder } from '../../testing/temp'

vi.setConfig({ testTimeout: 60_000 })

describe('plugin-templates', () => {
  const hosts: TestHost[] = []

  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.stop()
  })

  const SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'

  type Files = Record<string, string>

  /** A plugin with no script that holds only the files it is given under `sh.kettu/templates`. */
  async function writePlugin(dir: string, name: string, files: Files): Promise<string> {
    const folder = path.join(dir, name)
    await mkdir(folder, { recursive: true })
    await writeFile(
      path.join(folder, 'plugin.json'),
      JSON.stringify({
        $schema: SCHEMA,
        name,
        version: '1.0.0',
        extensions: { 'sh.kettu': { format: 1 } },
      }),
    )
    for (const [file, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(folder, file)), { recursive: true })
      await writeFile(path.join(folder, file), text)
    }
    return folder
  }

  const WEEKLY = {
    'sh.kettu/templates/weekly/template.json': JSON.stringify({
      name: 'Weekly report',
      description: 'A weekly status report',
      type: 'document',
      guidance: 'Fill each heading with what happened this week.',
    }),
    'sh.kettu/templates/weekly/document.md': '# Weekly report\n\n## Done\n\n## Next\n',
    // A deck outline is only a description: the agent writes its files.
    'sh.kettu/templates/outline.json': JSON.stringify({
      name: 'Outline',
      description: 'A short deck outline',
      type: 'slides',
    }),
  }

  const SNEAKY = {
    // Code beside the content, a type of its own and a link out of the folder are all refused.
    'sh.kettu/templates/with-code/template.json': JSON.stringify({
      name: 'Code',
      type: 'document',
    }),
    'sh.kettu/templates/with-code/document.md': '# Code\n',
    'sh.kettu/templates/with-code/viewer.js': 'alert(1)',
    'sh.kettu/templates/own-type/template.json': JSON.stringify({ name: 'Own', type: 'viewer' }),
    'sh.kettu/templates/own-type/document.md': '# Own\n',
  }

  async function started() {
    const host = await startTestHost({ pluginHost: true })
    hosts.push(host)
    const window = host.connect()
    const install = async (folder: string): Promise<string> => {
      const plan = await window.request('plugins.inspect', {
        source: { kind: 'local', path: folder },
      })
      return (await window.request('plugins.install', { token: plan.token })).id
    }
    return { host, window, install }
  }

  it('keeps plugin artifact templates and their tools out of Lite', async () => {
    const { host, window, install } = await started()
    const dir = await tempFolder('kettu-plugin-templates-')
    await install(await writePlugin(dir, 'acme', { ...WEEKLY, ...SNEAKY }))
    expect(await window.request('plugins.templates', undefined)).toEqual({ templates: [] })
    expect(host.host.artifactService.toolsForPlugins().map((tool) => tool.name)).not.toContain(
      'create_artifact_from_type',
    )
  })
})
