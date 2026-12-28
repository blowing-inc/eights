import { afterEach, describe, expect, it, vi } from 'vitest'

const { rpc, invoke, from } = vi.hoisted(() => ({ rpc: vi.fn(), invoke: vi.fn(), from: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ rpc, from, functions: { invoke } }),
}))

import { adminExportData, getCombatantGroupIds, getCombatantRecord, getCombatantRoundHistory, sset, updateRoom } from './supabase.js'
import { startDraft } from './gameLogic.js'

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

describe('changing a room that others are changing', () => {
  const clash = { data: null, error: { code: '40001', message: 'Room changed since it was loaded' } }
  const reads = (...rooms) => {
    for (const data of rooms) from.mockReturnValueOnce({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { data }, error: null }) }) }) })
  }
  const say = text => room => ({ ...room, chat: [...room.chat, text] })
  const listen = () => {
    const dispatchEvent = vi.fn()
    vi.stubGlobal('window', { dispatchEvent })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(Math, 'random').mockReturnValue(0)
    return dispatchEvent
  }

  it('applies the change on top of what someone else saved first, without an alarm', async () => {
    const alarm = listen()
    reads({ _revision: 1, chat: [] }, { _revision: 2, chat: ['theirs'] })
    rpc.mockResolvedValueOnce(clash).mockResolvedValueOnce({ data: 3, error: null })
    await expect(updateRoom('ABC', say('mine'))).resolves.toEqual({ _revision: 3, chat: ['theirs', 'mine'] })
    expect(rpc.mock.calls.map(([, body]) => body.p_expected_revision)).toEqual([1, 2])
    expect(alarm).not.toHaveBeenCalled()
  })

  it('stops without saving when the change no longer applies', async () => {
    const alarm = listen()
    reads({ _revision: 1, chat: [] }, { _revision: 2, chat: [], over: true })
    rpc.mockResolvedValueOnce(clash)
    await expect(updateRoom('ABC', room => room.over ? null : say('mine')(room))).resolves.toBeNull()
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(alarm).not.toHaveBeenCalled()
  })

  it('leaves the host in the lobby when the other player leaves as the game starts', async () => {
    const alarm = listen()
    const host = { id: 'host' }
    reads({ _revision: 1, phase: 'lobby', players: [host, { id: 'guest' }] }, { _revision: 2, phase: 'lobby', players: [host] })
    rpc.mockResolvedValueOnce(clash)
    await expect(updateRoom('ABC', room => startDraft(room, null))).resolves.toBeNull()
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(alarm).not.toHaveBeenCalled()
  })

  it('never sends again when the save may have gone through', async () => {
    const alarm = listen()
    const lost = new TypeError('Failed to fetch')
    reads({ _revision: 1, chat: [] })
    rpc.mockResolvedValueOnce({ data: null, error: lost })
    await expect(updateRoom('ABC', say('mine'))).rejects.toBe(lost)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(alarm).toHaveBeenCalledTimes(1)
  })

  it('raises one alarm when it gives up', async () => {
    const alarm = listen()
    reads(...Array.from({ length: 8 }, (_, i) => ({ _revision: i, chat: [] })))
    rpc.mockResolvedValue(clash)
    await expect(updateRoom('ABC', say('mine'))).rejects.toBe(clash.error)
    expect(rpc).toHaveBeenCalledTimes(8)
    expect(alarm).toHaveBeenCalledTimes(1)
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
