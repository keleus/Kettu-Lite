// Trims Shiki's bundled languages, themes, and unused Oniguruma WASM engine for Kettu Lite.
// Intercepts `shiki`, `shiki/langs`, `shiki/themes`, `shiki/wasm`, and `shiki/engine/oniguruma`
// so both Kettu's own highlighters and `@pierre/diffs` share one curated set without bundling
// 160+ rarely used grammars, 40+ themes, or the WASM engine (Kettu uses the JS RegExp engine).
// Dropped language ids remain present in `bundledLanguages` via a lightweight plain-text grammar
// fallback so `@pierre/diffs`'s `resolveLanguage()` degrades to plain text instead of throwing.

import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import type { Plugin } from 'vite'

const VIRTUAL_INDEX = '\0kettu:shiki-index'
const VIRTUAL_LANGS = '\0kettu:shiki-langs'
const VIRTUAL_THEMES = '\0kettu:shiki-themes'
const VIRTUAL_WASM = '\0kettu:shiki-wasm'
const VIRTUAL_ONIG = '\0kettu:shiki-oniguruma'

const CURATED_LANGUAGES = new Set([
  // Web & frontend
  'javascript',
  'typescript',
  'jsx',
  'tsx',
  'html',
  'css',
  'scss',
  'less',
  'xml',
  'vue',
  'svelte',
  'astro',
  'angular-ts',
  'angular-html',
  // Data, config & docs
  'json',
  'jsonc',
  'json5',
  'yaml',
  'toml',
  'ini',
  'dotenv',
  'csv',
  'markdown',
  'mdx',
  'latex',
  'mermaid',
  // General-purpose & systems
  'python',
  'go',
  'rust',
  'c',
  'cpp',
  'csharp',
  'objective-c',
  'objective-cpp',
  'swift',
  'java',
  'kotlin',
  'scala',
  'groovy',
  'ruby',
  'php',
  'perl',
  'lua',
  'dart',
  'zig',
  'elixir',
  'haskell',
  'r',
  'clojure',
  'scheme',
  // Query, schema & API
  'sql',
  'plsql',
  'graphql',
  'prisma',
  'proto',
  // Shell & DevOps
  'shellscript',
  'shellsession',
  'powershell',
  'bat',
  'fish',
  'docker',
  'make',
  'cmake',
  'nginx',
  'terraform',
  'hcl',
  'nix',
  // Diagnostics, diffs & low-level
  'diff',
  'git-commit',
  'git-rebase',
  'regexp',
  'http',
  'log',
  'wasm',
  'glsl',
  'asm',
  'llvm',
])

const CURATED_THEMES = new Set([
  'github-light',
  'github-dark',
  'github-light-default',
  'github-dark-default',
  'github-light-high-contrast',
  'github-dark-high-contrast',
  'tokyo-night',
  'rose-pine',
  'rose-pine-dawn',
  'rose-pine-moon',
  'catppuccin-latte',
  'catppuccin-mocha',
  'one-light',
  'one-dark-pro',
  'vitesse-light',
  'vitesse-dark',
  'dracula',
  'nord',
  'solarized-light',
  'solarized-dark',
  'min-light',
  'min-dark',
])

interface LangMeta {
  id: string
  name: string
  aliases?: string[]
  import: () => Promise<{
    default: { embeddedLangs?: string[] } | { embeddedLangs?: string[] }[]
  }>
}

interface ThemeMeta {
  id: string
  displayName: string
  type: 'light' | 'dark'
}

interface ResolvedShikiData {
  corePath: string
  jsEnginePath: string
  langsCode: string
  themesCode: string
}

