import { describe, expect, it } from 'vitest'
import { civilWars, matchupColumns, portraitTreatment, sprungTrap, votingStatus } from './matchup.js'

describe('matchupColumns', () => {
  it.each([
    [1, 1, 1], [2, 2, 2], [3, 1, 3], [4, 2, 2], [5, 2, 3], [6, 2, 3], [7, 2, 3], [12, 2, 3],
  ])('%i combatants use %i phone columns and %i wide columns', (count, phone, wide) => {
    expect(matchupColumns(count)).toEqual({ phone, wide })
  })
})

describe('portraitTreatment', () => {
  const image = { src: 'a.png' }
  it('leads with names when nobody has a portrait', () => {
    expect(portraitTreatment([null, null])).toBe('none')
    expect(portraitTreatment([])).toBe('none')
  })
  it('marks only the illustrated ones when some have a portrait', () => expect(portraitTreatment([image, null, image])).toBe('some'))
  it('shows thumbnails once the last portrait arrives, and goes back when one is removed', () => {
    expect(portraitTreatment([image, image])).toBe('all')
    expect(portraitTreatment([image, undefined])).toBe('some')
  })
})

describe('votingStatus', () => {
  const players = [{ id: 'a', name: 'Robin' }, { id: 'b', name: 'Sage' }, { id: 'bot', name: 'Bot', isBot: true }]

  it('counts human players only', () => {
    expect(votingStatus({ picks: { a: 'x', bot: 'x' } }, players)).toEqual({
      picked: 1, total: 2, hidden: false, pickers: { x: ['Robin'] }, pickedIds: ['a'],
    })
  })
  it('reveals only the count while a blind vote is open', () => {
    expect(votingStatus({ picks: { a: 'x' } }, players, { blindVoting: true })).toEqual({
      picked: 1, total: 2, hidden: true, pickers: {}, pickedIds: [],
    })
  })
  it('reveals a blind vote once every human player has picked', () => {
    const status = votingStatus({ picks: { a: 'x', b: 'x' } }, players, { blindVoting: true })
    expect(status.hidden).toBe(false)
    expect(status.pickers).toEqual({ x: ['Robin', 'Sage'] })
  })
  it('ignores picks from players who left', () => {
    expect(votingStatus({ picks: { gone: 'x' } }, players).picked).toBe(0)
  })
  it('handles a round without picks', () => expect(votingStatus({}, players).pickers).toEqual({}))
})

describe('sprungTrap', () => {
  const moss = { id: 'm', name: 'Moss', ownerId: 'b' }
  const net = { id: 'n', name: 'Net', ownerId: 'a', trapTarget: { targetId: 'm', targetOwnerName: 'Old Sage' } }
  const players = [{ id: 'a', name: 'Robin' }, { id: 'b', name: 'Sage' }]

  it('names both sides', () => {
    expect(sprungTrap({ combatants: [moss, net] }, players)).toEqual({
      trapperPlayer: 'Robin', trapperCombatant: 'Net', targetPlayer: 'Sage', targetCombatant: 'Moss',
    })
  })
  it('stays quiet when the target is elsewhere, so a hidden trap is not revealed', () => {
    expect(sprungTrap({ combatants: [net] }, players)).toBeNull()
    expect(sprungTrap({ combatants: [moss] }, players)).toBeNull()
  })
  it('falls back to recorded names for players who left', () => {
    expect(sprungTrap({ combatants: [moss, { ...net, ownerName: 'Old Robin' }] }, [])).toMatchObject({
      trapperPlayer: 'Old Robin', targetPlayer: 'Old Sage',
    })
    expect(sprungTrap({ combatants: [moss, { ...net, trapTarget: { targetId: 'm' } }] }, [])).toMatchObject({
      trapperPlayer: '?', targetPlayer: '?',
    })
  })
})

describe('civilWars', () => {
  it('names groups with two or more members present', () => {
    const clowns = { id: 'g1', name: 'Clown School' }, cryptids = { id: 'g2', name: 'Local Cryptids' }
    expect(civilWars([{ id: 'a' }, { id: 'b' }, { id: 'c' }], { a: [clowns, cryptids], b: [clowns] })).toEqual(['Clown School'])
  })
})
