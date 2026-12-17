import { describe, expect, it, vi } from 'vitest'
import { createIdentityService } from './identity.js'

function harness(initial = null) {
  let saved = initial
  const storage = { getItem: () => saved, setItem: (_, value) => { saved = value }, removeItem: () => { saved = null } }
  const client = { rpc: vi.fn() }
  return { identity: createIdentityService(client, storage), client, token: () => saved }
}

describe('identity sessions', () => {
  it('creates and persists a guest session', async () => {
    const h = harness()
    h.client.rpc.mockResolvedValue({ data: { id: 'guest', token: 'secret' }, error: null })
    expect(await h.identity.start()).toEqual({ id: 'guest', username: null, is_super_host: false })
    expect(h.token()).toBe('secret')
  })

  it('keeps a saved token if session verification has a network error', async () => {
    const h = harness('original')
    h.client.rpc.mockResolvedValue({ data: null, error: { message: 'offline' } })
    await expect(h.identity.start()).rejects.toThrow('offline')
    expect(h.token()).toBe('original')
    expect(h.client.rpc).toHaveBeenCalledTimes(1)
  })

  it('does not replace the guest token when login is rejected', async () => {
    const h = harness('guest-token')
    h.client.rpc.mockResolvedValue({ data: { error: 'Invalid username or PIN' }, error: null })
    await expect(h.identity.login('name', '00000')).rejects.toThrow('Invalid username or PIN')
    expect(h.token()).toBe('guest-token')
  })

  it('restores a guest identity from a one-use recovery link', async () => {
    const h = harness('different-guest')
    h.client.rpc.mockResolvedValue({ data: { id: 'original-guest', token: 'recovered-token' }, error: null })
    expect(await h.identity.recover('ROOM', 'one-use')).toEqual({ id: 'original-guest', username: null, is_super_host: false })
    expect(h.client.rpc).toHaveBeenCalledWith('eights_redeem_guest_recovery', { p_room_id: 'ROOM', p_recovery_token: 'one-use' })
    expect(h.token()).toBe('recovered-token')
  })

  it('proves both sessions when linking an active guest room after login', async () => {
    const h = harness('guest-token')
    h.client.rpc
      .mockResolvedValueOnce({ data: { id: 'account', token: 'account-token' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'account', username: 'Player' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'ROOM', _revision: 2 }, error: null })
    await h.identity.login('Player', '12345')
    expect(h.token()).toBe('account-token')
    expect(await h.identity.linkRoom('ROOM', 1)).toEqual({ id: 'ROOM', _revision: 2 })
    expect(h.client.rpc).toHaveBeenLastCalledWith('eights_link_room_identity', {
      p_room_id: 'ROOM', p_guest_token: 'guest-token', p_expected_revision: 1,
    })
  })
})
