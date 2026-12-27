import { describe, expect, it } from 'vitest'
import { bracket, fighter } from './bracketFixture.js'
import { formatCombatantHistory, formatRoomAsText, formatSeriesAsText, publicRecord } from './export.js'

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

describe('Classic draws and mergers as text', () => {
  const player = (id, name) => ({ id, name })
  const card = (id, name, ownerId, ownerName, record) => ({ id, name, bio: '', ownerId, ownerName, wins: 0, losses: 0, draws: 0, ...record })
  const toast = card('toast', 'Toast', 'ana', 'Ana', { draws: 1 }), kraken = card('kraken', 'Kraken', 'bo', 'Bo', { draws: 1 })
  const moth = card('moth', 'Moth', 'ana', 'Ana', { wins: 1 }), lamp = card('lamp', 'Lamp', 'bo', 'Bo', { wins: 1 })
  const drawn = { id: 'r1', number: 1, combatants: [toast, kraken], winner: null, draw: { combatantIds: ['toast', 'kraken'] }, drawOutcome: 'no_advance' }
  // The co-owner's combatant comes first, so the primary parent must be looked up.
  const merged = { id: 'r2', number: 2, combatants: [lamp, moth], winner: null, draw: { combatantIds: ['lamp', 'moth'] }, drawOutcome: 'all_advance',
    merge: { fromIds: ['lamp', 'moth'], fromNames: ['Lamp', 'Moth'], toId: 'mothlamp', toName: 'Mothlamp', toBio: 'Finally warm', mergeNote: 'It was love', primaryOwnerId: 'ana', primaryOwnerName: 'Ana' } }
  const game = (code, seriesIndex, rounds, combatants = {}) => ({ id: code, code, seriesId: 'S', seriesIndex, createdAt: 1, phase: 'ended',
    settings: {}, players: [player('ana', 'Ana'), player('bo', 'Bo')], combatants, currentRound: rounds.length, rounds })
  const first = game('ONE', 1, [drawn, merged], { ana: [toast, moth], bo: [kraken, lamp] })

  it('keeps how each round ended and what the table wrote', () => {
    const text = formatRoomAsText(first)
    expect(text).not.toContain('No result recorded')
    expect(text).toMatch(/=== RESULTS ===\n {2}Round 1: Toast and Kraken draw\n {2}Round 2: Lamp and Moth merge into Mothlamp\n/)
    expect(text).toMatch(/ROUND 1[\s\S]*Toast and Kraken draw\. No one advances\.[\s\S]*ROUND 2[\s\S]*became Mothlamp\.\n {4}"It was love"\n {4}"Finally warm"/)
    expect(text).toContain('Toast — 0W 0L 1D (by Ana)')
    expect(text).toContain('Moth — 1W 0L (by Ana)')
    expect(text).toContain('Merged into: Mothlamp (round 2)')
  })

  it('still says when a round has no result', () => {
    const text = formatRoomAsText(game('ONE', 1, [{ ...drawn, draw: undefined, drawOutcome: undefined }]))
    expect(text).toContain('No result recorded')
    expect(text).not.toContain('=== RESULTS ===')
  })

  it('reads the oldest draws, which name no combatants', () => {
    expect(formatRoomAsText(game('ONE', 1, [{ ...drawn, draw: true }]))).toContain('Round 1: Toast and Kraken draw')
  })

  it('counts them in a series and tells a merged form once, through its later evolution', () => {
    const evolved = { id: 'r3', number: 1, combatants: [card('mothlamp', 'Mothlamp', 'ana', 'Ana'), kraken], winner: card('mothlamp', 'Mothlamp', 'ana', 'Ana'),
      evolution: { fromId: 'mothlamp', fromName: 'Mothlamp', toId: 'sun', toName: 'The Sun' } }
    const text = formatSeriesAsText([first, game('TWO', 2, [evolved])])
    expect(text).not.toContain('No rounds completed')
    expect(text).toContain('Round 1: 🤝 Toast and Kraken draw')
    expect(text).toContain('Round 2: ⚡ Lamp and Moth merge into Mothlamp')
    expect(text).toMatch(/Moth {2}\(by Ana\)\n.*Gen 0: Moth\n.*Lamp and Moth merged in Game 1 R2 →\n.*Gen 1: Mothlamp\n.*Beat Kraken in Game 2 R1 →\n.*Gen 2: The Sun/)
    expect(text.match(/Gen \d: /g)).toHaveLength(3)
  })

  it('tells a merger of two evolved forms once, and keeps both evolutions', () => {
    const won = (id, number, winner, loser, to) => ({ id, number, combatants: [winner, loser], winner,
      evolution: { fromId: winner.id, fromName: winner.name, toId: to.id, toName: to.name } })
    const a1 = card('a1', 'A1', 'ana', 'Ana'), b1 = card('b1', 'B1', 'bo', 'Bo'), c = card('c', 'C', 'ana', 'Ana')
    const opening = game('ONE', 1, [won('r1', 1, moth, kraken, a1), won('r2', 2, lamp, toast, b1)], { ana: [moth, toast], bo: [kraken, lamp] })
    // Bo's form is listed first, and Ana is the primary owner.
    const merging = { id: 'r3', number: 1, combatants: [b1, a1], winner: null, draw: { combatantIds: ['b1', 'a1'] }, drawOutcome: 'all_advance',
      merge: { fromIds: ['b1', 'a1'], fromNames: ['B1', 'A1'], toId: 'c', toName: 'C', primaryOwnerId: 'ana', primaryOwnerName: 'Ana' } }
    const later = game('THREE', 3, [won('r4', 1, c, kraken, card('c2', 'C2', 'ana', 'Ana'))])
    const lineage = formatSeriesAsText([opening, game('TWO', 2, [merging]), later]).split('COMBATANT LINEAGE')[1]
    expect(lineage).toMatch(/Moth {2}\(by Ana\)\n.*Gen 0: Moth\n.*Beat Kraken in Game 1 R1 →\n.*Gen 1: A1\n.*B1 and A1 merged in Game 2 R1 →\n.*Gen 2: C\n.*Beat Kraken in Game 3 R1 →\n.*Gen 3: C2/)
    expect(lineage).toMatch(/Lamp {2}\(by Bo\)\n.*Gen 0: Lamp\n.*Beat Toast in Game 1 R2 →\n.*Gen 1: B1\n/)
    expect(lineage.match(/Gen \d: C\n/g)).toHaveLength(1)
    expect(lineage.match(/Gen \d: C2/g)).toHaveLength(1)
    expect(lineage.match(/merged in/g)).toHaveLength(1)
  })

  it('keeps a later evolution of the parent that a merger did not carry on', () => {
    const won = (id, number, winner, loser, to) => ({ id, number, combatants: [winner, loser], winner,
      evolution: { fromId: winner.id, fromName: winner.name, toId: to.id, toName: to.name } })
    const form = card('mothlamp', 'Mothlamp', 'ana', 'Ana')
    const second = game('TWO', 2, [won('r3', 1, lamp, toast, card('lamp2', 'Lamp II', 'bo', 'Bo')), won('r4', 2, form, kraken, card('sun', 'The Sun', 'ana', 'Ana'))])
    const lineage = formatSeriesAsText([game('ONE', 1, [{ ...merged, number: 1 }], { ana: [moth], bo: [lamp] }), second]).split('COMBATANT LINEAGE')[1]
    expect(lineage).toMatch(/Moth {2}\(by Ana\)\n.*Gen 0: Moth\n.*Lamp and Moth merged in Game 1 R1 →\n.*Gen 1: Mothlamp\n.*Beat Kraken in Game 2 R2 →\n.*Gen 2: The Sun/)
    expect(lineage).toMatch(/Lamp {2}\(by Bo\)\n.*Gen 0: Lamp\n.*Beat Toast in Game 2 R1 →\n.*Gen 1: Lamp II\n/)
    expect(lineage.match(/Gen \d: Mothlamp/g)).toHaveLength(1)
    expect(lineage.match(/Gen \d: The Sun/g)).toHaveLength(1)
  })

  it('puts each form under the form it came from when the primary parent returns', () => {
    const won = (id, number, winner, loser, to) => ({ id, number, combatants: [winner, loser], winner,
      evolution: { fromId: winner.id, fromName: winner.name, toId: to.id, toName: to.name } })
    const form = card('mothlamp', 'Mothlamp', 'ana', 'Ana')
    const second = game('TWO', 2, [won('r3', 1, moth, toast, card('moth2', 'Moth II', 'ana', 'Ana')), won('r4', 2, form, kraken, card('sun', 'The Sun', 'ana', 'Ana'))])
    const lineage = formatSeriesAsText([game('ONE', 1, [{ ...merged, number: 1 }], { ana: [moth], bo: [lamp] }), second]).split('COMBATANT LINEAGE')[1]
    expect(lineage).toContain([
      '  Moth  (by Ana)',
      '    Gen 0: Moth',
      '        ⚡ Lamp and Moth merged in Game 1 R1 →',
      '      Gen 1: Mothlamp',
      '          ⚡ Beat Kraken in Game 2 R2 →',
      '        Gen 2: The Sun',
      '        ⚡ Beat Toast in Game 2 R1 →',
      '      Gen 1: Moth II',
    ].join('\n'))
    expect(lineage.match(/Gen \d: /g)).toHaveLength(4)
  })

  it('says who merged into a form, and counts its draws', () => {
    const form = { id: 'mothlamp', name: 'Mothlamp', owner_name: 'Ana', wins: 1, losses: 0, draws: 2,
      lineage: { generation: 1, bornFrom: { type: 'merge', parentNames: ['Lamp', 'Moth'], opponentName: null, gameCode: 'ONE', roundNumber: 2 } } }
    const text = formatCombatantHistory(form, [{ id: 'moth', name: 'Moth' }, form])
    expect(text).toContain('⚡ Lamp and Moth merged in ONE R2 →')
    expect(text).not.toContain('Beat opponent')
    expect(text).toContain('1W 0L 2D  ·  3 rounds')
  })
})
