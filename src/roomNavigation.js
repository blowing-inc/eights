// Stored games use "voting". Earlier clients also used "vote".
export function roomScreen(phase) {
  switch (phase) {
    case 'lobby': return 'lobby'
    case 'draft': return 'draft'
    case 'battle': return 'round'
    case 'vote':
    case 'voting': return 'vote'
    default: return null
  }
}

export function activeSeat(game, playerId) {
  if (!game || game.nextRoomId || !roomScreen(game.phase)) return null
  return game.players?.find(p => !p.isBot && p.id === playerId) ?? null
}
