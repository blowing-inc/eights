import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { from } = vi.hoisted(() => ({ from: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from }) }))

import { getArena, getCombatant } from './supabase.js'

// A new form saves its place in the lineage from its parent's record, so that save
// must tell a record that does not exist from one that could not be read.
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => {
  vi.restoreAllMocks()
  from.mockReset()
})

const reads = result => from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: () => result }) }) })

it.each([['combatant', getCombatant], ['arena', getArena]])('tells a missing %s from one that could not be read', async (_, get) => {
  reads(Promise.resolve({ data: null, error: null }))
  await expect(get('moss', { throwOnError: true })).resolves.toBeNull()
  for (const failure of [() => Promise.resolve({ data: null, error: new Error('no') }), () => Promise.reject(new Error('no'))]) {
    reads(failure())
    await expect(get('moss', { throwOnError: true })).rejects.toThrow('no')
    reads(failure())
    await expect(get('moss')).resolves.toBeNull()
  }
})
