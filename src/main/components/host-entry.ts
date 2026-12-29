// Runs only in an updated utility process. Recheck the exact archive before running any code.
// Virtual module URLs are under the original application, so bare imports and native helpers
// still resolve from the installed bundle. Nothing resolves from the download directory.
import { createRequire, registerHooks } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { openArchive, readVerified } from './archive.mts'

async function boot(): Promise<void> {
  const [original, kind, file, size, sha512] = process.argv.splice(-5)
  if (!original || (kind !== 'agent' && kind !== 'remote') || !file || !sha512) {
    throw new Error('Missing component launch arguments')
  }
  const verified = await readVerified(file, { size: Number(size), sha512 })
  const { files } = openArchive(kind, verified)
  const root = dirname(original)
  const entry = join(root, 'entry.cjs')
  const modules = new Map(
    [...files].map(([name, data]) => [pathToFileURL(join(root, name)).href, data]),
  )
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === entry) {
        return { shortCircuit: true, format: 'commonjs', url: pathToFileURL(entry).href }
      }
      if (context.parentURL && modules.has(context.parentURL) && specifier.startsWith('./')) {
        const url = new URL(specifier, context.parentURL).href
        if (!modules.has(url)) throw new Error('Missing signed host module')
        return { shortCircuit: true, format: 'commonjs', url }
      }
      return next(specifier, context)
    },
    load(url, context, next) {
      const file = modules.get(url)
      if (!file) return next(url, context)
      const source = gunzipSync(file.bytes, { maxOutputLength: file.size })
      if (source.length !== file.size) throw new Error('Incomplete host module')
      return { shortCircuit: true, format: 'commonjs', source: source.toString('utf8') }
    },
  })
  createRequire(original)(entry)
}

void boot().catch((error: unknown) => {
  console.error('Could not load signed host component', error)
  process.exit(1)
})
