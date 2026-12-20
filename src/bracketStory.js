// How a bracket ended, in the few rules every screen needs. Pure, with no React and no Supabase.
// The home screen loads this at startup, so settings, lineage and careers stay in bracketRules.js.
import { tiedCombatants } from './matchup.js'

export const isBracket = room => room?.mode === 'brackets'
export const isPublished = room => isBracket(room) && room.phase === 'ended' && room.endedReason === 'published'

export const isResolved = round => Boolean(round?.winner || round?.draw || round?.merge)

// The form that left this round, which is not always one that entered it.
export function advancingForm(round) {
  const change = round.evolution || round.merge
  if (change?.toName) return { id: change.toId, name: change.toName, bio: change.toBio }
  return round.winner || null
}

export const finalRound = room => (room.rounds || []).find(round => round.stage === Math.log2(room.settings.fieldSize) - 1)

/** Every form that left the final with the title: one champion, or both finalists after a draw. */
export function championsOf(room) {
  const final = finalRound(room)
  if (!final || !isResolved(final)) return []
  const form = advancingForm(final)
  if (form) return [form]
  return tiedCombatants(final).map(({ id, name, bio }) => ({ id, name, bio }))
}

/** The defeated finalist. A merge or a draw leaves nobody in second place. */
export function runnerUpOf(room) {
  const final = finalRound(room)
  return final?.winner ? final.combatants.find(c => c.id !== final.winner.id) || null : null
}

const pair = names => names.join(' and ')

/** One line on how a bracket ended, for lists and shared links. */
export function bracketHeadline(room) {
  if (room.phase === 'ended' && room.endedReason !== 'published') return 'Ended early. No champion was crowned.'
  if (!isPublished(room)) return room.phase === 'review' ? 'The championship is under review.' : 'Still being played.'
  const champions = championsOf(room)
  const final = finalRound(room)
  if (champions.length > 1) return pair(champions.map(c => c.name)) + ' share the championship.'
  const name = champions[0].name
  if (final.merge) return pair(final.merge.fromNames || []) + ' merged into ' + name + ' and won it all.'
  const beaten = runnerUpOf(room)?.name
  return final.evolution ? `${final.winner.name} beat ${beaten} in the final and became ${name}.` : `${name} beat ${beaten} in the final.`
}
