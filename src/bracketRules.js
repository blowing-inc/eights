// Pure Brackets rules for reading a bracket back: settings, the road to the final,
// lineage credit and careers. No React and no Supabase.
// The database alone deals, advances, hides and corrects. See docs/brackets.md.
import { FIELD_SIZES, playerArenaSlots, stageName } from './brackets/bracketLayout.js'
import { championsOf, finalRound, isPublished, isResolved, runnerUpOf } from './bracketStory.js'
import { tiedCombatants } from './matchup.js'

export { FIELD_SIZES, playerArenaSlots, roundName, stageName } from './brackets/bracketLayout.js'
export { advancingForm, bracketHeadline, championsOf, isBracket, isPublished, isResolved, runnerUpOf } from './bracketStory.js'

// ─── Settings ─────────────────────────────────────────────────────────────────

export const MAX_ARENAS = 64
export const defaultBracketSettings = {
  fieldSize: 16, arenaCount: 8, arenaSource: 'players', playerArenaCount: 4, playlistId: null, playlistName: null,
  arenaDeal: 'stage', revealField: 'announce', hideArenaPool: false,
  isPublic: false, spectatorsAllowed: true, anonymousCombatants: false, blindVoting: false, biosRequired: false,
  allowEvolutions: true, arenaEvolutionEnabled: false, allowMerges: true,
}

const oneOf = (value, choices, fallback) => choices.includes(value) ? value : fallback
const within = (value, min, max, fallback) => Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : fallback

/** Bracket settings with defaults applied and every choice within its limits. */
export function normalizeBracketSettings(settings) {
  const s = { ...defaultBracketSettings, ...settings }
  const fieldSize = oneOf(s.fieldSize, FIELD_SIZES, 16)
  const arenaSource = oneOf(s.arenaSource, ['players', 'playlist', 'mixed'], 'players')
  // A mixed pool needs at least one arena from each source.
  const arenaCount = within(settings?.arenaCount, arenaSource === 'mixed' ? 2 : 1, MAX_ARENAS, fieldSize / 2)
  return {
    ...s, fieldSize, arenaSource, arenaCount,
    playerArenaCount: within(s.playerArenaCount, 1, Math.max(1, arenaCount - 1), 1),
    arenaDeal: oneOf(s.arenaDeal, ['stage', 'exhaust', 'random'], 'stage'),
    revealField: oneOf(s.revealField, ['announce', 'meet'], 'announce'),
  }
}

/** The default pool is half the field, so it follows the field until the host picks another number. */
export function withFieldSize(settings, fieldSize) {
  const followed = settings.arenaCount === settings.fieldSize / 2
  return normalizeBracketSettings({ ...settings, fieldSize, arenaCount: followed ? fieldSize / 2 : settings.arenaCount })
}

/**
 * What has to change before a Playlist can fill its share of the pool, or null.
 * Leave size undefined while it is still loading.
 */
export function playlistProblem(settings, size) {
  const need = settings.arenaCount - playerArenaSlots(settings)
  if (!need) return null
  if (!settings.playlistId) return { kind: 'missing', need }
  return size !== undefined && size < need ? { kind: 'small', have: size, need } : null
}

// ─── Reading a bracket ────────────────────────────────────────────────────────

const roundById = (room, id) => (room.rounds || []).find(round => round.id === id)

/**
 * The rounds and forms behind one form at the end of one round.
 * Follows slots instead of IDs alone, because a merge brings two paths together.
 */
function walkBack(room, round, formId, visit) {
  const change = round.evolution || round.merge
  const entrants = change?.toId === formId ? round.merge?.fromIds || [change.fromId] : [formId]
  visit(round, entrants)
  for (const id of entrants) {
    const fed = round.entrants?.find(entrant => entrant.combatantId === id)
    const earlier = fed?.fromRoundId && roundById(room, fed.fromRoundId)
    if (earlier) walkBack(room, earlier, id, visit)
  }
}

/** The champion's rounds in play order, including both sides of any merge on the way. */
export function championPath(room, formId = championsOf(room)[0]?.id) {
  const final = finalRound(room)
  if (!formId || !isResolved(final)) return []
  const rounds = new Set()
  walkBack(room, final, formId, round => rounds.add(round))
  return [...rounds].sort((a, b) => a.number - b.number)
}

/** Earlier forms that led to a champion. They are part of the lineage, never champions themselves. */
export function championLineage(room) {
  const champions = championsOf(room)
  const ancestors = new Set()
  for (const champion of champions) walkBack(room, finalRound(room), champion.id, (_, ids) => ids.forEach(id => ancestors.add(id)))
  champions.forEach(champion => ancestors.delete(champion.id))
  return ancestors
}

// ─── Careers ──────────────────────────────────────────────────────────────────

function outcomeFor(round, id) {
  if (round.winner) return round.winner.id === id ? 'win' : 'loss'
  if (!tiedCombatants(round).some(c => c.id === id)) return null
  return round.drawOutcome === 'all_advance' ? 'win' : 'draw'
}

/**
 * How far one form went in one bracket, or null if it never appeared.
 * A form counts only for what it did itself. Winning as Steve and then evolving
 * gives Steve the win, and only the new form whatever comes after.
 */
