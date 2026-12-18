// Stored games use "voting". Earlier clients also used "vote".
// React can batch a round result and the next matchup into one render.
// Keep explicit navigation outside the game, including spectator and login.
export function gameScreen(requested, room) {
  return ['lobby', 'draft', 'round', 'vote'].includes(requested)
    ? roomScreen(room?.phase) || requested
    : requested
}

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
