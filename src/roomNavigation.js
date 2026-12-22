// Stored games use "voting". Earlier clients also used "vote".
// React can batch a round result and the next matchup into one render.
// Keep explicit navigation outside the game, including spectator and login.
export function gameScreen(requested, room) {
  return ['lobby', 'draft', 'round', 'vote'].includes(requested)
    ? roomScreen(room?.phase) || requested
    : requested
}

// Every phase someone can return to. Brackets has its own phases after the draft.
export const LIVE_PHASES = ['lobby', 'draft', 'battle', 'vote', 'voting', 'opening', 'play', 'review']

export function roomScreen(phase) {
  switch (phase) {
    case 'lobby': return 'lobby'
    case 'draft': return 'draft'
    case 'battle': return 'round'
    case 'vote':
    case 'voting': return 'vote'
    case 'opening':
    case 'play':
    case 'review': return 'bracket'
    default: return null
  }
}

export function activeSeat(game, playerId) {
  if (!game || game.nextRoomId || !roomScreen(game.phase)) return null
  // A player who left a bracket keeps their place in its story, but not at the table.
  return game.players?.find(p => !p.isBot && !p.left && p.id === playerId) ?? null
}

// Whether an ended-game link should offer to join an active continuation room.
// Seated players (in the ended game or the continuation) can follow; strangers only if it is an open lobby.
export function canOfferContinuation(room, nextRoom, playerId) {
  if (!nextRoom || !roomScreen(nextRoom.phase) || nextRoom.nextRoomId) return false
  const hadSeat = (room?.players || []).some(p => p.id === playerId && !p.left)
    || (nextRoom.players || []).some(p => p.id === playerId && !p.left)
  return Boolean(hadSeat || nextRoom.phase === 'lobby')
}

// Walk nextRoomId links to find the live continuation, guarding against cycles and long chains.
// Errors thrown by loadRoom propagate so callers can distinguish lookup failures from missing rooms.
export async function findActiveContinuation(room, loadRoom, maxHops = 20) {
  let cursor = room
  const seen = new Set(room?.id ? [room.id] : [])
  for (let hop = 0; hop < maxHops && cursor?.nextRoomId; hop++) {
    const nextId = cursor.nextRoomId
    if (seen.has(nextId)) return null
    seen.add(nextId)
    const next = await loadRoom(nextId)
    if (!next) return null
    if (roomScreen(next.phase) && !next.nextRoomId) return next
    cursor = next
  }
  return null
}
