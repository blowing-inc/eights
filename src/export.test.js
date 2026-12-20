import { describe, expect, it } from 'vitest'
import { bracket, fighter } from './bracketFixture.js'
import { formatRoomAsText, publicRecord } from './export.js'

describe('a bracket as a file', () => {
  it('drops what only this viewer may know', () => {
    const room = bracket({}, { phase: 'ended', endedReason: 'early' })
    expect(publicRecord({ ...room, you: { writing: [] }, draft: { review: [], mine: [] }, repair: null, actingHost: 'x' })).toEqual(room)
  })
})

describe('a bracket as text', () => {
  it('follows the stages, the changes and the awards', () => {
    const room = bracket({ winner: fighter('a2'), arena: { name: 'The Moon' }, picks: { ana: 'cd' }, chat: [{ playerName: 'Ana', text: 'Robbed' }] }, {
      players: [{ id: 'ana', name: 'Ana' }],
      championship: { publishedAt: 1, awards: [{ type: 'champion', recipients: [{ name: 'A2' }] }, { type: 'favorite_arena', recipients: [] }] },
    })
    const text = formatRoomAsText(room)
    expect(text).toMatch(/SEMIFINALS[\s\S]*C and D merge into CD[\s\S]*FINAL[\s\S]*The Moon[\s\S]*Ana → CD[\s\S]*Ana: Robbed[\s\S]*Champion: A2/)
    expect(text).not.toContain('Favorite Arena')
  })
  it('keeps a corrected version and holds awards back until publication', () => {
    const room = bracket({ winner: fighter('a2'), superseded: [{ combatants: [fighter('b'), fighter('cd')], winner: fighter('b') }] },
      { phase: 'review', championship: { awards: [{ type: 'champion', recipients: [{ name: 'A2' }] }] } })
    const text = formatRoomAsText(room)
    expect(text).toContain('Earlier version, since corrected:')
    expect(text).not.toContain('AWARDS')
  })
})
