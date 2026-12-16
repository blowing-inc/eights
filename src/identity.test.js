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
})
