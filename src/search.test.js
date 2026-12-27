import { describe, expect, it, vi } from 'vitest'

const from = vi.hoisted(() => vi.fn())
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from }) }))

import { anyContaining, containing, matching } from './search.js'
import { lookupUser } from './supabase.js'

describe('search patterns', () => {
  it('leaves ordinary words alone', () => {
    expect(matching('Finch')).toBe('Finch')
    expect(containing('the moon')).toBe('%the moon%')
  })

  it('searches for wildcard characters as themselves', () => {
    expect(matching('mr_t')).toBe('mr\\_t')
    expect(containing('100%')).toBe('%100\\%%')
    expect(matching('back\\slash')).toBe('back\\\\slash')
  })

  it('keeps commas, brackets and quotes inside each condition', () => {
    expect(anyContaining(['name', 'bio'], 'Steve, (Angry)')).toBe('name.ilike."%Steve, (Angry)%",bio.ilike."%Steve, (Angry)%"')
    expect(anyContaining(['name'], '"The Dock"')).toBe('name.ilike."%\\"The Dock\\"%"')
  })

  it('escapes once for the database and again for the quotes', () => {
    expect(anyContaining(['name'], 'e_c')).toBe('name.ilike."%e\\\\_c%"')
  })
})

describe('finding a username', () => {
  // Answers like the API: the matches after the last id read, up to its own row cap.
  const finds = (rows, cap = 1000) => {
    const ilike = vi.fn(() => {
      let after = null
      const query = {
        order: () => query,
        limit: () => query,
        gt: (_, id) => { after = id; return query },
        then: (done, failed) => Promise.resolve({ data: rows.filter(row => after === null || row.id > after).slice(0, cap), error: null }).then(done, failed),
      }
      return query
    })
    from.mockReturnValue({ select: () => ({ ilike }) })
    return ilike
  }

  it('finds the player in any case, and nobody else', async () => {
    const [mash, star] = [{ id: '1', username: 'Mash' }, { id: '2', username: 'M*sh' }]
    finds([mash, star])
    await expect(lookupUser('m*SH')).resolves.toBe(star)
    finds([mash])
    await expect(lookupUser('M*sh')).resolves.toBeNull()
  })

  it('does not read an underscore as any letter', async () => {
    const ilike = finds([])
    await expect(lookupUser('mr_t')).resolves.toBeNull()
    expect(ilike).toHaveBeenCalledWith('username', 'mr\\_t')
  })

  it('finds a name that the wildcard pushed to the second page', async () => {
    const star = { id: 'c', username: '*' }
    const ilike = finds([{ id: 'a', username: 'Ana' }, { id: 'b', username: 'Bo' }, star, { id: 'd', username: 'Dee' }], 2)
    await expect(lookupUser('*')).resolves.toBe(star)
    expect(ilike).toHaveBeenCalledTimes(2)
  })

  it('fails when the pages stop advancing, and never calls the name free', async () => {
    const stuck = Promise.resolve({ data: [{ id: 'a', username: 'Ana' }], error: null })
    const query = { order: () => query, limit: () => query, gt: () => query, then: (...next) => stuck.then(...next) }
    from.mockReturnValue({ select: () => ({ ilike: () => query }) })
    await expect(lookupUser('*')).rejects.toThrow('did not advance')
  })

  it('reads to the end before calling a name free', async () => {
    const ilike = finds([{ id: 'a', username: 'Ana' }, { id: 'b', username: 'Bo' }, { id: 'c', username: 'Cy' }], 2)
    await expect(lookupUser('*')).resolves.toBeNull()
    expect(ilike).toHaveBeenCalledTimes(3)
  })
})
