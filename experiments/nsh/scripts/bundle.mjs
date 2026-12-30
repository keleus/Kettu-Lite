import { createRequire } from 'node:module'
import { URL, fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdir, copyFile, rm } from 'node:fs/promises'
import { notices } from './notices.mjs'

const lab = fileURLToPath(new URL('../', import.meta.url))
const root = join(lab, '../..')
const out = join(lab, 'out/worker')
const require = createRequire(import.meta.url)
const { rolldown } = await import(createRequire(require.resolve('vite')).resolve('rolldown'))
await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })
const bundle = await rolldown({
  input: { bridge: join(lab, 'bridge/main.ts'), demo: join(root, 'tools/fake-agent/main.ts') },
  platform: 'node',
  resolve: { alias: { '@shared': join(root, 'src/shared') } },
  external: [/^node:/],
})
const written = await bundle.write({
  dir: out,
  format: 'esm',
  entryFileNames: '[name].mjs',
  chunkFileNames: 'lib-[hash].mjs',
  minify: true,
})
await notices(out, written.output)
await bundle.close()
await copyFile(join(lab, 'out/cargo/release/kettu-nsh-core'), join(out, 'kettu-nsh-core'))
