// Presentation rules for a live matchup, shared by players, hosts and spectators.
// No React and no Supabase, so every view reaches the same answer.

// Columns for a matchup. Below 768px the phone value applies. Three combatants
// become full-width rows there, which leaves room for longer names.
export function matchupColumns(count) {
  if (count <= 1) return { phone: 1, wide: 1 }
  if (count === 3) return { phone: 1, wide: 3 }
  return { phone: 2, wide: count <= 4 ? 2 : 3 }
}

// One collapsed-card treatment for the whole matchup, so cards stay comparable.
// images holds one entry per combatant, empty where nothing is submitted.
export function portraitTreatment(images) {
  const drawn = images.filter(Boolean).length
  if (!drawn) return 'none'
  return drawn === images.length ? 'all' : 'some'
}

// Voting progress, and the picks the viewer may see. With blind voting only the
// count is public until every human player has picked. That covers who has picked
// as well as what they picked.
export function votingStatus(round, players, { blindVoting = false } = {}) {
  const picks = round.picks || {}
  const voters = players.filter(p => !p.isBot)
  const picked = voters.filter(p => picks[p.id])
  const hidden = blindVoting && picked.length < voters.length
  const pickers = {}
  if (!hidden) for (const p of picked) (pickers[picks[p.id]] ||= []).push(p.name)
  return { picked: picked.length, total: voters.length, hidden, pickers, pickedIds: hidden ? [] : picked.map(p => p.id) }
}

// The first trap in this matchup whose target is also here, or null.
export function sprungTrap(round, players) {
  for (const c of round.combatants) {
    const target = c.trapTarget && round.combatants.find(other => other.id === c.trapTarget.targetId)
    if (!target) continue
    const nameOf = id => players.find(p => p.id === id)?.name
    return {
      trapperPlayer: nameOf(c.ownerId) || c.ownerName || '?',
      trapperCombatant: c.name,
      targetPlayer: nameOf(target.ownerId) || c.trapTarget.targetOwnerName || '?',
      targetCombatant: target.name,
    }
  }
  return null
}

// Names of groups with two or more members in this matchup. groups maps a
// combatant id to its [{ id, name }].
export function civilWars(combatants, groups) {
  const members = {}
  for (const c of combatants) for (const g of groups[c.id] || []) {
    members[g.id] = { name: g.name, count: (members[g.id]?.count || 0) + 1 }
  }
  return Object.values(members).filter(g => g.count >= 2).map(g => g.name)
}
