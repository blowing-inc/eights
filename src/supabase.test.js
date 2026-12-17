import { afterEach, describe, expect, it, vi } from 'vitest'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ rpc }),
}))

import { sset } from './supabase.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  rpc.mockReset()
})

describe('room saving', () => {
  it('resolves after a successful write', async () => {
    rpc.mockResolvedValue({ data: 1, error: null })
    const room = { id: 'ABC', _revision: 0 }
    await expect(sset('room:ABC', room)).resolves.toBeUndefined()
    expect(rpc).toHaveBeenCalledWith('eights_save_room_authorized', expect.objectContaining({ p_id: 'ABC', p_expected_revision: 0 }))
    expect(room._revision).toBe(1)
  })

  it('signals and rejects a failed write so callers cannot continue as if it succeeded', async () => {
    const failure = new Error('database unavailable')
    const dispatchEvent = vi.fn()
    vi.stubGlobal('window', { dispatchEvent })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    rpc.mockResolvedValue({ error: failure })
    await expect(sset('room:ABC', { id: 'ABC' })).rejects.toBe(failure)
    expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'eights:room-save-failed' }))
  })
})
