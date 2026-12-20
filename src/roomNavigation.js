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
