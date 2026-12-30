import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { URL } from 'node:url'

// Material Icon Theme, https://github.com/material-extensions/vscode-material-icon-theme
// Retain the desktop resolver, packaging just the icons used by common source file types.
export async function fileIcons(root, data, worker) {
  const base = new URL('node_modules/material-icon-theme/', root)
  const source = JSON.parse(await readFile(new URL('dist/material-icons.json', base), 'utf8'))
  const keep = new Set([source.file])
  function select(map, names) {
    const picked = {}
    for (const key of names.split(' ')) {
      const id = map?.[key]
      if (id) {
        keep.add(id)
        picked[key] = id
      }
    }
    return picked
  }
  function subset(theme) {
    return {
      fileNames: select(
        theme.fileNames,
        'package.json tsconfig.json cargo.toml go.mod makefile dockerfile readme.md',
      ),
      fileExtensions: select(
        theme.fileExtensions,
        'ts tsx js jsx mjs cjs mts d.ts test.ts test.tsx spec.ts test.js test.jsx spec.js vue css html md py go rs swift c cpp h sh java kt json jsonc toml yaml yml sql txt',
      ),
    }
  }
  const manifest = {
    file: source.file,
    folder: source.file,
    folderExpanded: source.file,
    folderNames: {},
    folderNamesExpanded: {},
    ...subset(source),
    light: subset(source.light),
  }
  for (const id of keep) {
    const file = source.iconDefinitions[id]?.iconPath.split('/').at(-1)
    if (!file || !/^[\w.-]+\.svg$/.test(file) || !/^[\w-]+$/.test(id))
      throw Error('Review file icon ' + id)
    await copyFile(new URL('icons/' + file, base), new URL('icons/file-' + id + '.svg', worker))
  }
  await copyFile(new URL('src/shared/file-icons.ts', root), new URL('file-icons.ts', data))
  await writeFile(
    new URL('file-manifest.ts', data),
    "import {iconId, indexManifest} from './file-icons'\n" +
      'const manifest = indexManifest(' +
      JSON.stringify(manifest) +
      ')\n' +
      'const icons = new Set(' +
      JSON.stringify([...keep]) +
      ')\n' +
      'export function fileAsset(path:string,light:boolean) {\n' +
      "  const id=iconId(manifest,path,'file',{light})\n" +
      "  return 'asset:/worker/icons/file-'+(icons.has(id)?id:manifest.file)+'.svg'\n}\n",
  )
}
