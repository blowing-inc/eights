import { describe, expect, it } from 'vitest'
import { currentResultKey, isUndecided, newResult, resultKey, tableChange } from './resultEvents.js'

const a = { id: 'a' }, b = { id: 'b' }
const deal = (extra = {}) => ({ id: 'r1', number: 1, combatants: [a, b], ...extra })
const room = (round, extra = {}) => ({ id: 'R', phase: 'vote', currentRound: 1, rounds: round ? [round] : [], ...extra })
const live = room(deal()), won = room(deal({ winner: a, resolvedAt: 5 }))

describe('newResult', () => {
  it.each([
    ['winner', { winner: a }],
    ['draw', { draw: { combatantIds: ['a', 'b'] } }],
    ['draw', { draw: true }],
    ['advance', { draw: { combatantIds: ['a', 'b'] }, drawOutcome: 'all_advance' }],
    ['merge', { draw: { combatantIds: ['a', 'b'] }, drawOutcome: 'all_advance', merge: { toId: 'm' } }],
  ])('sees a %s land', (kind, result) => {
    const round = deal({ resolvedAt: 5, ...result })
    expect(newResult(live, room(round))).toEqual({ key: resultKey(round), kind, round })
  })
  it('says nothing about a first look, a missing room or another game', () => {
    for (const [before, after] of [[null, won], [won, null], [room(deal(), { id: 'other' }), won], [room(null), won], [live, room(null)], [{ id: 'R' }, { id: 'R' }]])
      expect(newResult(before, after)).toBeNull()
  })
  it('does not repeat for later updates to the same round, even an edited time', () => {
    expect(newResult(won, room(deal({ winner: a, resolvedAt: 5, chat: ['ha'] })))).toBeNull()
    expect(newResult(won, room(deal({ winner: a, resolvedAt: 9 })))).toBeNull()
  })
  it('ignores votes, reactions, a pending merger and one the writer declined', () => {
    expect(newResult(live, room(deal({ picks: { p: 'a' } })))).toBeNull()
    expect(newResult(live, room(deal({ mergePending: { fromIds: ['a', 'b'] } })))).toBeNull()
    expect(newResult(room(deal({ mergePending: { fromIds: ['a', 'b'] } })), live)).toBeNull()
  })
  it('treats a skipped merger as everyone advancing', () => {
    const pending = room(deal({ mergePending: { fromIds: ['a', 'b'] } }))
    expect(newResult(pending, room(deal({ draw: { combatantIds: ['a', 'b'] }, drawOutcome: 'all_advance' }))).kind).toBe('advance')
  })
  it('is null for an undo, and plays the round again once it resolves again', () => {
    expect(newResult(won, live)).toBeNull()
    const redealt = deal({ id: 'r2' })
    expect(newResult(won, room(redealt))).toBeNull()
    const again = newResult(room(redealt), room({ ...redealt, winner: a, resolvedAt: 5 }))
    expect(again.key).not.toBe(resultKey(won.rounds[0]))
  })
  it('settles when the next round arrives in the same update', () => {
    expect(newResult(live, room(deal({ winner: a }), { currentRound: 2, rounds: [deal({ winner: a }), deal({ id: 'r2', number: 2 })] }))).toBeNull()
  })
  it('knows when nothing is decided on the table, so an old announcement can go', () => {
    expect(isUndecided(null)).toBe(true)
    expect(isUndecided(live)).toBe(true)
    expect(isUndecided(won)).toBe(false)
    expect(isUndecided(room(deal({ winner: a, status: 'affected' }), { mode: 'brackets' }))).toBe(true)
  })
  describe('in Brackets', () => {
    const bracket = round => room(deal(round), { mode: 'brackets', phase: 'play' })
    it('tells a revote from the vote before it', () => {
      const first = newResult(bracket({ voteNumber: 1 }), bracket({ voteNumber: 1, winner: a, resolvedAt: 5 }))
      const second = newResult(bracket({ voteNumber: 2 }), bracket({ voteNumber: 2, winner: a, resolvedAt: 5 }))
      expect(first.key).not.toBe(second.key)
    })
    it('plays the final, though the phase moves on with it', () => {
      expect(newResult(bracket({}), { ...bracket({ winner: a }), phase: 'review' }).kind).toBe('winner')
    })
    it('leaves corrections and repairs settled', () => {
      expect(newResult(bracket({ winner: a, status: 'resolved' }), bracket({ winner: b, status: 'resolved' }))).toBeNull()
      expect(newResult(bracket({ winner: a, status: 'resolved' }), bracket({ winner: a, status: 'affected' }))).toBeNull()
      expect(newResult(bracket({ winner: a, status: 'affected' }), bracket({ winner: b, status: 'resolved', isRevision: true }))).toBeNull()
    })
    it('plays a round replayed after a correction', () => {
      expect(newResult(bracket({ status: 'live' }), bracket({ winner: b, status: 'resolved' })).kind).toBe('winner')
    })
  })
})

