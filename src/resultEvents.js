// Which result, if any, the table just watched land. No React and no browser, so
// Classic, spectating and Brackets all reach the same answer.
import { isBracket, isResolved } from './bracketStory.js'

// An affected Brackets round still carries its old result, but it is open again.
const hasResult = (room, round) => isBracket(room) ? isResolved(round) && round.status !== 'affected' : Boolean(round.winner || round.draw)

// Names one resolution. Undo in Classic deals a new round. In Brackets it raises
// voteNumber. resolvedAt can come from a player's device, so it is only ever compared.
export const resultKey = round => [round.id, round.voteNumber, round.resolvedAt, round.merge?.toId].filter(Boolean).join(':')

// True once the round on the table has nothing decided, as after an undo.
export function isUndecided(room) {
  const round = room?.rounds?.find(r => r.number === room.currentRound)
  return !round || !hasResult(room, round)
}

function resultKind(round) {
  if (round.merge) return 'merge'
  if (round.winner) return 'winner'
  return round.drawOutcome === 'all_advance' ? 'advance' : 'draw'
}

// Compares two states of one room. Returns { key, kind, round } when exactly the round
// on the table went from unresolved to resolved, and null for anything less certain:
// a first look, a correction, a repair written down later, or several changes at once.
export function newResult(before, after) {
  if (!before || !after || before.id !== after.id || before.currentRound !== after.currentRound) return null
  const round = after.rounds?.find(r => r.number === after.currentRound)
  const earlier = round && before.rounds?.find(r => r.id === round.id)
  if (!earlier || hasResult(before, earlier) || !hasResult(after, round) || round.isRevision) return null
  return { key: resultKey(round), kind: resultKind(round), round }
}
