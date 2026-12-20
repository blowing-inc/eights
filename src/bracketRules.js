// Pure Brackets rules for reading a bracket back: settings, the road to the final,
// lineage credit and careers. No React and no Supabase.
// The database alone deals, advances, hides and corrects. See docs/brackets.md.
import { advancingForm, FIELD_SIZES, isResolved, playerArenaSlots, stageName } from './brackets/bracketLayout.js'
import { tiedCombatants } from './matchup.js'

export { advancingForm, FIELD_SIZES, isResolved, playerArenaSlots, roundName, stageName } from './brackets/bracketLayout.js'

export const isBracket = room => room?.mode === 'brackets'
export const isPublished = room => isBracket(room) && room.phase === 'ended' && room.endedReason === 'published'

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

/** The settings a fresh bracket starts with when the same table plays again. Nothing else carries over. */
export const nextBracketSettings = room => normalizeBracketSettings(room.settings)

// ─── Reading a bracket ────────────────────────────────────────────────────────

const roundById = (room, id) => (room.rounds || []).find(round => round.id === id)
const finalRound = room => (room.rounds || []).find(round => round.stage === Math.log2(room.settings.fieldSize) - 1)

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
 * Writing for someone else's combatant is listed apart and scores nothing.
 */
export function playerBracketCareer(rooms, playerId) {
  const played = (rooms || []).filter(room => isPublished(room) && !room.devMode &&
    (room.players || []).some(p => p.id === playerId && !p.isBot))
  const appearances = []
  const contributions = []
  for (const room of played) {
    for (const form of formsIn(room)) {
      if (form.ownerId !== playerId) continue
      const appearance = bracketAppearance(room, form.id)
      if (appearance) appearances.push({ ...appearance, id: form.id, name: form.name })
    }
    for (const round of room.rounds || []) {
      for (const [kind, change] of [['evolution', round.evolution], ['merge', round.merge], ['arena', round.arenaEvolution]]) {
        const owner = change?.ownerId ?? change?.primaryOwnerId
        const author = change?.authorId ?? change?.mergedBy
        if (change?.toId && author === playerId && owner !== playerId)
          contributions.push({ kind, id: change.toId, name: change.toName, roomId: room.id, code: room.code, createdAt: room.createdAt })
      }
    }
  }
  return {
    ...summarize(appearances), entered: played.length,
    appearances: appearances.sort(byNewest), contributions: contributions.sort(byNewest),
  }
}

// ─── Telling the story ────────────────────────────────────────────────────────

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
