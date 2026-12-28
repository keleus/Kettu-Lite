import { MAX_SESSION_ORDER } from '@shared/agent-host'

export function normalizeBoundedOrder(order: readonly string[], max: number): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of order) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= max) break
  }
  return out
}

export function normalizeOrder(order: readonly string[]): string[] {
  return normalizeBoundedOrder(order, MAX_SESSION_ORDER)
}

export function sameOrder(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  const listA = a ?? []
  const listB = b ?? []
  if (listA.length !== listB.length) return false
  for (let i = 0; i < listA.length; i++) {
    if (listA[i] !== listB[i]) return false
  }
  return true
}
