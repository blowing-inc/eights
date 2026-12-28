import { afterEach, describe, expect, it, vi } from 'vitest'

const { from } = vi.hoisted(() => ({ from: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from }) }))

import { getLineageTree } from './supabase.js'

afterEach(() => {
  vi.restoreAllMocks()
  from.mockReset()
})

describe('family tree', () => {
  const root = { id: 'moth', status: 'published', lineage: null }
  const form = (id, status) => ({ id, status, lineage: { rootId: 'moth', bornFrom: { gameCode: 'GAME' } } })
  const reads = (tree, rooms) => from.mockImplementation(table => ({
    select: () => table === 'rooms' ? { in: async () => rooms } : { or: () => ({ order: async () => ({ data: tree, error: null }) }) },
  }))

  it('leaves out a form whose round was undone', async () => {
    reads([root, form('undone', 'stashed'), form('kept', 'stashed')], { data: [{ id: 'GAME', rounds: [{ evolution: { toId: 'kept' } }] }], error: null })
    expect((await getLineageTree('moth')).map(c => c.id)).toEqual(['moth', 'kept'])
  })

  it('shows every form when the games cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    reads([root, form('unsure', 'stashed')], { data: null, error: new Error('no') })
    expect((await getLineageTree('moth')).map(c => c.id)).toEqual(['moth', 'unsure'])
  })

  it('reads no games when every form is published', async () => {
    reads([root, form('kept', 'published')])
    await getLineageTree('moth')
    expect(from).not.toHaveBeenCalledWith('rooms')
  })
})
