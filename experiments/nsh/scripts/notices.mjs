import process from 'node:process'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { URL, fileURLToPath } from 'node:url'
import {
  agentMarkNotice,
  bundledPackages,
  renderNotices,
  standaloneNotices,
} from '../../../tools/build/third-party-notices.ts'

const run = promisify(execFile)
const lab = fileURLToPath(new URL('../', import.meta.url))
const root = join(lab, '../..')
async function rustNotices() {
  const rust = await run('rustc', ['-vV'])
  const host = rust.stdout.match(/^host: (.*)$/m)[1]
  const { stdout } = await run(
    'cargo',
    [
      'metadata',
      '--format-version',
      '1',
      '--locked',
      '--offline',
      '--manifest-path',
      join(lab, 'core/Cargo.toml'),
      '--filter-platform',
      host,
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  )
  const crates = JSON.parse(stdout).packages.filter((pkg) => pkg.source)
  return await Promise.all(
    crates.map(async (pkg) => {
      const base = dirname(pkg.manifest_path)
      const files = []
      for (const file of (await readdir(base, { withFileTypes: true })).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (!file.isFile() || !/^(?:licen[cs]e|copying|notice)/i.test(file.name)) continue
        const text = await readFile(join(base, file.name), 'utf8')
        files.push({ name: file.name, text: text.trim() })
      }
      if (!files.length) throw new Error('Missing license for ' + pkg.name)
      return { name: pkg.name, version: pkg.version, license: pkg.license, files, lines: [] }
    }),
  )
}
export async function notices(out, output) {
  const dir = join(out, 'licenses')
  await mkdir(dir, { recursive: true })
  const list = standaloneNotices(root, bundledPackages(output), [
    '@hugeicons/core-free-icons',
    'material-icon-theme',
  ])
  const icons = list.find((i) => i.name === '@hugeicons/core-free-icons')
  if (icons) icons.lines.push('Created by Hugeicons. All rights reserved. https://hugeicons.com/')
  list.push(agentMarkNotice(root), ...(await rustNotices()))
  list.push({
    name: 'Simple Icons',
    version: '',
    license: 'CC0-1.0',
    files: [],
    lines: ['Apple mark from https://simpleicons.org/'],
  })
  for (const file of ['LICENSE', 'LICENSE-EXCEPTION'])
    await copyFile(join(root, file), join(dir, file))
  await copyFile(
    join(process.env.NSH_HOME ?? join(lab, 'out/nsh'), 'LICENSE-APACHE'),
    join(dir, 'NSH-LICENSE-APACHE'),
  )
  await writeFile(join(dir, 'third-party-notices.txt'), renderNotices(list))
}
