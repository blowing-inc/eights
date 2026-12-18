// Project only for display and export. Never write a filtered roster to a room.
export function revealedHistory(room) {
  if (room.phase === 'ended') return room
  const rounds = (room.rounds || []).slice(0, room.currentRound)
  const seen = new Set(rounds.flatMap(r => (r.combatants || []).map(c => c.id)))
  function revealedFighter(c) {
    return c?.trapTarget && !seen.has(c.trapTarget.targetId) ? { ...c, trapTarget: null } : c
  }
  const combatants = Object.fromEntries(Object.entries(room.combatants || {}).map(([id, roster]) =>
    [id, roster.filter(c => seen.has(c.id)).map(revealedFighter)]))
  return {
    ...room, drafts: undefined, combatants,
    rounds: rounds.map(rd => ({
      ...rd, combatants: (rd.combatants || []).map(revealedFighter), winner: revealedFighter(rd.winner),
    })),
  }
}
