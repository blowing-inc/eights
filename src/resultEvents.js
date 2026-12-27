// What just changed at the table, and which result, if any, it watched land. No React and no browser, so
// Classic, spectating and Brackets all reach the same answer.
import { isBracket, isResolved } from './bracketStory.js'
import { roomScreen } from './roomNavigation.js'

// An affected Brackets round still carries its old result, but it is open again.
const hasResult = (room, round) => isBracket(room) ? isResolved(round) && round.status !== 'affected' : Boolean(round.winner || round.draw)

// Names one resolution. Undo in Classic deals a new round. In Brackets it raises
// voteNumber. resolvedAt can come from a player's device, so it is only ever compared.
export const resultKey = round => [round.id, round.voteNumber, round.resolvedAt, round.merge?.toId].filter(Boolean).join(':')

// Identifies the currently displayed resolved result on the table (room, round, and
// outcome), or null when nothing is decided. Keeps status announcements stable across
// unrelated updates (chat, reactions, portraits) while clearing on undo, replacement,
// correction, or room change.
export function currentResultKey(room) {
  const round = room?.rounds?.find(r => r.number === room.currentRound)
  if (!round || !hasResult(room, round)) return null
  const draw = round.draw
    ? `${round.drawOutcome || 'draw'}:${round.draw === true ? 'all' : round.draw.combatantIds.join(',')}`
    : ''
  return [
    room.id,
    room.currentRound,
    round.id,
    round.voteNumber ?? '',
    round.winner?.id ?? '',
    round.winner?.name ?? '',
    draw,
    round.merge?.toId ?? '',
    round.merge?.toName ?? '',
    round.evolution?.toId ?? '',
    round.evolution?.toName ?? '',
  ].join(':')
}

// True once the round on the table has nothing decided, as after an undo.
export const isUndecided = room => currentResultKey(room) === null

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

// Who sits at the table before play, and how far along each of them is.
function seats(room) {
  return JSON.stringify((room.players || []).map(p => {
    const work = room.draft?.players?.find(row => row.playerId === p.id)
    return [p.id, p.left, p.ready, room.combatants?.[p.id]?.length, work?.assigned, work?.submitted]
  }))
}

// Compares two states of one room and names the one thing worth moving for.
//   result  the round on the table was decided. Carries newResult's answer.
//   undo    a result was taken back
//   step    the table moved to another round or phase. isNewRound tells which.
//   seats   someone joined, left or locked in before play
// null for everything else: a first look, chat, picks, reactions, edits and corrections.
export function tableChange(before, after) {
  if (!before || !after || before.id !== after.id) return null
  const result = newResult(before, after)
  if (result) return { kind: 'result', result }
  const last = before.rounds?.find(r => r.number === before.currentRound)
  const now = last && after.rounds?.find(r => r.id === last.id)
  if (last && hasResult(before, last) && !(now && hasResult(after, now))) return { kind: 'undo' }
  const isNewRound = before.currentRound !== after.currentRound
  if (isNewRound || roomScreen(before.phase) !== roomScreen(after.phase)
    || (isBracket(after) && before.phase !== after.phase)) return { kind: 'step', isNewRound }
  return ['lobby', 'draft'].includes(after.phase) && seats(before) !== seats(after) ? { kind: 'seats' } : null
}
