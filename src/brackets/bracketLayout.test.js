import { describe, expect, it } from 'vitest'
import { advancingForm, bracketVoting, leaders, nextReveal, nextRound, openingBracket, openingSteps, playerArenaSlots, revealRest, roundCell, roundName, shareLabel, stageName, stagesOf } from './bracketLayout.js'

const all = size => Array.from({ length: Math.log2(size) }, (_, stage) =>
  Array.from({ length: size / 2 ** (stage + 1) }, (_, slot) => ({ stage, slot }))).flat()

describe('stage names', () => {
  it('names each stage by who is left', () => {
    expect([0, 1, 2, 3].map(i => stageName(i, 16))).toEqual(['Opening stage', 'Quarterfinals', 'Semifinals', 'Final'])
    expect([0, 1, 2, 3, 4].map(i => stageName(i, 32))).toEqual(['Opening stage', 'Last 16', 'Quarterfinals', 'Semifinals', 'Final'])
    expect([0, 1].map(i => stageName(i, 4))).toEqual(['Semifinals', 'Final'])
  })
  it('names one round', () => {
    expect(roundName({ stage: 0, slot: 2 }, 16)).toBe('Opening round 3')
    expect(roundName({ stage: 1, slot: 0 }, 32)).toBe('Last 16, round 1')
    expect(roundName({ stage: 1, slot: 0 }, 4)).toBe('Final')
  })
})

describe('roundCell', () => {
  it.each([4, 8, 16, 32])('fills each column of a field of %i without overlap', size => {
    const used = new Set()
    for (const round of all(size)) {
      const { column, row, span } = roundCell(round, size)
      for (let i = row; i < row + span; i++) {
        const key = column + ':' + i
        expect(used.has(key)).toBe(false)
        used.add(key)
      }
    }
    expect(used.size).toBe((2 * Math.log2(size) - 1) * size / 4)
  })
  it('centers a round between the two that feed it', () => {
    const next = roundCell({ stage: 1, slot: 3 }, 16)
    const feeders = [6, 7].map(slot => roundCell({ stage: 0, slot }, 16))
    expect(feeders.map(f => f.row)).toEqual([next.row, next.row + 1])
    expect(feeders.every(f => f.side === 'right' && f.column === next.column + 1)).toBe(true)
  })
})

describe('assignments', () => {
  it('describes an even and an uneven share', () => {
    expect(shareLabel(16, 6, 'combatant')).toBe('2 or 3 combatants')
    expect(shareLabel(8, 8, 'arena')).toBe('1 arena')
    expect(shareLabel(4, 6, 'combatant')).toBe('0 or 1 combatant')
    expect(shareLabel(0, 6, 'arena')).toBe('no arenas')
  })
  it('counts only the arenas players supply', () => {
    const settings = { arenaCount: 8, playerArenaCount: 3 }
    expect(['players', 'playlist', 'mixed'].map(arenaSource => playerArenaSlots({ ...settings, arenaSource }))).toEqual([8, 0, 3])
  })
})

it('keeps empty stages in play order', () => {
  expect(stagesOf([{ stage: 0, slot: 1 }, { stage: 0, slot: 0 }], 8).map(s => [s.name, s.rounds.map(r => r.slot)]))
    .toEqual([['Quarterfinals', [0, 1]], ['Semifinals', []], ['Final', []]])
})

it('advances the new form, not the one that fought', () => {
  const winner = { id: 'a', name: 'Steve' }
  expect(advancingForm({ winner })).toBe(winner)
  expect(advancingForm({ winner, evolution: { toId: 'b', toName: 'Steve with an Eye Patch' } }).id).toBe('b')
  expect(advancingForm({ draw: {} })).toBe(null)
})

describe('opening ceremony', () => {
  const settings = { fieldSize: 4, arenaCount: 2, revealField: 'announce', hideArenaPool: false }
  it('walks every reveal once and ends on the bracket', () => {
    const seen = []
    for (let at = { step: 'combatants', index: 1 }; at; at = nextReveal(at, settings)) seen.push(at.step + at.index)
    expect(seen).toEqual(['combatants1', 'combatants2', 'combatants3', 'combatants4', 'arenas1', 'arenas2', 'bracket1'])
  })
  it('leaves out what the table keeps hidden', () => {
    expect(openingSteps({ ...settings, revealField: 'meet' })).toEqual(['arenas', 'bracket'])
    expect(openingSteps({ ...settings, revealField: 'meet', hideArenaPool: true })).toEqual(['bracket'])
  })
  it('offers the rest only when it saves a step', () => {
    expect(revealRest({ step: 'combatants', index: 1 }, settings)).toEqual({ step: 'combatants', index: 4 })
    expect(revealRest({ step: 'combatants', index: 3 }, settings)).toBe(null)
  })
  it('replays the draw without its results', () => {
    const [first, final] = openingBracket([
      { id: 'a', stage: 0, slot: 0, entrants: [{ combatantId: 'x' }], combatants: [{ id: 'x' }], winner: { id: 'x' } },
      { id: 'b', stage: 1, slot: 0, entrants: [{ combatantId: 'x' }], combatants: [{ id: 'x' }], winner: { id: 'x' } },
    ])
    expect(first.winner).toBeUndefined()
    expect(final.entrants).toEqual([{ state: 'pending' }])
    expect(JSON.stringify(final)).not.toContain('x')
  })
})

describe('at the table', () => {
  const players = [{ id: 'a', name: 'Ann' }, { id: 'b', name: 'Bot', isBot: true }, { id: 'c', name: 'Cy', left: true }]
  it('counts bots but not a seat that left', () => {
    expect(bracketVoting({ picks: { b: 'x' } }, players)).toMatchObject({ picked: 1, total: 2, hidden: false, pickers: { x: ['Bot'] }, votes: { x: 1 } })
  })
  it('shows only a count while votes are blind', () => {
    expect(bracketVoting({ pickedCount: 1 }, players)).toEqual({ picked: 1, total: 2, hidden: true, pickers: {}, pickedIds: [], votes: {} })
  })
  it('names everyone level at the top', () => {
    expect(leaders({ x: 2, y: 2 })).toEqual(['x', 'y'])
    expect(leaders({})).toEqual([])
  })
  it('returns to a round under repair before going on', () => {
    expect(nextRound([{ number: 1, winner: {} }, { number: 2, winner: {}, status: 'affected' }, { number: 3 }]).number).toBe(2)
    expect(nextRound([{ number: 1, winner: {} }])).toBe(null)
  })
})
