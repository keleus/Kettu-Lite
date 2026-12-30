// The official server and device endpoints are linked into the protocol check only.
import { createRequire } from 'node:module'
import { URL, fileURLToPath } from 'node:url'
import { join } from 'node:path'
const root = fileURLToPath(new URL('../../../', import.meta.url))
const require = createRequire(import.meta.url)
const { rolldown } = await import(createRequire(require.resolve('vite')).resolve('rolldown'))
const bundle = await rolldown({
  input: join(root, 'experiments/nsh/tests/remote.ts'),
  platform: 'node',
  resolve: { alias: { '@shared': join(root, 'src/shared') } },
  external: (id) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('@shared/'),
})
await bundle.write({
  dir: join(root, 'experiments/nsh/out/check-remote'),
  format: 'esm',
  entryFileNames: 'remote.mjs',
})
await bundle.close()
