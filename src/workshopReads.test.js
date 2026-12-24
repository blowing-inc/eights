import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { from } = vi.hoisted(() => ({ from: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from }) }))

import { getGroupCombatantIds, getPlaylistWithSlots } from './supabase.js'

// The Workshop forms replace the whole list on save, so a failed read must not look like an empty one.
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => {
  vi.restoreAllMocks()
  from.mockReset()
})

it('tells an empty group from one whose members could not be read', async () => {
  const reads = result => from.mockReturnValue({ select: () => ({ eq: () => result }) })
  reads(Promise.resolve({ data: [], error: null }))
  await expect(getGroupCombatantIds('sky')).resolves.toEqual([])
  reads(Promise.resolve({ data: null, error: new Error('no') }))
  await expect(getGroupCombatantIds('sky')).resolves.toBeNull()
  reads(Promise.reject(new Error('offline')))
  await expect(getGroupCombatantIds('sky')).resolves.toBeNull()
})

it('tells an empty playlist from one whose slots could not be read', async () => {
  const reads = slots => from.mockReturnValue({ select: () => ({ eq: () => ({
    single: async () => ({ data: { id: 'tour' }, error: null }),
    order: async () => slots,
  }) }) })
  reads({ data: [], error: null })
  await expect(getPlaylistWithSlots('tour')).resolves.toEqual({ id: 'tour', slots: [] })
  reads({ data: null, error: new Error('no') })
  await expect(getPlaylistWithSlots('tour')).resolves.toBeNull()
})
