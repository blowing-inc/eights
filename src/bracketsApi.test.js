import { beforeEach, describe, expect, it, vi } from 'vitest'

const { rpc, from } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc, from }) }))

import { bracketError, isCurrent, lobbyView, portraitsIn, spectateBracket } from './bracketsApi.js'
import { getPlaylistSizes, sget } from './supabase.js'

const stored = data => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { data }, error: null }) }) }) })
beforeEach(() => { rpc.mockReset(); from.mockReset() })

describe('reading a room', () => {
  it('asks for this player’s own view once a bracket leaves the lobby', async () => {
    from.mockReturnValue(stored({ id: 'CUP1', mode: 'brackets', phase: 'draft' }))
    rpc.mockResolvedValue({ data: { id: 'CUP1', you: { id: 'me' } }, error: null })
    expect(await sget('room:CUP1')).toEqual({ id: 'CUP1', you: { id: 'me' } })
    expect(rpc).toHaveBeenCalledWith('eights_bracket_view', { p_room_id: 'CUP1' })
  })
  it('reads Classic rooms and bracket lobbies in one request', async () => {
    for (const room of [{ id: 'OLD', phase: 'voting' }, { id: 'CUP1', mode: 'brackets', phase: 'lobby' }, { id: 'CUP2', mode: 'brackets', phase: 'ended', cancelledAt: 1 }]) {
      from.mockReturnValue(stored(room))
      expect(await sget('room:' + room.id)).toBe(room)
    }
    expect(rpc).not.toHaveBeenCalled()
  })
  it('never passes off the public record as a private view', async () => {
    from.mockReturnValue(stored({ id: 'CUP1', mode: 'brackets', phase: 'draft' }))
    rpc.mockResolvedValue({ data: null, error: new Error('down') })
    await expect(sget('room:CUP1', { throwOnError: true })).rejects.toThrow('down')
  })
})

describe('refusals', () => {
  it('keeps the sentence, the code and any numbers', () => {
    const reason = bracketError({ message: 'That Playlist is too short.', details: 'playlist_small', hint: '{"need":8,"have":5}' })
    expect(reason).toMatchObject({ message: 'That Playlist is too short.', code: 'playlist_small', need: 8, have: 5 })
  })
  it('never shows a raw database or network error', () => {
    expect(bracketError({ message: 'TypeError: Failed to fetch', details: 'TypeError: Failed to fetch at x' })).toMatchObject({ code: 'offline' })
    expect(bracketError({ message: 'relation "x" does not exist', details: null }).message).not.toContain('relation')
  })
  it('sends actions with the revision on screen and one request id', async () => {
    rpc.mockResolvedValue({ data: { id: 'CUP1' }, error: null })
    await spectateBracket({ id: 'CUP1', _revision: 7 }, 'Zoe')
    expect(rpc).toHaveBeenCalledWith('eights_bracket_act', {
      p_room_id: 'CUP1', p_action: 'spectate', p_payload: { name: 'Zoe' }, p_expected_revision: 7, p_request_id: expect.any(String),
    })
  })
})

it('works out everyone’s place in the lobby', () => {
  const room = { host: 'h', players: [{ id: 'h' }, { id: 'p' }, { id: 'b', isBot: true }], spectators: [{ id: 's' }], settings: {} }
  expect(lobbyView(room, 'h').you).toMatchObject({ role: 'player', isHost: true, canHost: true })
  expect(lobbyView(room, 'p').you).toMatchObject({ role: 'player', isHost: false })
  expect(lobbyView(room, 's').you.role).toBe('spectator')
  expect(lobbyView(room, 'b').you.role).toBe(null)
  expect(lobbyView(room, 'x').settings.fieldSize).toBe(16)
})

it('finds each portrait in a view once', () => {
  const portrait = { id: 'i', combatant_id: 'c', image_path: 'x.png' }
  expect(portraitsIn({ rounds: [{ combatants: [{ id: 'c', portrait }, { id: 'd', portrait: null }] }], opening: { combatants: [{ id: 'c', portrait }] } })).toEqual([portrait])
})

it('counts different arenas, not repeated places', async () => {
  from.mockReturnValue({ select: () => ({ in: async () => ({ data: [{ playlist_id: 'p', arena_id: 'a' }, { playlist_id: 'p', arena_id: 'a' }, { playlist_id: 'p', arena_id: 'b' }], error: null }) }) })
  expect(await getPlaylistSizes(['p'])).toEqual({ p: 2 })
  expect(await getPlaylistSizes([])).toEqual({})
})

describe('replies out of order', () => {
  it('keeps the newest view on screen', () => {
    expect(isCurrent({ _revision: 4 }, { _revision: 5 })).toBe(false)
    // Private autosaves answer without a new revision.
    expect(isCurrent({ _revision: 5 }, { _revision: 5 })).toBe(true)
    expect(isCurrent(null, { _revision: 5 })).toBe(false)
  })
})
