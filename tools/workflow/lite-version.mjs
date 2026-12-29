// @ts-check
import { fileURLToPath } from 'node:url'

const part = '(0|[1-9][0-9]{0,4})'
const core = new RegExp(`^${part}[.]${part}[.]${part}$`)

/** @param {string} input */
export function liteVersion(input) {
  const stable = input.replace(/-lite$/, '')
  if (core.test(stable)) return stable + '-lite'
  const beta = /^([0-9.]+)-beta\.(0|[1-9][0-9]{0,8})(?:\.lite)?$/.exec(input)
  if (beta && core.test(beta[1])) return `${beta[1]}-beta.${beta[2]}.lite`
  return null
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const version = liteVersion(process.argv[2] ?? '')
  if (!version) throw new Error('Expected X.Y.Z or X.Y.Z-beta.N with an optional Lite marker')
  console.log(version)
}
