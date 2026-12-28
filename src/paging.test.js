import { beforeEach, describe, expect, it, vi } from 'vitest'

const from = vi.hoisted(() => vi.fn())
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from }) }))

import { getPlayerCombatants, listCombatants, listPublishedArenas, searchCast, searchUsers } from './supabase.js'

let query
beforeEach(() => {
  query = { then: resolve => resolve({ data: [], error: null, count: 0 }) }
  for (const step of ['select', 'eq', 'is', 'or', 'ilike', 'contains', 'order', 'range']) query[step] = vi.fn(() => query)
  from.mockReturnValue(query)
})

// Rows that tie have no fixed order without this, so pages can repeat some and skip others.
describe('lists read a page at a time', () => {
  it.each([
    ['The Cast', options => listCombatants(options), ['wins']],
    ['a search of The Cast', options => searchCast('moon', options), ['wins']],
    ["a player's combatants", options => getPlayerCombatants({ ownerId: 'p1', ...options }), ['wins']],
    ['players', options => searchUsers(options), ['username']],
    ['arenas', options => listPublishedArenas(options), ['last_played_at', 'created_at']],
  ])('settle ties by id in %s', async (_, read, sorts) => {
    await read({ page: 2, pageSize: 20 })
    expect(query.order.mock.calls.map(([column]) => column)).toEqual([...sorts, 'id'])
    expect(query.range).toHaveBeenCalledWith(40, 59)
  })
})
