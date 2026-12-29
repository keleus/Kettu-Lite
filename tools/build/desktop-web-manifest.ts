// Emits `web-assets.json` alongside the unified renderer build, listing every file under
// `assets/` transitively reachable from `web/index.html`. `tools/build/desktop-web.mjs` stages
// that list as `shared-assets.json` so the desktop remote host serves the web client straight from
// `out/renderer/assets/` without shipping a second copy of the bundle or exposing desktop-only
// scripts on the direct port. The desktop entry uses its own graph for signed UI updates.

import type { Plugin, Rolldown } from 'vite'

export const WEB_MANIFEST_FILE = 'web-assets.json'

const HTML_ASSET_REF = /(?:src|href)=["'](?:\.\.?\/)?(assets\/[^"'?#]+)["']/g
const CSS_URL_REF = /url\(\s*['"]?(?:\.\.?\/)?([^'")?#]+)['"]?\s*\)/g
const JS_ASSET_REF =
  /["'`](?:\.\.?\/|\/)?(?:assets\/)?([A-Za-z0-9_.-]+-[A-Za-z0-9_-]{6,}\.[A-Za-z0-9]+)["'`]/g

export function desktopWebManifest(webHtmlKey = 'web/index.html'): Plugin {
  const desktop = webHtmlKey === 'index.html'
  return {
    name: desktop ? 'kettu:desktop-assets' : 'kettu:desktop-web-manifest',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        const htmlEntry = bundle[webHtmlKey]
        if (!htmlEntry || htmlEntry.type !== 'asset') {
          this.error(`Expected ${webHtmlKey} in renderer build output`)
        }

        const chunks = new Map<string, Rolldown.OutputChunk>()
        const assets = new Map<string, Rolldown.OutputAsset>()
        const byBasename = new Map<string, string>()
        for (const item of Object.values(bundle)) {
          if (item.type === 'chunk') {
            chunks.set(item.fileName, item)
            if (item.fileName.startsWith('assets/')) {
              byBasename.set(item.fileName.slice('assets/'.length), item.fileName)
            }
          } else {
            assets.set(item.fileName, item)
            if (item.fileName.startsWith('assets/')) {
              byBasename.set(item.fileName.slice('assets/'.length), item.fileName)
            }
          }
        }

        const reachable = new Set<string>()
        const queue: string[] = []
        const enqueue = (fileName: string): void => {
          if (!fileName.startsWith('assets/') || reachable.has(fileName)) return
          if (!chunks.has(fileName) && !assets.has(fileName)) return
          reachable.add(fileName)
          queue.push(fileName)
        }

        const html = String(htmlEntry.source)
        let entryScripts = 0
        let entryStyles = 0
        for (const [, ref] of html.matchAll(HTML_ASSET_REF)) {
          if (!ref) continue
          if (ref.endsWith('.js')) entryScripts++
          if (ref.endsWith('.css')) entryStyles++
          if (!chunks.has(ref) && !assets.has(ref)) {
            this.error(`${webHtmlKey} references missing asset: ${ref}`)
          }
          enqueue(ref)
        }
        if (entryScripts === 0 || entryStyles === 0) {
          this.error(
            `${webHtmlKey} is missing expected entry assets (scripts=${entryScripts}, styles=${entryStyles})`,
          )
        }

        let usesPdfjs = false
        while (queue.length > 0) {
          const current = queue.pop()!
          const chunk = chunks.get(current)
          if (chunk) {
            for (const dep of chunk.imports) enqueue(dep)
            for (const dep of chunk.dynamicImports) enqueue(dep)
            for (const css of chunk.viteMetadata?.importedCss ?? []) enqueue(css)
            for (const asset of chunk.viteMetadata?.importedAssets ?? []) enqueue(asset)
            if (chunk.code.includes('assets/pdfjs/')) usesPdfjs = true
            for (const [, base] of chunk.code.matchAll(JS_ASSET_REF)) {
              const target = base ? byBasename.get(base) : undefined
              if (target) enqueue(target)
            }
            continue
          }
          const asset = assets.get(current)
          if (asset && current.endsWith('.css')) {
            const css = String(asset.source)
            for (const [, ref] of css.matchAll(CSS_URL_REF)) {
              if (!ref || ref.startsWith('data:')) continue
              const normalized = ref.startsWith('assets/') ? ref : `assets/${ref}`
              enqueue(normalized)
            }
          }
        }

        if (usesPdfjs) {
          for (const fileName of assets.keys()) {
            if (fileName.startsWith('assets/pdfjs/')) reachable.add(fileName)
          }
        }

        const urls = [...reachable].map((fileName) => `/${fileName}`).sort()
        if (urls.length === 0) {
          this.error(`Generated empty asset manifest for ${webHtmlKey}`)
        }
        if (desktop) {
          this.emitFile({ type: 'asset', fileName: 'lite-ui.json', source: JSON.stringify(urls) })
          return
        }
        if (!urls.some((url) => url.startsWith('/assets/media-worker-'))) {
          this.error('Desktop web asset manifest is missing the media-worker script')
        }
        const leaked = [...reachable].filter((fileName) => {
          const chunk = chunks.get(fileName)
          return chunk?.isEntry === true && chunk.name !== 'web'
        })
        if (leaked.length > 0) {
          this.error(
            `Desktop web asset manifest unexpectedly exposes desktop-only entry chunks: ${leaked.join(', ')}`,
          )
        }

        this.emitFile({
          type: 'asset',
          fileName: WEB_MANIFEST_FILE,
          source: JSON.stringify(urls),
        })
      },
    },
  }
}
