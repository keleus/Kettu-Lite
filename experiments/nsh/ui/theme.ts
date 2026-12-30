import { colorScheme } from 'nsh'
import { colors } from './generated/palette'
export { radius, size } from './generated/palette'
export type Token = keyof typeof colors
export function ink(name: Token): string {
  return colors[name][colorScheme() === 'dark' ? 1 : 0]
}
