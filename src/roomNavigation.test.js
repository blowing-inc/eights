import { describe, it, expect } from 'vitest'
import { activeSeat, gameScreen, roomScreen } from './roomNavigation.js'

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
