import { afterEach, describe, expect, it, vi } from 'vitest'

const upsert = vi.fn()
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: () => ({ upsert }) }),
}))

import { sset } from './supabase.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  upsert.mockReset()
})

describe('room saving', () => {
  it('resolves after a successful write', async () => {
    upsert.mockResolvedValue({ error: null })
    await expect(sset('room:ABC', { id: 'ABC' })).resolves.toBeUndefined()
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ id: 'ABC' }), { onConflict: 'id' })
  })

  it('signals and rejects a failed write so callers cannot continue as if it succeeded', async () => {
    const failure = new Error('database unavailable')
    const dispatchEvent = vi.fn()
    vi.stubGlobal('window', { dispatchEvent })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    upsert.mockResolvedValue({ error: failure })
    await expect(sset('room:ABC', { id: 'ABC' })).rejects.toBe(failure)
    expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'eights:room-save-failed' }))
  })
})
