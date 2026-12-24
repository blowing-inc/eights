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
  const finds = data => {
    const ilike = vi.fn().mockResolvedValue({ data, error: null })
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
})
