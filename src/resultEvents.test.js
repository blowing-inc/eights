import { describe, expect, it } from 'vitest'
import { isUndecided, newResult, resultKey } from './resultEvents.js'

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
