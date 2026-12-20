import { describe, expect, it } from 'vitest'
import { advancingForm, playerArenaSlots, roundCell, roundName, shareLabel, stageName, stagesOf } from './bracketLayout.js'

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