describe('tableChange', () => {
  const next = room(deal(), { currentRound: 2, rounds: [deal({ winner: a }), deal({ id: 'r2', number: 2 })] })
  const lobby = room(null, { phase: 'lobby', currentRound: 0, players: [{ id: 'p' }] })
  const draft = { ...lobby, phase: 'draft', combatants: {} }

  it('has nothing to move on a first look, in another room, or for chat, picks and edits', () => {
    expect(tableChange(null, won)).toBe(null)
    expect(tableChange(won, null)).toBe(null)
    expect(tableChange({ ...live, id: 'other' }, won)).toBe(null)
    expect(tableChange(live, room(deal({ picks: { p: 'a' }, chat: ['ha'], combatants: [b, a] })))).toBe(null)
    expect(tableChange(live, { ...live, phase: 'voting' })).toBe(null) // two names for one phase
    expect(tableChange(live, { ...live, players: [{ id: 'late' }] })).toBe(null)
  })
  it('leaves a result to its reveal', () => {
    expect(tableChange(live, { ...won, phase: 'battle' })).toEqual({ kind: 'result', result: newResult(live, won) })
  })
  it('steps for a new round or phase, also when a result was missed on the way', () => {
    expect(tableChange(won, next)).toEqual({ kind: 'step', isNewRound: true })
    expect(tableChange(live, next)).toEqual({ kind: 'step', isNewRound: true })
    expect(tableChange(lobby, draft)).toEqual({ kind: 'step', isNewRound: false })
    expect(tableChange({ ...won, phase: 'battle' }, { ...won, phase: 'ended' })).toEqual({ kind: 'step', isNewRound: false })
  })
  it('sees an undo, whether the round stays or goes', () => {
    expect(tableChange(won, live)).toEqual({ kind: 'undo' })
    expect(tableChange(won, room(null, { currentRound: 0, phase: 'battle' }))).toEqual({ kind: 'undo' })
  })
  it('does not move for a corrected winner', () => {
    expect(tableChange(won, room(deal({ winner: b, resolvedAt: 5 })))).toBe(null)
  })
  it('sees seats fill, empty and lock in, before play only', () => {
    expect(tableChange(lobby, { ...lobby, players: [{ id: 'p' }, { id: 'q' }] })).toEqual({ kind: 'seats' })
    expect(tableChange(lobby, { ...lobby, players: [] })).toEqual({ kind: 'seats' })
    expect(tableChange(draft, { ...draft, combatants: { p: [a] } })).toEqual({ kind: 'seats' })
    expect(tableChange(draft, { ...draft, settings: { rosterSize: 3 } })).toBe(null)
  })
  it('follows Brackets through its own phases, progress and repairs', () => {
    const bracket = (extra, round) => ({ ...room(round && deal(round)), mode: 'brackets', players: [{ id: 'p' }], ...extra })
    const work = submitted => ({ phase: 'draft', draft: { players: [{ playerId: 'p', assigned: 2, submitted }] } })
    expect(tableChange(bracket(work(0)), bracket(work(1)))).toEqual({ kind: 'seats' })
    expect(tableChange(bracket(work(2)), bracket({ ...work(2), draft: { ...work(2).draft, submitted: 9 } }))).toBe(null)
    expect(tableChange(bracket({ phase: 'opening' }), bracket({ phase: 'play' }))).toEqual({ kind: 'step', isNewRound: false })
    const decided = { status: 'resolved', winner: a }
    expect(tableChange(bracket({ phase: 'play' }, decided), bracket({ phase: 'play' }, { ...decided, status: 'affected' }))).toEqual({ kind: 'undo' })
  })
})

