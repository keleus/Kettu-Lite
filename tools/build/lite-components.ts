// electron-vite builds each ?modulePath entry separately, then emits its chunks as anonymous
// assets of main. Capture the graph before that step, including lazy CommonJS imports.
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

export function liteHostEntries(): Plugin {
  const hosts = new Map(
    ['agent', 'remote'].map((kind) => [resolve(`src/${kind}-host/index.ts`), kind]),
  )
  return {
    name: 'kettu:lite-host-entries',
    apply: 'build',
    generateBundle(_, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk' || !chunk.isEntry || !chunk.facadeModuleId) continue
        const kind = hosts.get(chunk.facadeModuleId)
        if (!kind) continue
        const files = Object.values(bundle)
          .filter((file) => file.type === 'chunk')
          .map((file) => file.fileName)
          .sort()
        this.emitFile({
          type: 'asset',
          fileName: `lite-${kind}.json`,
          source: JSON.stringify({ entry: chunk.fileName, files }),
        })
      }
    },
  }
}
