import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import RoomAuthority from './RoomAuthority.jsx'

vi.mock('../supabase.js', () => ({ sget: vi.fn(), supabase: { rpc: vi.fn() } }))

const room = { id: 'ROOM', host: 'host', phase: 'battle', players: [{ id: 'host', name: 'Host' }, { id: 'player', name: 'Player' }] }

describe('game host transfer control', () => {
  it('is offered to the current host when another human player exists', () => {
    expect(renderToStaticMarkup(<RoomAuthority room={room} playerId="host" setRoom={() => {}} />)).toContain('Transfer game host')
  })
  it('is hidden from other players and for ended games', () => {
    expect(renderToStaticMarkup(<RoomAuthority room={room} playerId="player" setRoom={() => {}} />)).toBe('')
    expect(renderToStaticMarkup(<RoomAuthority room={{ ...room, phase: 'ended' }} playerId="host" setRoom={() => {}} />)).toBe('')
  })
})
