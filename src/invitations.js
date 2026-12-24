import { playerColor } from './gameLogic.js'
import { activeSeat } from './roomNavigation.js'
import { getInvitationStatus, settleRoomInvitations, sget, sset, updateRoomInvitationStatus } from './supabase.js'

// What accepting an invitation does now. The list it was tapped in may be minutes old.
export function invitationOutcome(room, status, playerId) {
  if (activeSeat(room, playerId)) return 'seated'
  if (room?.phase !== 'lobby') return 'closed'
  if (status !== 'pending') return 'withdrawn'
  // The server gives a spectator no seat in the game they watch.
  return room.spectators?.some(s => s.id === playerId) ? 'watching' : 'join'
}

const REFUSALS = {
  closed: 'That game has already started or ended.',
  withdrawn: 'That invitation is no longer open. Ask the host for a new one.',
  watching: 'You are already watching this game, so you can’t join it as a player.',
}

// Takes the player's seat and resolves to the room. Rejects with a message to show them.
export async function acceptInvitation(invitation, player) {
  const [room, status] = await Promise.all([
    sget('room:' + invitation.room_id, { throwOnError: true }), getInvitationStatus(invitation.id),
  ]).catch(() => { throw new Error('Could not open the invitation. Check your connection and try again.') })
  const outcome = invitationOutcome(room, status, player.id)
  if (outcome === 'closed') await updateRoomInvitationStatus(invitation.id, 'declined')
  if (REFUSALS[outcome]) throw new Error(REFUSALS[outcome])
  if (outcome === 'join') {
    room.players.push({ id: player.id, name: player.name, color: playerColor(room.players.length), ready: false, isGuest: false })
    try {
      await sset('room:' + room.id, room, { quietOnCodes: ['40001'] })
    } catch (reason) {
      throw new Error(reason.code === '40001'
        ? 'The room changed while you were joining. Accept again.'
        : 'Could not join. Check your connection and try again.')
    }
  }
  await settleRoomInvitations(room.id, player.id)
  return room
}
