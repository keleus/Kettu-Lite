import { describe, expect, it } from 'vitest'
import { BOARD_SECTION_IDS, computeProjectCardRowLayout, normalizeBoardSectionOrder } from './board'

describe('normalizeBoardSectionOrder', () => {
  it('places plan immediately above terminals by default', () => {
    expect(BOARD_SECTION_IDS).toEqual(['git', 'agents', 'plan', 'terminals', 'status', 'artifacts'])
    expect(normalizeBoardSectionOrder(null)).toEqual(BOARD_SECTION_IDS)
  })

  it('inserts plan directly before terminals when upgrading a persisted order', () => {
    expect(
      normalizeBoardSectionOrder(['git', 'agents', 'terminals', 'status', 'artifacts']),
    ).toEqual(['git', 'agents', 'plan', 'terminals', 'status', 'artifacts'])
    expect(
      normalizeBoardSectionOrder(['terminals', 'git', 'agents', 'status', 'artifacts']),
    ).toEqual(['plan', 'terminals', 'git', 'agents', 'status', 'artifacts'])
  })

  it('preserves a user-reordered plan position', () => {
    expect(
      normalizeBoardSectionOrder(['git', 'terminals', 'status', 'plan', 'agents', 'artifacts']),
    ).toEqual(['git', 'terminals', 'status', 'plan', 'agents', 'artifacts'])
  })
})

describe('computeProjectCardRowLayout (#5199)', () => {
  it('keeps long branch tags inline without premature 140px truncation when row width fits', () => {
    const layout = computeProjectCardRowLayout({
      rowWidth: 520,
      rowGap: 7,
      tagsGap: 6,
      markWidth: 22,
      nameNatural: 60,
      scopeWidth: 88,
      branchWidth: 240,
      endWidth: 68,
    })
    expect(layout).toEqual({ wrapTags: false, overflowPx: 0 })
  })

  it('wraps tags to a dedicated full-width line when full branch width exceeds inline space', () => {
    const layout = computeProjectCardRowLayout({
      rowWidth: 360,
      rowGap: 7,
      tagsGap: 6,
      markWidth: 22,
      nameNatural: 60,
      scopeWidth: 88,
      branchWidth: 240,
      endWidth: 68,
    })
    expect(layout).toEqual({ wrapTags: true, overflowPx: 0 })
  })

  it('computes name overflow accurately on narrow cards after wrapping tags', () => {
    const layout = computeProjectCardRowLayout({
      rowWidth: 220,
      rowGap: 7,
      tagsGap: 6,
      markWidth: 22,
      nameNatural: 160,
      scopeWidth: 88,
      branchWidth: 180,
      endWidth: 68,
    })
    // Available width for name when wrapped: 220 - 22 - 68 - 14 = 116 -> overflow 44.
    expect(layout).toEqual({ wrapTags: true, overflowPx: 44 })
  })
})
