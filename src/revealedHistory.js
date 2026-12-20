// Sheet history stores only an ID. Rebuild unpublished forms after Back/Forward.
export function transformationRecord(room, id) {
  if (!id) return
  // The server already leaves everything hidden out of a bracket.
  const rounds = room.mode === 'brackets' ? room.rounds || [] : (room.rounds || []).slice(0, room.currentRound)
  const event = rounds.flatMap(r => [r.evolution, r.merge]).find(change => change?.toId === id)
  if (!event) return
  return {
    id, name: event.toName, bio: event.toBio,
    ownerId: event.ownerId ?? event.primaryOwnerId,
    ownerName: event.ownerName ?? event.primaryOwnerName,
  }
}

// Project only for display and export. Never write a filtered roster to a room.
export function revealedHistory(room) {
  if (room.phase === 'ended' || room.mode === 'brackets') return room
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
