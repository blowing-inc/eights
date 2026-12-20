// Presentation rules for a bracket. No React and no Supabase, so the live table,
// a replay and The Chronicles all draw the same picture.

export const FIELD_SIZES = [4, 8, 16, 32]

// The rounds of a stage, named by how many combatants are still in it.
export function stageName(index, fieldSize) {
  const left = fieldSize / 2 ** index
  if (left === 2) return 'Final'
  if (left === 4) return 'Semifinals'
  if (left === 8) return 'Quarterfinals'
  return index ? 'Last ' + left : 'Opening stage'
}

// One round of that stage, for a heading or a sentence.
export function roundName(round, fieldSize) {
  const stage = stageName(round.stage, fieldSize)
  if (stage === 'Final') return stage
  const one = { Semifinals: 'Semifinal', Quarterfinals: 'Quarterfinal', 'Opening stage': 'Opening round' }[stage]
  return one ? one + ' ' + (round.slot + 1) : stage + ', round ' + (round.slot + 1)
}

// Where a round sits when two sides meet at a central final. Rows count opening
// rounds, so a later round is centered between the two that feed it.
export function roundCell(round, fieldSize) {
  const stages = Math.log2(fieldSize)
  const isFinal = round.stage === stages - 1
  const rows = fieldSize / 4
  if (isFinal) return { side: 'center', column: stages, row: 1, span: rows }
  const perSide = fieldSize / 2 ** (round.stage + 2)
  const isLeft = round.slot < perSide
  const span = 2 ** round.stage
  return {
    side: isLeft ? 'left' : 'right',
    column: isLeft ? round.stage + 1 : 2 * stages - 1 - round.stage,
    row: (isLeft ? round.slot : round.slot - perSide) * span + 1,
    span,
  }
}

// Rounds grouped by stage, in play order. Every stage is present from the start.
export function stagesOf(rounds, fieldSize) {
  return Array.from({ length: Math.log2(fieldSize) }, (_, index) => ({
    index, name: stageName(index, fieldSize),
    rounds: rounds.filter(round => round.stage === index).sort((a, b) => a.slot - b.slot),
  }))
}

export const isResolved = round => Boolean(round?.winner || round?.draw || round?.merge)

// The form that left this round, which is not always one that entered it.
export function advancingForm(round) {
  const change = round.evolution || round.merge
  if (change?.toName) return { id: change.toId, name: change.toName, bio: change.toBio }
  return round.winner || null
}

// How many of each assignment everyone gets. Extras go to different players.
export function share(slots, players) {
  if (!players) return { each: 0, extra: 0 }
  return { each: Math.floor(slots / players), extra: slots % players }
}

// "2 or 3 combatants", for the lobby.
export function shareLabel(slots, players, noun) {
  const { each, extra } = share(slots, players)
  const plural = n => noun + (n === 1 ? '' : 's')
  if (!slots || !players) return 'no ' + plural(0)
  return extra ? each + ' or ' + (each + 1) + ' ' + plural(each + 1) : each + ' ' + plural(each)
}

// Slots players fill themselves under each arena source.
export function playerArenaSlots(settings) {
  if (settings.arenaSource === 'playlist') return 0
  return settings.arenaSource === 'mixed' ? settings.playerArenaCount : settings.arenaCount
}
