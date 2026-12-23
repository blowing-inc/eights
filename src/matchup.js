// Presentation rules for a matchup, live or resolved, shared by every view of it.
// No React and no Supabase, so every view reaches the same answer.
import { roundResultFor } from './gameLogic.js'

// Columns for a matchup. Below 768px the phone value applies. Three combatants
// become full-width rows there, which leaves room for longer names.
export function matchupColumns(count) {
  if (count <= 1) return { phone: 1, wide: 1 }
  if (count === 3) return { phone: 1, wide: 3 }
  return { phone: 2, wide: count <= 4 ? 2 : 3 }
}

// The combatant a merger made, read from the round alone. Null without one, and for
// early records that never stored who it became.
export function mergedCombatant(round) {
  const merge = round?.merge
  if (!merge?.toId) return null
  // One player can own several parents. Two players can also share a name, so compare ids.
  const ids = merge.coOwnerIds || []
  const coOwnerNames = (merge.coOwnerNames || []).filter((_, i) => !ids[i] || (ids[i] !== merge.primaryOwnerId && ids.indexOf(ids[i]) === i))
  return { id: merge.toId, name: merge.toName, bio: merge.toBio, ownerId: merge.primaryOwnerId, ownerName: merge.primaryOwnerName, coOwnerNames }
}

// Who stands in front once a round has ended. Everyone else sinks back behind them.
// A merger puts who it made in front, then its parents, then anyone left out of it.
// Nobody does while it is live, or when every combatant came out the same.
export function matchupDepth(combatants, round) {
  const front = round ? combatants.filter(c => combatantResult(round, c.id)) : []
  const merged = mergedCombatant(round)
  if (merged) return [{ depth: 'merged', combatants: [merged] }, { depth: 'parents', combatants: front },
    { depth: 'back', combatants: combatants.filter(c => !front.includes(c)) }].filter(row => row.combatants.length)
  if (!front.length || front.length === combatants.length) return [{ combatants }]
  return [{ depth: 'front', combatants: front }, { depth: 'back', combatants: combatants.filter(c => !front.includes(c)) }]
}

// The order cards stand in when one winner takes the front: the winner in the middle,
// everyone else in round order at its sides.
export function coverflowOrder(combatants, frontId) {
  const others = combatants.filter(c => c.id !== frontId)
  const half = Math.floor(others.length / 2)
  return [...others.slice(0, half), combatants.find(c => c.id === frontId), ...others.slice(half)]
}

// Where a card stands, from how many places it is from the front. Fractions are a drag.
//   turn   -1 to 1, how far it has turned away to the left or right
//   past   places beyond that first turned one, also signed
//   layer  stacking order, highest in front
export function coverflowPlace(offset) {
  const turn = Math.max(-1, Math.min(1, offset))
  return { turn, past: offset - turn, layer: 50 - Math.round(Math.abs(offset) * 2) }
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

// The combatants who drew, in round order. Early rounds stored only draw: true,
// which meant everyone.
export function tiedCombatants(round) {
  if (!round.draw) return []
  const ids = round.draw.combatantIds
  return round.combatants.filter(c => !ids || ids.includes(c.id))
}

// How a round ended for one combatant: { tone, label, change }, or null for
// anyone who lost or was left out of a merge. This is a UI highlight badge, so
// losers intentionally return null while roundResultFor returns 'loss'.
export function combatantResult(round, id) {
  const result = roundResultFor(round, id)
  if (round.merge?.toId === id) return { tone: 'win', label: '⚡ New form' }
  if (!result || result === 'loss') return null
  if (round.winner) return { tone: 'win', label: '🏆 Winner', change: round.evolution }
  if (round.merge) return { tone: 'win', label: '⚡ Merged', change: round.merge }
  return result === 'win' ? { tone: 'win', label: '🤝 Advances' } : { tone: 'draw', label: '🤝 Draw' }
}
