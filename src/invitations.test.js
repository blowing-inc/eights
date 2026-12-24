import { afterEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  sget: vi.fn(), sset: vi.fn(), getInvitationStatus: vi.fn(), settleRoomInvitations: vi.fn(), updateRoomInvitationStatus: vi.fn(),
}))
vi.mock('./supabase.js', () => db)

import { acceptInvitation, invitationOutcome } from './invitations.js'

const invitation = { id: 'i1', room_id: 'ABCD' }
const finch = { id: 'finch', name: 'Finch' }
const lobby = (extra = {}) => ({ id: 'ABCD', phase: 'lobby', players: [{ id: 'host', name: 'Robin' }], ...extra })
const withFinch = extra => lobby({ players: [{ id: 'host' }, { id: 'finch' }], ...extra })

afterEach(() => { Object.values(db).forEach(mock => mock.mockReset()) })

describe('invitationOutcome', () => {
  it.each([
    ['join', lobby(), 'pending'],
    ['seated', withFinch(), 'pending'],
    ['seated', withFinch({ phase: 'draft' }), 'accepted'],
    ['closed', lobby({ phase: 'draft' }), 'pending'],
    ['closed', lobby({ phase: 'ended' }), 'pending'],
    ['closed', null, 'pending'],
    ['withdrawn', lobby(), null],
    ['withdrawn', lobby(), 'accepted'],
    ['watching', lobby({ spectators: [{ id: 'finch' }] }), 'pending'],
  ])('%s', (outcome, room, status) => {
    expect(invitationOutcome(room, status, 'finch')).toBe(outcome)
  })
})

describe('acceptInvitation', () => {
  const reads = (room, status = 'pending') => { db.sget.mockResolvedValue(room); db.getInvitationStatus.mockResolvedValue(status) }

  it('takes a seat, then closes the invitation', async () => {
    reads(lobby())
    const room = await acceptInvitation(invitation, finch)
    expect(room.players.at(-1)).toMatchObject({ id: 'finch', name: 'Finch', isGuest: false })
    expect(db.sset).toHaveBeenCalledWith('room:ABCD', room, expect.anything())
    expect(db.settleRoomInvitations).toHaveBeenCalledWith('ABCD', 'finch')
  })

  it('returns to a seat taken another way without adding a second one', async () => {
    reads(withFinch())
    expect((await acceptInvitation(invitation, finch)).players).toHaveLength(2)
    expect(db.sset).not.toHaveBeenCalled()
    expect(db.settleRoomInvitations).toHaveBeenCalled()
  })

  it('keeps the invitation when someone else joins at the same moment', async () => {
    reads(lobby())
    db.sset.mockRejectedValue(Object.assign(new Error('stale'), { code: '40001' }))
    await expect(acceptInvitation(invitation, finch)).rejects.toThrow('Accept again')
    expect(db.settleRoomInvitations).not.toHaveBeenCalled()
  })

  it('keeps the invitation when the room cannot be read', async () => {
    db.sget.mockRejectedValue(new Error('offline'))
    db.getInvitationStatus.mockResolvedValue('pending')
    await expect(acceptInvitation(invitation, finch)).rejects.toThrow('Check your connection')
    expect(db.updateRoomInvitationStatus).not.toHaveBeenCalled()
  })

  it('does not seat someone whose invitation was canceled', async () => {
    reads(lobby(), null)
    await expect(acceptInvitation(invitation, finch)).rejects.toThrow('no longer open')
    expect(db.sset).not.toHaveBeenCalled()
  })
})
