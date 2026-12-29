// Hugeicons by export name for theme templates. In full builds every free icon is available;
// in `templatesOnly` mode (Kettu Lite) only icons referenced by built-in theme templates and
// fixtures are emitted so templates like `Archive01` stay intact without shipping ~3.5 MB of
// unused icons.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Plugin } from 'vite'

const ID = 'virtual:kettu-icon-set'
const RESOLVED = `\0${ID}`

type Shape = [tag: string, attributes: Record<string, string>]

// How nearly every line of an icon is drawn; such a path is kept as its `d` alone.
const LINE = {
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  strokeWidth: '1.5',
}

function compact([tag, { ...attributes }]: Shape): string | Shape {
  delete attributes['key']
  const { d, ...rest } = attributes
  const plain =
    tag === 'path' &&
    d !== undefined &&
    Object.keys(rest).length === Object.keys(LINE).length &&
    Object.entries(LINE).every(([name, value]) => rest[name] === value)
  return plain ? d : [tag, attributes]
}

const K_ICON_NAME_RE = /<k-icon\b[^>]*\bname="([^"]+)"/g
const QUOTED_IDENT_RE = /'([A-Z][A-Za-z0-9]+)'/g
const PLAIN_IDENT_RE = /^[A-Z][A-Za-z0-9]+$/

function collectTemplateIcons(rootDir: string): Set<string> {
  const names = new Set<string>()
  const scanDir = (dir: string): void => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        scanDir(full)
        continue
      }
      if (!entry.name.endsWith('.html')) continue
      const html = readFileSync(full, 'utf8')
      for (const [, raw] of html.matchAll(K_ICON_NAME_RE)) {
        if (!raw) continue
        if (PLAIN_IDENT_RE.test(raw)) {
          names.add(raw)
          names.add(`${raw}Icon`)
          continue
        }
        for (const [, quoted] of raw.matchAll(QUOTED_IDENT_RE)) {
          if (quoted) {
            names.add(quoted)
            names.add(`${quoted}Icon`)
          }
        }
      }
    }
  }
  scanDir(resolve(rootDir, 'src/shared/theme-components'))
  scanDir(resolve(rootDir, 'src/shared/theme-fixtures'))
  return names
}

export interface IconSetOptions {
  /** Leaves the set empty, for tests, which need no icon to be right. */
  stub?: boolean
  /** Emits only icons referenced by built-in theme templates and fixtures. */
  templatesOnly?: boolean
}

/** `stub` leaves the set empty, for tests, which need no icon to be right. */
export function iconSet(rootDir: string, options: boolean | IconSetOptions = false): Plugin {
  const stub = typeof options === 'boolean' ? options : options.stub === true
  const templatesOnly = typeof options === 'boolean' ? false : options.templatesOnly === true
  return {
    name: 'kettu:icon-set',
    resolveId(id) {
      return id === ID ? RESOLVED : null
    },
    async load(id) {
      if (id !== RESOLVED) return null
      if (stub) return 'export default {}'
      const allowed = templatesOnly ? collectTemplateIcons(rootDir) : null
      const entry = resolve(
        rootDir,
        'node_modules/@hugeicons/core-free-icons/dist/esm/index.min.js',
      )
      const all = (await import(pathToFileURL(entry).href)) as Record<string, unknown>
      // Half the names are other names for the same drawing.
      const drawings: (string | Shape)[][] = []
      const places = new Map<string, number>()
      const names: Record<string, number> = {}
      for (const [name, icon] of Object.entries(all)) {
        if (!Array.isArray(icon)) continue
        if (allowed && !allowed.has(name)) continue
        const text = JSON.stringify(icon)
        let place = places.get(text)
        if (place === undefined) {
          place = drawings.push((icon as Shape[]).map(compact)) - 1
          places.set(text, place)
        }
        names[name] = place
      }
      // Parsing JSON is several times faster than running the same data as code.
      return `const { drawings, names } = JSON.parse(${JSON.stringify(JSON.stringify({ drawings, names }))})
const line = ${JSON.stringify(LINE)}
const icons = drawings.map((shapes) => shapes.map((shape, key) =>
  typeof shape === 'string' ? ['path', { d: shape, ...line, key }] : [shape[0], { ...shape[1], key }]))
export default Object.fromEntries(Object.entries(names).map(([name, at]) => [name, icons[at]]))`
    },
  }
}