async function loadShikiData(): Promise<ResolvedShikiData> {
  const rootRequire = createRequire(import.meta.url)
  const shikiPkg = rootRequire.resolve('shiki/package.json')
  const shikiRequire = createRequire(shikiPkg)
  const shikiEntry = rootRequire.resolve('shiki')
  const corePath = shikiRequire.resolve('@shikijs/core')
  const jsEnginePath = shikiRequire.resolve('@shikijs/engine-javascript')

  const shikiMod = (await import(pathToFileURL(shikiEntry).href)) as {
    bundledLanguagesInfo: LangMeta[]
    bundledThemesInfo: ThemeMeta[]
  }

  // Pull in any embedded languages referenced by the curated grammars so compound languages
  // (Vue, Svelte, Astro, MDX, HTML, Markdown, LaTeX) never miss a required sub-grammar.
  const langById = new Map(shikiMod.bundledLanguagesInfo.map((info) => [info.id, info]))
  const keptLangIds = new Set<string>()
  const queue: string[] = []
  for (const id of CURATED_LANGUAGES) {
    if (langById.has(id)) {
      keptLangIds.add(id)
      queue.push(id)
    }
  }
  while (queue.length > 0) {
    const id = queue.pop()!
    const meta = langById.get(id)
    if (!meta) continue
    const loaded = await meta.import()
    const regs = Array.isArray(loaded.default) ? loaded.default : [loaded.default]
    for (const reg of regs) {
      for (const embedded of reg.embeddedLangs ?? []) {
        if (langById.has(embedded) && !keptLangIds.has(embedded)) {
          keptLangIds.add(embedded)
          queue.push(embedded)
        }
      }
    }
  }

  const keptLangs = shikiMod.bundledLanguagesInfo.filter((info) => keptLangIds.has(info.id))
  const droppedLangs = shikiMod.bundledLanguagesInfo.filter((info) => !keptLangIds.has(info.id))
  const langInfoLines: string[] = []
  const langBaseEntries: string[] = []
  const langAliasEntries: string[] = []
  for (const info of keptLangs) {
    const modPath = shikiRequire.resolve(`@shikijs/langs/${info.id}`)
    const importExpr = `() => import(${JSON.stringify(modPath)})`
    const metaObj: Record<string, unknown> = { id: info.id, name: info.name }
    if (info.aliases && info.aliases.length > 0) metaObj.aliases = info.aliases
    langInfoLines.push(`  { ...${JSON.stringify(metaObj)}, import: ${importExpr} }`)
    langBaseEntries.push(`  ${JSON.stringify(info.id)}: ${importExpr}`)
    for (const alias of info.aliases ?? []) {
      langAliasEntries.push(`  ${JSON.stringify(alias)}: ${importExpr}`)
    }
  }
  // Keep dropped Shiki ids resolvable to a minimal empty grammar so `@pierre/diffs`
  // falls back to plain text instead of rejecting diff highlight jobs.
  for (const info of droppedLangs) {
    const fallbackExpr = `plainLang(${JSON.stringify(info.id)})`
    langBaseEntries.push(`  ${JSON.stringify(info.id)}: ${fallbackExpr}`)
    for (const alias of info.aliases ?? []) {
      langAliasEntries.push(`  ${JSON.stringify(alias)}: ${fallbackExpr}`)
    }
  }

  const langsCode = [
    `const plainLang = (id) => () => Promise.resolve({ default: [{ name: id, scopeName: 'text.' + id, patterns: [], repository: {} }] })`,
    `export const bundledLanguagesInfo = [\n${langInfoLines.join(',\n')}\n]`,
    `export const bundledLanguagesBase = {\n${langBaseEntries.join(',\n')}\n}`,
    `export const bundledLanguagesAlias = {\n${langAliasEntries.join(',\n')}\n}`,
    `export const bundledLanguages = { ...bundledLanguagesBase, ...bundledLanguagesAlias }`,
  ].join('\n')

  const keptThemes = shikiMod.bundledThemesInfo.filter((info) => CURATED_THEMES.has(info.id))
  const themeInfoLines: string[] = []
  const themeMapEntries: string[] = []
  for (const info of keptThemes) {
    const modPath = shikiRequire.resolve(`@shikijs/themes/${info.id}`)
    const importExpr = `() => import(${JSON.stringify(modPath)})`
    themeInfoLines.push(
      `  { id: ${JSON.stringify(info.id)}, displayName: ${JSON.stringify(info.displayName)}, type: ${JSON.stringify(info.type)}, import: ${importExpr} }`,
    )
    themeMapEntries.push(`  ${JSON.stringify(info.id)}: ${importExpr}`)
  }

  const themesCode = [
    `export const bundledThemesInfo = [\n${themeInfoLines.join(',\n')}\n]`,
    `export const bundledThemes = {\n${themeMapEntries.join(',\n')}\n}`,
  ].join('\n')

  return { corePath, jsEnginePath, langsCode, themesCode }
}

export function shikiSubset(): Plugin {
  let cached: Promise<ResolvedShikiData> | null = null
  const getData = (): Promise<ResolvedShikiData> => (cached ??= loadShikiData())

  return {
    name: 'kettu:shiki-subset',
    enforce: 'pre',
    resolveId(source) {
      if (source === 'shiki' || source === VIRTUAL_INDEX) return VIRTUAL_INDEX
      if (source === 'shiki/langs' || source === VIRTUAL_LANGS) return VIRTUAL_LANGS
      if (source === 'shiki/themes' || source === VIRTUAL_THEMES) return VIRTUAL_THEMES
      if (source === 'shiki/wasm' || source === VIRTUAL_WASM) return VIRTUAL_WASM
      if (source === 'shiki/engine/oniguruma' || source === VIRTUAL_ONIG) return VIRTUAL_ONIG
      return null
    },
    async load(id) {
      if (id === VIRTUAL_WASM) {
        return 'export default null'
      }
      if (id === VIRTUAL_ONIG) {
        return `export function createOnigurumaEngine() { throw new Error('Oniguruma WASM engine is omitted in Kettu Lite; use the JavaScript engine.') }
export function loadWasm() { return Promise.resolve() }`
      }
      if (id === VIRTUAL_LANGS) {
        return (await getData()).langsCode
      }
      if (id === VIRTUAL_THEMES) {
        return (await getData()).themesCode
      }
      if (id === VIRTUAL_INDEX) {
        const { corePath, jsEnginePath } = await getData()
        return `export * from ${JSON.stringify(corePath)}
export { createJavaScriptRegexEngine, defaultJavaScriptRegexConstructor } from ${JSON.stringify(jsEnginePath)}
export { bundledLanguages, bundledLanguagesAlias, bundledLanguagesBase, bundledLanguagesInfo } from 'shiki/langs'
export { bundledThemes, bundledThemesInfo } from 'shiki/themes'
export { createOnigurumaEngine, loadWasm } from 'shiki/engine/oniguruma'
import { createBundledHighlighter, createSingletonShorthands, guessEmbeddedLanguages } from ${JSON.stringify(corePath)}
import { createJavaScriptRegexEngine } from ${JSON.stringify(jsEnginePath)}
import { bundledLanguages } from 'shiki/langs'
import { bundledThemes } from 'shiki/themes'
export const createHighlighter = /* @__PURE__ */ createBundledHighlighter({
  langs: bundledLanguages,
  themes: bundledThemes,
  engine: () => createJavaScriptRegexEngine(),
})
export const {
  codeToHtml,
  codeToHast,
  codeToTokens,
  codeToTokensBase,
  codeToTokensWithThemes,
  getSingletonHighlighter,
  getLastGrammarState,
} = /* @__PURE__ */ createSingletonShorthands(createHighlighter, { guessEmbeddedLanguages })`
      }
      return null
    },
  }
}
