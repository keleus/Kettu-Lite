// @ts-check
// Stage the desktop web client into `out/desktop-web` so electron-builder packs it as `out/web`
// while sharing every JS/CSS/media asset with `out/renderer/assets/` via `shared-assets.json`.
// The standalone `out/web` build remains self-contained for the daemon.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export default function desktopWeb() {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  const out = path.join(root, 'out')
  const renderer = path.join(out, 'renderer')
  const staged = path.join(out, 'desktop-web')
  const htmlPath = path.join(renderer, 'web', 'index.html')
  const manifestPath = path.join(renderer, 'web-assets.json')

  if (!existsSync(htmlPath) || !existsSync(manifestPath)) {
    throw new Error(
      'Missing unified desktop web build outputs (out/renderer/web/index.html or web-assets.json). Run pnpm build first.',
    )
  }

  rmSync(staged, { recursive: true, force: true })
  mkdirSync(staged, { recursive: true })

  // The web client is served at `/`, while `out/renderer/web/index.html` uses relative `../assets/`
  // paths from the nested HTML output. Rewrite them to absolute `/assets/` so deep routes work.
  const html = readFileSync(htmlPath, 'utf8').replaceAll('../assets/', '/assets/')
  writeFileSync(path.join(staged, 'index.html'), html)

  // Static web PWA assets (`manifest.webmanifest`, `icons/*`).
  const publicDir = path.join(root, 'src', 'renderer', 'web', 'public')
  if (existsSync(publicDir)) {
    cpSync(publicDir, staged, { recursive: true })
  }

  // Third-party notices for the web client.
  const webNotices = path.join(out, 'web', 'third-party-notices.txt')
  const appNotices = path.join(out, 'third-party-notices.txt')
  if (existsSync(webNotices)) {
    cpSync(webNotices, path.join(staged, 'third-party-notices.txt'))
  } else if (existsSync(appNotices)) {
    cpSync(appNotices, path.join(staged, 'third-party-notices.txt'))
  }

  // Manifest consumed by `src/remote-host/web.ts` to expose only web-reachable renderer assets.
  cpSync(manifestPath, path.join(staged, 'shared-assets.json'))
}
