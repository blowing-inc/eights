import { describe, expect, it } from 'vitest'
import { civilWars, combatantResult, coverflowOrder, coverflowPlace, matchupColumns, matchupDepth, mergedCombatant, portraitTreatment, sprungTrap, tiedCombatants, votingStatus } from './matchup.js'

describe('matchupColumns', () => {
  it.each([
    [1, 1, 1], [2, 2, 2], [3, 1, 3], [4, 2, 2], [5, 2, 3], [6, 2, 3], [7, 2, 3], [12, 2, 3],
  ])('%i combatants use %i phone columns and %i wide columns', (count, phone, wide) => {
    expect(matchupColumns(count)).toEqual({ phone, wide })
  })
})

describe('where a resolved round puts its cards', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(id => ({ id }))
  const all = [a, b, c, d]
  it('keeps a live round, or one nobody lost, on one level', () => {
    expect(matchupDepth(all, null)).toEqual([{ combatants: all }])
    expect(matchupDepth(all, { combatants: all })).toEqual([{ combatants: all }])
    expect(matchupDepth(all, { combatants: all, draw: true })).toEqual([{ combatants: all }])
  })
  it('brings whoever won or tied forward, in round order', () => {
    expect(matchupDepth(all, { combatants: all, winner: c })).toEqual([{ depth: 'front', combatants: [c] }, { depth: 'back', combatants: [a, b, d] }])
    expect(matchupDepth(all, { combatants: all, draw: { combatantIds: ['b', 'd'] } })[0].combatants).toEqual([b, d])
  })
  it('puts who a merger made first, then its parents, then anyone left out', () => {
    const merge = { fromIds: ['a', 'c'], toId: 'm', toName: 'Wildfire', toBio: 'Oops.', primaryOwnerId: 'p1', primaryOwnerName: 'Robin', coOwnerNames: ['Sage'] }
    const made = { id: 'm', name: 'Wildfire', bio: 'Oops.', ownerId: 'p1', ownerName: 'Robin', coOwnerNames: ['Sage'] }
    const tied = { combatants: all, draw: { combatantIds: ['a', 'c'] }, merge }
    expect(mergedCombatant(tied)).toEqual(made)
    expect(matchupDepth(all, tied)).toEqual([{ depth: 'merged', combatants: [made] }, { depth: 'parents', combatants: [a, c] }, { depth: 'back', combatants: [b, d] }])
    expect(matchupDepth([a, c], { ...tied, combatants: [a, c] }).map(row => row.depth)).toEqual(['merged', 'parents'])
    expect(combatantResult(tied, 'm')).toEqual({ tone: 'win', label: '⚡ New form' })
    expect(mergedCombatant({ ...tied, merge: { ...merge, coOwnerNames: undefined } }).coOwnerNames).toEqual([])
  })
  it('names each co-owner of a merger once, and keeps two players who share a name', () => {
    const owners = (coOwnerIds, coOwnerNames) => mergedCombatant({ merge: { toId: 'm', primaryOwnerId: 'p1', coOwnerIds, coOwnerNames } }).coOwnerNames
    expect(owners(['p1'], ['Ana'])).toEqual([])
    expect(owners(['p2', 'p1', 'p2', 'p3'], ['Sage', 'Ana', 'Sage', 'Sage'])).toEqual(['Sage', 'Sage'])
    expect(owners(undefined, ['Sage'])).toEqual(['Sage'])
  })
  it('has no merged card without a merger, or in an early record that never named one', () => {
    expect(mergedCombatant(null)).toBeNull()
    expect(mergedCombatant({ mergePending: { fromIds: ['a'] } })).toBeNull()
    const early = { combatants: all, draw: { combatantIds: ['a', 'c'] }, merge: { toName: 'Wildfire' } }
    expect(mergedCombatant(early)).toBeNull()
    expect(matchupDepth(all, early).map(row => row.depth)).toEqual(['front', 'back'])
  })
  it('stands the winner in the middle', () => {
    expect(coverflowOrder(all, 'a')).toEqual([b, a, c, d])
    expect(coverflowOrder([a, b], 'b')).toEqual([b, a])
    expect(coverflowOrder([a, b, c], 'c')).toEqual([a, c, b])
  })
  it('turns a card fully away one place from the front and then only stacks it', () => {
    expect(coverflowPlace(0)).toMatchObject({ turn: 0, past: 0 })
    expect(coverflowPlace(-0.5)).toMatchObject({ turn: -0.5, past: 0 })
    expect(coverflowPlace(3)).toMatchObject({ turn: 1, past: 2 })
    expect(coverflowPlace(0).layer).toBeGreaterThan(coverflowPlace(1).layer)
    expect(coverflowPlace(-1).layer).toBeGreaterThan(coverflowPlace(2).layer)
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

describe('how a round ended', () => {
  const combatants = ['a', 'b', 'c'].map(id => ({ id }))
  const tied = { combatants, draw: { combatantIds: ['c', 'a'] } }

  it('lists tied combatants in round order, and everyone for an early record', () => {
    expect(tiedCombatants(tied).map(c => c.id)).toEqual(['a', 'c'])
    expect(tiedCombatants({ combatants, draw: true })).toHaveLength(3)
    expect(tiedCombatants({ combatants, winner: { id: 'a' } })).toEqual([])
  })
  it('marks only the winner, with the form they became', () => {
    const evolution = { toId: 'x', toName: 'Fern' }
    const round = { combatants, winner: { id: 'a' }, evolution }
    expect(combatantResult(round, 'a')).toEqual({ tone: 'win', label: '🏆 Winner', change: evolution })
    expect(combatantResult(round, 'b')).toBeNull()
  })
  it('tells a draw that advances from one that does not', () => {
    expect(combatantResult(tied, 'a')).toEqual({ tone: 'draw', label: '🤝 Draw' })
    expect(combatantResult({ ...tied, drawOutcome: 'all_advance' }, 'a')).toEqual({ tone: 'win', label: '🤝 Advances' })
    expect(combatantResult(tied, 'b')).toBeNull()
  })
  it('links every merged parent, including records without parent ids', () => {
    const merge = { fromIds: ['a', 'c'], toName: 'Wildfire' }
    expect(combatantResult({ ...tied, merge }, 'c')).toEqual({ tone: 'win', label: '⚡ Merged', change: merge })
    expect(combatantResult({ ...tied, merge }, 'b')).toBeNull()
    expect(combatantResult({ ...tied, merge: { toName: 'Wildfire' } }, 'a').label).toBe('⚡ Merged')
  })
  it('has nothing to say about an open round', () => expect(combatantResult({ combatants, winner: null }, 'a')).toBeNull())
})
