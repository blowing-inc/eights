import { describe, it, expect } from 'vitest'
import { activeSeat, canOfferContinuation, findActiveContinuation, gameScreen, roomScreen } from './roomNavigation.js'

it('shows the latest matchup even when a previous result requested the summary', () => {
  const game = { phase: 'voting' }
  expect(gameScreen('round', game)).toBe('vote')
  expect(gameScreen('vote', { phase: 'battle' })).toBe('round')
  for (const screen of ['home', 'spectate', 'auth']) expect(gameScreen(screen, game)).toBe(screen)
})

describe('rejoining a game', () => {
  it.each([['vote','vote'], ['voting','vote'], ['battle','round'], ['draft','draft'], ['lobby','lobby']])(
    'routes %s to %s for guests and accounts', (phase, screen) => {
      const seat = { id: 'p', isGuest: true }
      const game = { phase, players: [seat, { id: 'a' }] }
      expect(roomScreen(phase)).toBe(screen)
      expect(activeSeat(game, 'p')).toEqual(seat)
      expect(activeSeat(game, 'a')).toEqual({ id: 'a' })
    })
  it('excludes spectators, bots, closed rooms and previous games', () => {
    const game = { phase: 'voting', players: [{ id: 'a' }, { id: 'bot', isBot: true }], spectators: [{ id: 's' }] }
    expect(activeSeat(game, 's')).toBeNull()
    expect(activeSeat(game, 'bot')).toBeNull()
    expect(activeSeat({ ...game, phase: 'ended' }, 'a')).toBeNull()
    expect(activeSeat({ ...game, nextRoomId: 'new' }, 'a')).toBeNull()
  })
})

describe('ended-game continuations', () => {
  it('follows single-hop and multi-hop chains to the live room', async () => {
    const rooms = {
      R1: { id: 'R1', phase: 'ended', nextRoomId: 'R2' },
      R2: { id: 'R2', phase: 'ended', nextRoomId: 'R3' },
      R3: { id: 'R3', phase: 'draft' },
    }
    expect(await findActiveContinuation(rooms.R1, async id => rooms[id] ?? null)).toBe(rooms.R3)
    expect(await findActiveContinuation(rooms.R2, async id => rooms[id] ?? null)).toBe(rooms.R3)
  })

  it('stops cleanly on cycles, max-hop cap, missing rooms, and ended chains', async () => {
    const cycle = { R1: { id: 'R1', phase: 'ended', nextRoomId: 'R2' }, R2: { id: 'R2', phase: 'ended', nextRoomId: 'R1' } }
    expect(await findActiveContinuation(cycle.R1, async id => cycle[id])).toBeNull()

    const long = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`R${i}`, { id: `R${i}`, phase: 'ended', nextRoomId: `R${i + 1}` }]))
    long.R25 = { id: 'R25', phase: 'lobby' }
    expect(await findActiveContinuation(long.R0, async id => long[id], 3)).toBeNull()

    expect(await findActiveContinuation({ id: 'R1', phase: 'ended', nextRoomId: 'MISSING' }, async () => null)).toBeNull()
    expect(await findActiveContinuation({ id: 'R1', phase: 'ended', nextRoomId: 'R2' }, async () => ({ id: 'R2', phase: 'ended' }))).toBeNull()
  })

  it('propagates lookup errors instead of returning null', async () => {
    const failure = new Error('network down')
    await expect(findActiveContinuation({ id: 'R1', phase: 'ended', nextRoomId: 'R2' }, async () => { throw failure })).rejects.toBe(failure)
  })

  it('checks seat and open-lobby eligibility accurately', () => {
    const old = { id: 'OLD', phase: 'ended', players: [{ id: 'p1' }, { id: 'gone', left: true }] }
    const nextDraft = { id: 'NEXT', phase: 'draft', players: [{ id: 'p2' }] }
    const nextLobby = { id: 'NEXT', phase: 'lobby', players: [] }
    expect(canOfferContinuation(old, nextDraft, 'p1')).toBe(true)
    expect(canOfferContinuation(old, nextDraft, 'p2')).toBe(true)
    expect(canOfferContinuation(old, nextDraft, 'gone')).toBe(false)
    expect(canOfferContinuation(old, nextDraft, 'stranger')).toBe(false)
    expect(canOfferContinuation(old, nextLobby, 'stranger')).toBe(true)
    expect(canOfferContinuation(old, { id: 'NEXT', phase: 'ended' }, 'p1')).toBe(false)
  })
})