export function bracketAppearance(room, id) {
  const fought = (room.rounds || []).filter(round => isResolved(round) && round.combatants?.some(c => c.id === id))
  const isChampion = championsOf(room).some(form => form.id === id)
  if (!fought.length && !isChampion) return null
  const size = room.settings.fieldSize
  const last = fought.at(-1)
  const stage = last ? last.stage : Math.log2(size) - 1
  const tally = { win: 0, loss: 0, draw: 0 }
  for (const round of fought) {
    const outcome = outcomeFor(round, id)
    if (outcome) tally[outcome]++
  }
  const isFinal = stage === Math.log2(size) - 1
  const next = last && (last.evolution?.fromId === id ? last.evolution : last.merge?.fromIds?.includes(id) ? last.merge : null)
  return {
    roomId: room.id, code: room.code, createdAt: room.createdAt, fieldSize: size, stage, stageName: stageName(stage, size),
    wins: tally.win, losses: tally.loss, draws: tally.draw,
    // Rounds short of the title, so brackets of different sizes compare fairly.
    toFinal: Math.log2(size) - 1 - stage,
    reachedFinal: isFinal && fought.length > 0, isChampion,
    isCoChampion: isChampion && championsOf(room).length > 1,
    isRunnerUp: runnerUpOf(room)?.id === id,
    isLineage: !isChampion && championLineage(room).has(id),
    became: next ? { id: next.toId, name: next.toName, merged: next === last.merge } : null,
  }
}

/** What to call an appearance. The stage it reached, unless the final gave it a better name. */
export function finishLabel(appearance) {
  if (appearance.isCoChampion) return 'Co-champion'
  if (appearance.isChampion) return 'Champion'
  return appearance.isRunnerUp ? 'Runner-up' : appearance.stageName
}

const rank = a => a.isChampion ? -2 : a.isRunnerUp ? -1 : a.toFinal

function summarize(appearances) {
  const sum = key => appearances.reduce((total, a) => total + a[key], 0)
  const best = [...appearances].sort((a, b) => rank(a) - rank(b))[0]
  return {
    entered: new Set(appearances.map(a => a.roomId)).size,
    wins: sum('wins'), losses: sum('losses'), draws: sum('draws'),
    finals: new Set(appearances.filter(a => a.reachedFinal).map(a => a.roomId)).size,
    championships: new Set(appearances.filter(a => a.isChampion).map(a => a.roomId)).size,
    bestFinish: best ? finishLabel(best) : null,
  }
}

const byNewest = (a, b) => (b.createdAt || 0) - (a.createdAt || 0)

/** One form's published brackets. Early ends and rooms still playing give no credit. */
export function bracketCareer(rooms, combatantId) {
  const appearances = (rooms || []).filter(room => isPublished(room) && !room.devMode)
    .map(room => bracketAppearance(room, combatantId)).filter(Boolean).sort(byNewest)
  return { ...summarize(appearances), appearances }
}

function formsIn(room) {
  const forms = new Map()
  for (const round of room.rounds || []) {
    for (const c of round.combatants || []) if (!forms.has(c.id)) forms.set(c.id, { id: c.id, name: c.name, ownerId: c.ownerId })
    const { evolution, merge } = round
    if (evolution?.toId) forms.set(evolution.toId, { id: evolution.toId, name: evolution.toName, ownerId: evolution.ownerId })
    if (merge?.toId) forms.set(merge.toId, { id: merge.toId, name: merge.toName, ownerId: merge.primaryOwnerId })
  }
  return [...forms.values()]
}

/**
 * A player's published brackets, through the combatants they created.
 * Sitting at the table counts as entering, even with no assignments.
 * Removed players (left: true) with no appearances or contributions are excluded.
 * Writing for someone else's combatant is listed apart and scores nothing.
 */
export function playerBracketCareer(rooms, playerId) {
  const played = (rooms || []).filter(room => isPublished(room) && !room.devMode &&
    (room.players || []).some(p => p.id === playerId && !p.isBot))
  const appearances = []
  const contributions = []
  let entered = 0
  for (const room of played) {
    const roomAppearances = []
    const roomContributions = []
    for (const form of formsIn(room)) {
      if (form.ownerId !== playerId) continue
      const appearance = bracketAppearance(room, form.id)
      if (appearance) roomAppearances.push({ ...appearance, id: form.id, name: form.name })
    }
    for (const round of room.rounds || []) {
      for (const [kind, change] of [['evolution', round.evolution], ['merge', round.merge], ['arena', round.arenaEvolution]]) {
        const owner = change?.ownerId ?? change?.primaryOwnerId
        const author = change?.authorId ?? change?.mergedBy
        if (change?.toId && author === playerId && owner !== playerId)
          roomContributions.push({ kind, id: change.toId, name: change.toName, roomId: room.id, code: room.code, createdAt: room.createdAt })
      }
    }
    const submitted = (room.rounds || []).some(round =>
      round.combatants?.some(c => c.submittedBy === playerId))
    appearances.push(...roomAppearances)
    contributions.push(...roomContributions)
    const seat = (room.players || []).find(p => p.id === playerId && !p.isBot)
    if (!seat?.left || submitted || roomAppearances.length > 0 || roomContributions.length > 0) entered++
  }
  return {
    ...summarize(appearances), entered,
    appearances: appearances.sort(byNewest), contributions: contributions.sort(byNewest),
  }
}