describe('currentResultKey', () => {
  it('returns null when nothing is decided on the table', () => {
    expect(currentResultKey(null)).toBeNull()
    expect(currentResultKey(live)).toBeNull()
    expect(currentResultKey(room(null))).toBeNull()
    expect(currentResultKey(room(deal({ winner: a, status: 'affected' }), { mode: 'brackets' }))).toBeNull()
  })
  it('stays stable across unrelated updates and changed resolvedAt', () => {
    const key = currentResultKey(won)
    expect(key).not.toBeNull()
    expect(currentResultKey(room(deal({ winner: a, resolvedAt: 9, chat: ['hi'], playerReactions: { p: { a: 'heart' } } })))).toBe(key)
  })
  it('changes on undo, room change, replacement, draw shape, merge, evolution, or revote', () => {
    const key = currentResultKey(won)
    const round1 = deal({ winner: b, resolvedAt: 1 })
    const round2 = deal({ id: 'r2', number: 2, winner: a, resolvedAt: 5 })
    const twoRounds = { id: 'R', phase: 'battle', currentRound: 2, rounds: [round1, round2] }
    const undoneToRound1 = { id: 'R', phase: 'battle', currentRound: 1, rounds: [round1] }
    expect(currentResultKey(undoneToRound1)).not.toBe(currentResultKey(twoRounds))
    expect(currentResultKey(room(deal({ winner: a }), { id: 'R2' }))).not.toBe(key)
    expect(currentResultKey(room(deal({ winner: b })))).not.toBe(key)
    expect(currentResultKey(room(deal({ winner: { id: 'a', name: 'Renamed' } })))).not.toBe(key)
    const drawAll = currentResultKey(room(deal({ draw: true })))
    const drawPartial = currentResultKey(room(deal({ draw: { combatantIds: ['a'] } })))
    const drawAdvance = currentResultKey(room(deal({ draw: { combatantIds: ['a', 'b'] }, drawOutcome: 'all_advance' })))
    expect(new Set([drawAll, drawPartial, drawAdvance]).size).toBe(3)
    const merged = currentResultKey(room(deal({ draw: { combatantIds: ['a', 'b'] }, merge: { toId: 'm1', toName: 'Blend' } })))
    const mergedRenamed = currentResultKey(room(deal({ draw: { combatantIds: ['a', 'b'] }, merge: { toId: 'm1', toName: 'Blend 2' } })))
    expect(merged).not.toBe(mergedRenamed)
    const evolved = currentResultKey(room(deal({ winner: a, evolution: { toId: 'e1', toName: 'Apex' } })))
    const evolvedRenamed = currentResultKey(room(deal({ winner: a, evolution: { toId: 'e1', toName: 'Apex 2' } })))
    expect(evolved).not.toBe(key)
    expect(evolved).not.toBe(evolvedRenamed)
    const vote1 = currentResultKey(room(deal({ winner: a, voteNumber: 1, status: 'resolved' }), { mode: 'brackets' }))
    const vote2 = currentResultKey(room(deal({ winner: a, voteNumber: 2, status: 'resolved' }), { mode: 'brackets' }))
    expect(vote1).not.toBe(vote2)
  })
})
