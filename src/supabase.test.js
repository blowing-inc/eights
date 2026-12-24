import { afterEach, describe, expect, it, vi } from 'vitest'

const { rpc, invoke, from } = vi.hoisted(() => ({ rpc: vi.fn(), invoke: vi.fn(), from: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ rpc, from, functions: { invoke } }),
}))

import { adminExportData, getCombatantGroupIds, getCombatantRecord, getCombatantRoundHistory, sset } from './supabase.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  rpc.mockReset()
  invoke.mockReset()
  from.mockReset()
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

describe('combatant groups', () => {
  const reads = result => from.mockReturnValue({ select: () => ({ eq: () => result }) })

  it('tells a combatant with no groups from one whose groups could not be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    reads(Promise.resolve({ data: [], error: null }))
    await expect(getCombatantGroupIds('moss')).resolves.toEqual([])
    reads(Promise.resolve({ data: null, error: new Error('no') }))
    await expect(getCombatantGroupIds('moss')).resolves.toBeNull()
    reads(Promise.reject(new Error('offline')))
    await expect(getCombatantGroupIds('moss')).resolves.toBeNull()
  })
})

describe('combatant record', () => {
  const reads = result => {
    const query = { select: () => query, order: () => query, limit: async () => result }
    from.mockReturnValue(query)
  }

  it('reads the rooms once for head-to-head and the story', async () => {
    const [a, b] = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]
    reads({ data: [{ data: { code: 'X', rounds: [{ number: 1, combatants: [a, b], winner: a }] } }], error: null })
    const { rivalries, story } = await getCombatantRecord('a')
    expect(rivalries).toEqual([{ opponentName: 'B', wins: 1, losses: 0, draws: 0 }])
    expect(story.debut.opponents).toEqual(['B'])
    expect(from).toHaveBeenCalledTimes(1)
  })

  it('tells a failed read from an empty history', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    reads({ data: [], error: null })
    await expect(getCombatantRecord('a')).resolves.toEqual({ rivalries: [], story: null })
    reads({ data: null, error: new Error('offline') })
    await expect(getCombatantRecord('a')).resolves.toBeNull()
    await expect(getCombatantRoundHistory('a')).resolves.toEqual([])
  })
})

describe('admin backup', () => {
  const adminSession = token => vi.stubGlobal('sessionStorage', { getItem: () => token })
  const backup = { rooms: [{ id: 'R' }], combatants: [{ id: 'hidden' }], users: [{ id: 'u', username: 'ana' }] }

  it('asks the verified admin path for every room, combatant and player', async () => {
    adminSession('signed')
    invoke.mockResolvedValue({ data: backup, error: null })
    await expect(adminExportData()).resolves.toEqual(backup)
    expect(invoke).toHaveBeenCalledWith('admin-action', { body: { action: 'export', token: 'signed', params: {} } })
  })

  it('fails loudly rather than handing back a partial backup', async () => {
    adminSession('signed')
    invoke.mockResolvedValue({ data: null, error: new Error('Invalid or expired admin session.') })
    await expect(adminExportData()).rejects.toThrow('Invalid or expired admin session.')
    for (const missing of ['rooms', 'combatants', 'users']) {
      const { [missing]: _gone, ...rest } = backup
      invoke.mockResolvedValue({ data: rest, error: null })
      await expect(adminExportData()).rejects.toThrow('incomplete backup')
    }
    invoke.mockResolvedValue({ data: null, error: null })
    await expect(adminExportData()).rejects.toThrow('incomplete backup')
    adminSession(null)
    await expect(adminExportData()).rejects.toThrow('No admin session.')
  })
})
