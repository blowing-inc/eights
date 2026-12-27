// Pure game logic — core state transitions, draft mechanics, player utilities,
// room settings, bot generation, and series standings.
// No React, no Supabase imports — all functions are deterministic given their inputs.
//
// Extracted modules (not owned here):
//   lineage.js   — combatant ancestry, active-form resolution, evolution story
//   awards.js    — superlatives and computed achievements
//   narrative.js — ticker messages and flavor copy
import { buildActiveFormMap, applyActiveFormMap } from './lineage.js'

// ─── Utilities ────────────────────────────────────────────────────────────────

export function uid() { return Math.random().toString(36).slice(2, 9) }

export function joinNames(names) {
  if (!names || names.length === 0) return 'unknown'
  if (names.length <= 2) return names.join(' and ')
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`
}

export function initials(name) {
  return name.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2)
}

export const COLORS = ['#7F77DD','#1D9E75','#D85A30','#378ADD','#D4537E','#639922','#BA7517','#E24B4A']
export function playerColor(idx) { return COLORS[idx % COLORS.length] }

// ─── Room settings ───────────────────────────────────────────────────────────

/**
 * Returns a settings object with all defaults applied.
 * Call this whenever you need to read settings from a room — handles rooms
 * created before any given setting existed.
 */
export function normalizeRoomSettings(settings) {
  return {
    rosterSize:           8,
    spectatorsAllowed:    true,
    anonymousCombatants:  false,
    blindVoting:          false,
    biosRequired:         false,
    allowEvolutions:      true,
    allowDraws:           true,
    allowMerges:          true,
    arenaMode:            'none',
    arenaConfig:          null,
    arenaEvolutionEnabled: false,
    isPublic:             false,
    tone:                 null,
    ...settings,
  }
}

/**
 * Resolves the tone for a game at draft start.
 * Prefers an explicitly set game-level tone over the parent season's tone.
 * Returns null if neither has a tone set.
 */
export function resolveTone(game, season) {
  return game?.settings?.tone ?? season?.tone ?? null
}

/**
 * Derives a display tone for a season or series by comparing the snapshotted
 * room.tone across all games in the container.
 *
 * Returns:
 *   { type: 'consistent', tags: string[], premise: string | null }
 *     when all games with a tone share identical tag sets
 *   { type: 'varied' }
 *     when tone tags differ across any games
 *   null
 *     when no games had tone set
 */
export function computeSeasonToneDisplay(rooms) {
  const toned = (rooms || []).filter(r => r.tone?.tags?.length > 0)
  if (toned.length === 0) return null

  const fingerprint = r => [...r.tone.tags].sort().join('\0')
  const first = fingerprint(toned[0])
  const consistent = toned.every(r => fingerprint(r) === first)

  if (!consistent) return { type: 'varied' }

  const sorted = [...toned].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  const premise = sorted.find(r => r.tone.premise)?.tone.premise ?? null

  return { type: 'consistent', tags: toned[0].tone.tags, premise }
}

/**
 * Builds a round.arena snapshot from an arena DB record.
 * Maps arena.bio → description and arena.rules → houseRules per the schema contract.
 */
export function buildArenaSnapshot(arena) {
  return {
    id:          arena.id,
    name:        arena.name,
    description: arena.bio   || '',
    houseRules:  arena.rules || null,
    tags:        arena.tags  || [],
  }
}

/**
 * The arena a playlist delivers for a round. An evolved arena takes over only its own
 * slot, so the rest of the playlist still plays and the new form waits for its next turn.
 */
export function playlistArena(arenas, rounds, roundNumber) {
  if (!arenas?.length) return null
  const slot = number => (number - 1) % arenas.length
  return (rounds || [])
    .filter(round => round.arenaEvolution && round.number < roundNumber && slot(round.number) === slot(roundNumber))
    // Matching the arena keeps an edited playlist from giving a slot another arena's new form.
    .reduce((arena, round) => round.arena?.id === arena.id ? round.arenaEvolution.snapshot : arena, arenas[slot(roundNumber)])
}

// ─── Dev helpers ─────────────────────────────────────────────────────────────

// Instant dummy roster for dev mode draft screen
export const DEV_ROSTER_NAMES = [
  'Dumpster Fire', 'Spreadsheet Phantom', 'Generic Protagonist',
  'Tuesday', 'Partially Hydrated Raisin', 'Sentient Parking Ticket',
  'Discount Wizard', 'A Strongly Worded Email',
  'Cursed Footnote', 'Mild Inconvenience', 'Unlicensed Philosopher', 'The Concept Of Monday',
]
export const DEV_ROSTER_BIOS = [
  'Moves fast and breaks things. Mostly themselves.',
  'Haunts corporate hallways. Unknown motives.',
  'Technically the hero. Nobody asked.',
  'Unremarkable day. Exceptional fighter.',
  'Once powerful. Now just wrinkly.',
  'Cannot be appealed. Cannot be ignored.',
  'Studied the blade. Briefly.',
  'Will not be cc\'d on the outcome.',
  'Found in the appendix. Should have stayed there.',
  'Not a threat. Somehow always a threat.',
  'Has opinions. Too many opinions.',
  'Responsible for everything. Accountable to no one.',
]

/**
 * Simulates all remaining rounds of a game to completion.
 * Picks a random winner for each unplayed round.
 * Returns the fully updated room object (does not write to DB).
 */
export function simulateGameToEnd(room) {
  const totalRounds = totalRoundsFor(room)
  let updated = JSON.parse(JSON.stringify(room))

  // If the current round is already open (exists but has no winner), resolve it first.
  // Otherwise start from the next round.
  const currentRoundObj = updated.currentRound > 0 ? updated.rounds[updated.currentRound - 1] : null
  const startFrom = currentRoundObj && !currentRoundObj.winner && !currentRoundObj.draw
    ? updated.currentRound
    : updated.currentRound + 1

  for (let roundNum = startFrom; roundNum <= totalRounds; roundNum++) {
    // For the in-progress round, use the combatants already stored on it.
    // For new rounds, derive from roster position.
    const isCurrentRound = roundNum === updated.currentRound && updated.rounds[roundNum - 1]
    const matchup = isCurrentRound
      ? updated.rounds[roundNum - 1].combatants
      : matchupForRound(updated, roundNum)

    if (!matchup.length) break
    const winner = matchup[Math.floor(Math.random() * matchup.length)]
    const roundId = isCurrentRound ? updated.rounds[roundNum - 1].id : uid()

    updated.combatants = applyWinner(updated, { id: roundId, combatants: matchup }, winner.id)

    if (isCurrentRound) {
      // Resolve the open round in-place
      updated.rounds[roundNum - 1] = { ...updated.rounds[roundNum - 1], winner }
    } else {
      updated.rounds = [...updated.rounds, { id: roundId, number: roundNum, combatants: matchup, picks: {}, winner, createdAt: Date.now() }]
      updated.currentRound = roundNum
    }
  }

  updated.phase = 'battle'
  return updated
}

// ─── Bot data ─────────────────────────────────────────────────────────────────

export const BOT_COMBATANTS = [
  ['Lorem Ipsum','Dolor Sit','Amet Consectetur','Adipiscing Elit','Sed Do Eiusmod','Tempor Incididunt','Ut Labore','Et Dolore'],
  ['Magna Aliqua','Enim Minim','Veniam Quis','Nostrud Exercit','Ullamco Laboris','Nisi Aliquip','Ex Ea Commodo','Consequat Duis'],
]
export const BOT_BIOS = [
  'Forged in the fires of placeholder text, their power is unknowable.',
  'Ancient beyond reckoning. Meaning: disputed.',
  'Transcends the concept of biography.',
  'Once defeated a semicolon in single combat.',
  'No bio. Only vibes.',
  'Their origin story is redacted for legal reasons.',
  'Exists primarily as a rhetorical device.',
  'Lorem ipsum dolor sit amet — this IS their bio.',
]

/**
 * Creates combatant objects for a bot player from the predefined template lists.
 * rosterSize controls how many are created (default 8).
 * idFn is injectable so tests can use deterministic IDs.
 */
export function makeBotCombatants(botIdx, botId, botName, { rosterSize = 8, idFn = uid } = {}) {
  return BOT_COMBATANTS[botIdx % 2].slice(0, rosterSize).map((name, i) => ({
    id: idFn(), name, bio: BOT_BIOS[i % BOT_BIOS.length],
    ownerId: botId, ownerName: botName,
    isBot: true, wins: 0, losses: 0, draws: 0, battles: [],
  }))
}

/** Creates count bot player objects (max 2 named bots, rest get generic names). */
export function makeBots(count = 2) {
  return Array.from({ length: count }, (_, i) => ({
    id: 'bot_' + i,
    name: ['Bot Alpha', 'Bot Beta'][i] || 'Bot ' + i,
    color: playerColor(i + 1),
    ready: true,
    isBot: true,
  }))
}

// ─── Draft logic ──────────────────────────────────────────────────────────────

/**
 * Returns true if the slot at slotIndex "contains" the given prevWinner —
 * matching by name (case-insensitive) OR by global combatant id.
 */
export function slotMatchesPrevWinner(names, globalIds, slotIndex, prevWinner) {
  const name = (names[slotIndex] || '').trim().toLowerCase()
  const gid  = globalIds[slotIndex] || null
  return name === prevWinner.name.toLowerCase() || (gid !== null && gid === prevWinner.id)
}

/**
 * Returns true when every prevWinner has been placed in at least one draft slot.
 */
export function areAllPrevWinnersPlaced(prevWinners, names, globalIds) {
  return prevWinners.every(w =>
    names.some((_, i) => slotMatchesPrevWinner(names, globalIds, i, w))
  )
}

/**
 * Returns the subset of prevWinners that have NOT been placed in any draft slot.
 */
export function getUnplacedWinners(prevWinners, names, globalIds) {
  return prevWinners.filter(w =>
    !names.some((_, i) => slotMatchesPrevWinner(names, globalIds, i, w))
  )
}

/**
 * Constructs a single combatant object from draft form inputs.
 * Reuses globalId when provided (stats accumulate across games).
 * idFn is injectable for deterministic test IDs.
 */
export function buildCombatantFromDraft(name, bio, globalId, ownerId, ownerName, idFn = uid) {
  return {
    id: globalId || idFn(),
    name: name.trim(),
    bio: bio.trim(),
    ownerId,
    ownerName,
    wins: 0, losses: 0, draws: 0, battles: [],
  }
}

// Upserts can succeed before the room revision check rejects a lock.
// Remember generated IDs only, never a selection from another player's roster.
export function prepareDraftLock({ names, bios, globalIds, traps }, playerId, ownerName, previous = [], idFn = uid) {
  const retrySlots = []
  const combatants = names.map((name, i) => {
    const retryId = previous[i]?.name === name.trim() ? previous[i].id : null
    const fighter = buildCombatantFromDraft(name, bios[i], globalIds[i] || retryId, playerId, ownerName, idFn)
    if (!globalIds[i]) retrySlots[i] = { name: fighter.name, id: fighter.id }
    if (traps[i]) fighter.trapTarget = traps[i]
    return fighter
  })
  return { combatants, retrySlots }
}

/**
 * Returns 0-based slot indices in myCombatants whose id is already locked in
 * by another player in roomCombatants or reserved as another active non-bot
 * player's returning champion in prevWinners.
 */
export function findConflictingDraftSlots(myCombatants, roomCombatants, playerId, { prevWinners, players } = {}) {
  const takenIds = new Set()
  for (const [pid, list] of Object.entries(roomCombatants || {})) {
    if (pid === playerId || !Array.isArray(list)) continue
    for (const c of list) {
      if (c?.id) takenIds.add(c.id)
    }
  }
  if (prevWinners) {
    const activeIds = Array.isArray(players)
      ? new Set(players.filter(p => p && !p.isBot).map(p => p.id))
      : null
    const myChampionIds = new Set(
      (Array.isArray(prevWinners[playerId]) ? prevWinners[playerId] : [])
        .map(w => w?.id)
        .filter(Boolean)
    )
    for (const [pid, list] of Object.entries(prevWinners)) {
      if (pid === playerId || !Array.isArray(list)) continue
      if (activeIds && !activeIds.has(pid)) continue
      for (const w of list) {
        if (w?.id && !myChampionIds.has(w.id)) takenIds.add(w.id)
      }
    }
  }
  const conflicts = []
  ;(myCombatants || []).forEach((c, i) => {
    if (c?.id && takenIds.has(c.id)) conflicts.push(i)
  })
  return conflicts
}

/**
 * Returns true when every real (non-bot) player has exactly rosterSize combatants submitted.
 * combatants map must already include the current player's freshly submitted list.
 */
export function isDraftComplete(players, combatants, rosterSize = 8) {
  return players.filter(p => !p.isBot).every(p => (combatants[p.id] || []).length === rosterSize)
}

/** The fewest players a game can start with, whether everyone drafted or the host starts without some. */
export const MIN_PLAYERS = 2

/**
 * Returns the lobby room moved on to the draft, or null when it can no longer start:
 * it already left the lobby, or too few players are still seated.
 */
export function startDraft(room, tone) {
  if (room.phase !== 'lobby' || room.players.length < MIN_PLAYERS) return null
  return { ...room, phase: 'draft', tone }
}

/**
 * Returns the draft room moved on to the rounds without the players who have not locked in,
 * or null when it already moved on or too few rosters are still locked.
 */
export function startWithReadyPlayers(room) {
  const { rosterSize } = normalizeRoomSettings(room.settings)
  if (room.phase !== 'draft' || getReadyPlayerCount(room.players, room.combatants, rosterSize) < MIN_PLAYERS) return null
  return { ...room, phase: 'battle' }
}

/** How many real players have submitted their full roster. */
export function getReadyPlayerCount(players, combatants, rosterSize = 8) {
  return players.filter(p => !p.isBot && (combatants[p.id] || []).length === rosterSize).length
}

/**
 * Whether the host can force-start the round phase with only some players ready.
 * Requires: is host, at least 2 ready, and at least 1 still not ready.
 */
export function canForceStart(isHost, readyCount, totalRealPlayers) {
  return isHost && readyCount >= MIN_PLAYERS && readyCount < totalRealPlayers
}

// ─── Round logic ──────────────────────────────────────────────────────────────

/** Whether the room is still voting on this round. False once it has a result or the table has moved on. */
export function isRoundOpen(room, roundId) {
  const round = room?.rounds?.[room.currentRound - 1]
  return Boolean(round) && round.id === roundId && !round.winner && !round.draw && ['voting', 'vote'].includes(room.phase)
}

/** Returns the room with `change` applied to this round, or null if the round is no longer open. */
export function changeOpenRound(room, roundId, change) {
  if (!isRoundOpen(room, roundId)) return null
  const idx = room.currentRound - 1
  return { ...room, rounds: room.rounds.map((round, i) => i === idx ? change(round) : round) }
}

/**
 * Whether the host can undo the last round.
 * Requires: is host, at least one round has been played, and that round is resolved (winner or draw).
 */
export function canUndoLastRound(isHost, currentRound, round) {
  return isHost && currentRound > 0 && Boolean(round?.winner || round?.draw)
}

/**
 * Whether a player can edit a combatant (owner or room host).
 */
export function canEditCombatant(ownerId, playerId, hostId) {
  return ownerId === playerId || playerId === hostId
}

// ─── Ephemeral badges ─────────────────────────────────────────────────────────

/**
 * Derives ephemeral system badges from a combatant's in-game round record.
 * Not stored — computed fresh from the combatant's battles array each render.
 *
 * Returns an array of badge objects, each with a `type` and optional fields:
 *   { type: 'on_fire',     count: number }   — won last 3+ rounds in a row
 *   { type: 'cold_streak', count: number }   — lost last 3+ rounds in a row
 *   { type: 'trapper' }                      — trapTriggered is true
 *
 * @param {object} combatant — in-room combatant with battles[] and trapTriggered
 * @returns {Array}
 */
export function getEphemeralBadges(combatant) {
  const badges = []
  const battles = combatant?.battles || []

  if (battles.length >= 3) {
    // Count consecutive matching results from the end of the list
    const lastResult = battles[battles.length - 1].result
    if (lastResult === 'win' || lastResult === 'loss') {
      let streak = 0
      for (let i = battles.length - 1; i >= 0; i--) {
        if (battles[i].result === lastResult) streak++
        else break
      }
      if (streak >= 3) {
        badges.push({ type: lastResult === 'win' ? 'on_fire' : 'cold_streak', count: streak })
      }
    }
  }

  if (combatant?.trapTriggered) {
    badges.push({ type: 'trapper' })
  }

  return badges
}

// ─── Room lifecycle ───────────────────────────────────────────────────────────

/**
 * Scans a completed room's rounds and builds a per-owner map of winning combatants.
 * Used to populate prevWinners on the next game room so the draft can enforce
 * that champions are re-entered.
 * Returns { [ownerId]: [{ id, name, bio }, ...] }
 */
export function extractPreviousWinners(rounds) {
  const map = {}
  ;(rounds || []).filter(rd => rd.winner).forEach(rd => {
    const ownerId = rd.winner.ownerId
    if (!map[ownerId]) map[ownerId] = []
    map[ownerId].push({ id: rd.winner.id, name: rd.winner.name, bio: rd.winner.bio || '' })
  })
  return map
}

// ─── Room stats ───────────────────────────────────────────────────────────────

/**
 * Returns the number of rounds that can be played given the current combatant
 * rosters — minimum across participating rosters.
 */
export function totalRoundsFor(room) {
  const lengths = (room.players || []).map(p => room.combatants?.[p.id]?.length || 0)
  // A host can start with two submitted rosters. Keep absent seats for
  // the next game without letting them end this game after one round.
  const ready = lengths.filter(Boolean)
  if (ready.length >= 2 && ['battle', 'voting', 'vote', 'ended'].includes(room.phase)) return Math.min(...ready)
  if (lengths.length === 0) return 0
  return Math.min(...lengths)
}

/**
 * Returns the matchup array for a given 1-based round number:
 * one combatant per player at index (roundNum - 1), bots included.
 */
export function matchupForRound(room, roundNum) {
  return room.players
    .map(p => (room.combatants[p.id] || [])[roundNum - 1])
    .filter(Boolean)
}

// ─── Round outcome stat mutations ─────────────────────────────────────────────

function roundHasRosterEntry(round, c, pid) {
  return (round.combatants || []).find(rc => rc.id === c.id && (!rc.ownerId || rc.ownerId === pid))
}

function distinctOpponentNames(combatants, selfId, filterFn) {
  const seen = new Set([selfId])
  const names = []
  for (const rc of combatants || []) {
    if (!rc?.id || seen.has(rc.id)) continue
    if (filterFn && !filterFn(rc)) continue
    seen.add(rc.id)
    names.push(rc.name)
  }
  return names.join(', ')
}

/**
 * Given the full room object and a winning combatant id, returns updated
 * combatants map with wins/losses incremented and round records appended.
 * Does NOT mutate the input — returns a new deep-copied map.
 */
export function applyWinner(room, round, winnerId) {
  const combatants = JSON.parse(JSON.stringify(room.combatants))
  const winner = round.combatants.find(c => c.id === winnerId)
  if (!winner) return combatants

  const scoredIds = new Set()
  Object.keys(combatants).forEach(pid => {
    combatants[pid] = combatants[pid].map(c => {
      if (!roundHasRosterEntry(round, c, pid) || scoredIds.has(c.id)) return c
      scoredIds.add(c.id)
      const isWin = winner.id === c.id
      const updated = {
        ...c,
        wins:   c.wins   + (isWin ? 1 : 0),
        losses: c.losses + (isWin ? 0 : 1),
        battles: [
          ...(c.battles || []),
          {
            roundId:  round.id,
            opponent: distinctOpponentNames(round.combatants, c.id),
            result:   isWin ? 'win' : 'loss',
          },
        ],
      }
      // Mark trap as sprung if this combatant's trap target appeared in the same round
      if (c.trapTarget) {
        const targetInRound = round.combatants.some(rc => rc.id === c.trapTarget.targetId)
        if (targetInRound) updated.trapTriggered = true
      }
      return updated
    })
  })
  return combatants
}

// Returns the next state when the host taps "All advance" in the draw flow.
// When merges are enabled the flow proceeds to the merge-name step (step 3).
// When disabled it short-circuits to a plain all_advance confirmation.
export function resolveAllAdvanceSelection(selectedIds, allowMerges) {
  const distinct = [...new Set((selectedIds || []).filter(Boolean))]
  return allowMerges && distinct.length >= 2
    ? { type: 'prompt_merge', drawFlow: { step: 3, selectedIds: distinct } }
    : { type: 'confirm_draw', combatantIds: distinct, drawOutcome: 'all_advance' }
}

/**
 * Single source of truth for a combatant's scoring outcome in a round.
 * Returns 'win' | 'loss' | 'draw' | null (null = unresolved, or left out of a merge).
 */
export function roundResultFor(round, combatantId) {
  if (!round || !combatantId) return null
  if (round.winner?.id) return round.winner.id === combatantId ? 'win' : 'loss'
  if (round.merge) {
    const parents = round.merge.fromIds ?? round.draw?.combatantIds
    if (!Array.isArray(parents)) return 'win'
    return parents.includes(combatantId) ? 'win' : null
  }
  if (round.draw) {
    const isLegacy = round.draw === true
    const drawIds = isLegacy ? null : (round.draw.combatantIds ?? [])
    const tied = isLegacy || drawIds.includes(combatantId)
    if (!tied) return 'loss'
    return round.drawOutcome === 'all_advance' ? 'win' : 'draw'
  }
  return null
}

/**
 * Applies draw (and optional partial loss) outcomes and appends round records.
 * round.draw === true  → all combatants in round.combatants drew (legacy).
 * round.draw.combatantIds → those ids drew; remaining combatants in round took a loss.
 * round.drawOutcome === 'all_advance' → drawers get wins instead of draws.
 * round.drawOutcome === 'no_advance' (default/missing) → drawers get draws.
 * Does NOT mutate the input — returns a new deep-copied map.
 */
export function applyDraw(room, round) {
  const combatants = JSON.parse(JSON.stringify(room.combatants))
  const drawRound = round.draw ? round : { ...round, draw: true }

  const scoredIds = new Set()
  Object.keys(combatants).forEach(pid => {
    combatants[pid] = combatants[pid].map(c => {
      if (!roundHasRosterEntry(round, c, pid) || scoredIds.has(c.id)) return c
      const result = roundResultFor(drawRound, c.id)
      if (!result) return c
      scoredIds.add(c.id)
      return {
        ...c,
        wins:   (c.wins   || 0) + (result === 'win'  ? 1 : 0),
        draws:  (c.draws  || 0) + (result === 'draw' ? 1 : 0),
        losses: (c.losses || 0) + (result === 'loss' ? 1 : 0),
        battles: [
          ...(c.battles || []),
          {
            roundId:  round.id,
            opponent: distinctOpponentNames(round.combatants, c.id),
            result,
          },
        ],
      }
    })
  })
  return combatants
}

/**
 * Reverses the stat changes from the last completed round (win or draw).
 * Returns a new combatants map with stats decremented and the round's
 * round record entries removed.  Clamps to 0 (never goes negative).
 */
export function undoRound(room, round) {
  const combatants = JSON.parse(JSON.stringify(room.combatants))
  if (!round?.winner && !round?.draw && !round?.merge) return combatants

  // Pre-PR rounds could score multiple copies (including benched copies). When
  // round entries exist for this round, reverse every copy that was scored.
  const hasBattleRecords = Object.values(combatants).some(
    list => Array.isArray(list) && list.some(c => (c.battles || []).some(b => b.roundId === round.id))
  )

  if (hasBattleRecords) {
    Object.keys(combatants).forEach(pid => {
      combatants[pid] = combatants[pid].map(c => {
        const recorded = (c.battles || []).find(b => b.roundId === round.id)
        if (!recorded) return c
        const result = recorded.result || roundResultFor(round, c.id)
        if (!result) return c
        const before = roundHasRosterEntry(round, c, pid) || (round.combatants || []).find(rc => rc.id === c.id)
        if (round.winner && !round.draw && !round.merge && before) {
          if (before.trapTriggered === undefined) delete c.trapTriggered
          else c.trapTriggered = before.trapTriggered
        }
        const updated = {
          ...c,
          battles: (c.battles || []).filter(b => b.roundId !== round.id),
        }
        if (result === 'win') updated.wins = Math.max(0, (c.wins || 0) - 1)
        else if (result === 'draw') updated.draws = Math.max(0, (c.draws || 0) - 1)
        else if (result === 'loss') updated.losses = Math.max(0, (c.losses || 0) - 1)
        return updated
      })
    })
    return combatants
  }

  const scoredIds = new Set()
  Object.keys(combatants).forEach(pid => {
    combatants[pid] = combatants[pid].map(c => {
      const before = roundHasRosterEntry(round, c, pid)
      if (!before || scoredIds.has(c.id)) return c
      const result = roundResultFor(round, c.id)
      if (!result) return c
      scoredIds.add(c.id)

      if (round.winner && !round.draw && !round.merge) {
        // The round captured the pre-match state, including any earlier trap.
        if (before.trapTriggered === undefined) delete c.trapTriggered
        else c.trapTriggered = before.trapTriggered
      }
      const updated = {
        ...c,
        battles: (c.battles || []).filter(b => b.roundId !== round.id),
      }
      if (result === 'win') updated.wins = Math.max(0, (c.wins || 0) - 1)
      else if (result === 'draw') updated.draws = Math.max(0, (c.draws || 0) - 1)
      else if (result === 'loss') updated.losses = Math.max(0, (c.losses || 0) - 1)
      return updated
    })
  })
  return combatants
}

// ─── Merge evolution ─────────────────────────────────────────────────────────

/**
 * Applies wins to all N merge parent combatants and appends their round records.
 * Does NOT create the merged combatant — that is handled by the caller via
 * createVariantCombatant. Does NOT mutate the input — returns a new deep-copied map.
 */
export function applyMerge(room, round) {
  const combatants = JSON.parse(JSON.stringify(room.combatants))
  const merge = round.merge
  if (!merge) return combatants

  const scoredIds = new Set()
  Object.keys(combatants).forEach(pid => {
    combatants[pid] = combatants[pid].map(c => {
      if (!roundHasRosterEntry(round, c, pid) || scoredIds.has(c.id) || roundResultFor(round, c.id) !== 'win') return c
      scoredIds.add(c.id)
      const opponent = distinctOpponentNames(round.combatants, c.id, rc => roundResultFor(round, rc.id) === 'win')
      return {
        ...c,
        wins: (c.wins || 0) + 1,
        battles: [
          ...(c.battles || []),
          {
            roundId:  round.id,
            opponent,
            result:   'win',
          },
        ],
      }
    })
  })
  return combatants
}

// ─── Evolution round builder ──────────────────────────────────────────────────

/**
 * Assembles the finalised round object after an evolution is confirmed.
 * Pure — no Supabase, no uid() calls, no side effects.
 *
 * Params:
 *   round          — the current round object (from room.rounds)
 *   winnerId       — id of the winning combatant
 *   newId          — pre-generated id for the new variant combatant
 *   newName        — name of the evolved form
 *   variantBio     — bio for the evolved form (may be empty string)
 *   authorId       — id of the player who wrote the evolution
 *
 * Returns a new round object with winner, evolution and resolvedAt set.
 * evolutionPending is removed from the returned object. Everyone's pick stays as they cast it.
 *
 * Throws if required fields are missing or if winnerId is not found in round.combatants.
 * bornFrom is the lineage link that powers buildChainEvolutionStory — the caller
 * must supply it via the globalWinner Supabase fetch; it is not derived here.
 */
export function buildEvolutionRound(round, winnerId, newId, newName, variantBio, authorId) {
  if (!winnerId) throw new Error('buildEvolutionRound: winnerId is required')
  if (!newId)    throw new Error('buildEvolutionRound: newId is required')
  if (!newName?.trim()) throw new Error('buildEvolutionRound: newName is required')

  const winner = round.combatants.find(c => c.id === winnerId)
  if (!winner) throw new Error(`buildEvolutionRound: winnerId "${winnerId}" not found in round.combatants`)

  const evolution = {
    fromId:    winnerId,
    fromName:  winner.name,
    toId:      newId,
    toName:    newName,
    toBio:     variantBio || '',
    ownerId:   winner.ownerId,
    ownerName: winner.ownerName,
    authorId,
  }

  const finalRound = {
    ...round,
    winner,
    evolution,
    resolvedAt: Date.now(),
  }
  delete finalRound.evolutionPending

  return finalRound
}

/**
 * Whether a new form may not use this name, given the combatants found under it.
 * Undoing a round keeps the form it created as an unpublished record. That record does not
 * hold its name in the same game, or a host who undoes a slip could never write it again.
 */
export function isNameTaken(name, holders, room) {
  const wanted = name.trim().toLowerCase()
  const formsInPlay = new Set((room.rounds || []).flatMap(rd => [rd.evolution?.toId, rd.merge?.toId]))
  const isUndone = c => c.status === 'stashed' && c.lineage?.bornFrom?.gameCode === room.code && !formsInPlay.has(c.id)
  return holders.some(c => c.name.trim().toLowerCase() === wanted && !isUndone(c))
}

// ─── Reaction tallying ────────────────────────────────────────────────────────

/**
 * Given a round's playerReactions map ({ [playerId]: { [combatantId]: emoji } })
 * returns { heart, angry, cry } tallies for a specific combatant.
 */
export function tallyReactions(playerReactions, combatantId) {
  const pr = playerReactions || {}
  return {
    heart: Object.values(pr).filter(m => m[combatantId] === 'heart').length,
    angry: Object.values(pr).filter(m => m[combatantId] === 'angry').length,
    cry:   Object.values(pr).filter(m => m[combatantId] === 'cry').length,
  }
}

/**
 * Applies one player's reaction toggle to the playerReactions map.
 * Same emoji a second time removes it (toggle). Returns new map.
 */
export function toggleReaction(playerReactions, playerId, combatantId, emoji) {
  const updated = { ...(playerReactions || {}) }
  const mine = { ...(updated[playerId] || {}) }
  if (mine[combatantId] === emoji) delete mine[combatantId]
  else mine[combatantId] = emoji
  updated[playerId] = mine
  return updated
}

// ─── Publish gate ─────────────────────────────────────────────────────────────

/**
 * Returns true if the just-confirmed round is the final one, meaning all
 * combatants should be published to The Cast.
 */
export function isFinalRound(room) {
  const total = totalRoundsFor(room)
  return total > 0 && room.currentRound >= total
}

/**
 * Returns the deduplicated set of combatant IDs to publish when a game completes.
 * Includes every combatant from players who submitted a full roster, plus any
 * evolution variants created during the game. Stash/publish status is not checked
 * here — the publish_completed_game trigger handles publishing on completion.
 *
 * combatants — room.combatants map: { [playerId]: [combatant, ...] }
 * rounds     — resolved rounds array (should include the current round's result)
 * rosterSize — expected number of combatants per player
 */
export function getCombatantsToPublish(combatants, rounds, rosterSize) {
  const rosterIds  = Object.values(combatants)
    .filter(list => list.length === rosterSize)
    .flat().map(c => c.id)
  const variantIds = rounds.filter(r => r.evolution).map(r => r.evolution.toId)
  const mergeIds   = rounds.filter(r => r.merge).map(r => r.merge.toId)
  return [...new Set([...rosterIds, ...variantIds, ...mergeIds])]
}

// Reverse the same global result that VoteScreen recorded for this fighter.
export function getUndoGlobalStats(round, fighterId) {
  const result = roundResultFor(round, fighterId)
  if (result === 'win') return { wins: -1 }
  if (result === 'loss') return { losses: -1 }
  if (result === 'draw') return { draws: -1 }
  return null
}

// ─── Auth helpers ─────────────────────────────────────────────────────────────

/**
 * Determines which auth flow to enter based on the lookupUser result.
 * Returns 'register' | 'set_pin' | 'login'
 */
export function authFlowFor(lookupResult) {
  if (!lookupResult) return 'register'
  if (lookupResult.needs_reset) return 'set_pin'
  return 'login'
}

// ─── Guest label ──────────────────────────────────────────────────────────────

export function ownerLabel(name, isGuest) {
  return isGuest ? `${name} (guest)` : name
}

// ─── Next game preparation ────────────────────────────────────────────────────

/**
 * Pure function: derives the new room and the updated completed room for a
 * "Host Next Game" transition. Contains all series/heritage logic so App.jsx
 * only handles the two DB writes and navigation.
 *
 * @param {object} completedRoom  The room that just finished
 * @param {object} opts
 * @param {string} opts.newRoomCode  Pre-generated code for the new room
 * @param {string} opts.hostId       Player ID of the host
 * @param {number} [opts.now]        Timestamp for createdAt (defaults to Date.now())
 * @returns {{ newRoom: object, updatedCompletedRoom: object }}
 */
export function prepareNextGame(completedRoom, { newRoomCode, hostId, now = Date.now() }) {
  let prevWinners = extractPreviousWinners(completedRoom.rounds)

  // Translate any evolved winners to their current active form using the
  // self-contained evolution records on each round (not room.combatants).
  const activeFormMap = buildActiveFormMap([completedRoom])
  if (Object.keys(activeFormMap).length > 0) {
    const variantById = {}
    for (const rd of (completedRoom.rounds || [])) {
      if (rd.evolution) {
        variantById[rd.evolution.toId] = {
          id:   rd.evolution.toId,
          name: rd.evolution.toName,
          bio:  rd.evolution.toBio || '',
        }
      }
    }
    prevWinners = applyActiveFormMap(prevWinners, activeFormMap, variantById)
  }

  const seriesId    = completedRoom.seriesId    || completedRoom.id
  const seriesOwnerId = completedRoom.seriesOwnerId || completedRoom.host
  const seriesIndex = (completedRoom.seriesIndex || 1) + 1

  // In dev mode, pre-populate bot combatants so they don't need to draft.
  const { rosterSize } = normalizeRoomSettings(completedRoom.settings)
  const botCombatants = {}
  if (completedRoom.devMode) {
    completedRoom.players
      .filter(p => p.isBot)
      .forEach((b, i) => { botCombatants[b.id] = makeBotCombatants(i, b.id, b.name, { rosterSize }) })
  }

  const newRoom = {
    id: newRoomCode, code: newRoomCode, host: hostId, phase: 'draft',
    players: completedRoom.players,
    combatants: botCombatants, rounds: [], currentRound: 0,
    prevRoomId:  completedRoom.id,
    seriesId, seriesIndex, seriesOwnerId,
    ...(completedRoom.seasonId && { seasonId: completedRoom.seasonId }),
    createdAt: now, prevWinners,
    ...(completedRoom.settings  && { settings:  completedRoom.settings }),
    // Only the lobby resolves the tone, and later games in a series skip the lobby.
    ...(completedRoom.tone      && { tone:      completedRoom.tone }),
    ...(completedRoom.devMode   && { devMode:   true }),
  }

  const updatedCompletedRoom = {
    ...completedRoom,
    phase: 'ended',
    seriesOwnerId,
    nextRoomId:  newRoomCode,
    seriesId,
    seriesIndex: completedRoom.seriesIndex || 1,
  }

  return { newRoom, updatedCompletedRoom }
}

// ─── Guest session migration ──────────────────────────────────────────────────

/**
 * The combatants a player brought to or created in one game: their roster, evolutions and
 * merges. Linking a guest's seat transfers these, as eights_link_room_identity does.
 */
export function combatantIdsInGame(room, playerId) {
  return new Set([
    ...(room.combatants?.[playerId] || []).map(c => c.id),
    ...(room.you?.id === playerId ? room.you.combatantIds || [] : []),
    ...(room.rounds || []).flatMap(({ evolution, merge }) => [
      evolution?.ownerId === playerId && evolution.toId,
      merge?.primaryOwnerId === playerId && merge.toId,
    ]),
  ].filter(Boolean))
}

/**
 * Replaces every occurrence of oldId with newId throughout a room blob.
 * Used when a guest logs in mid-game to associate the active session with their account.
 *
 * Touches: host, players, combatants map key + ownerId, rounds combatants ownerId,
 *          rounds winner ownerId, rounds picks keys, rounds playerReactions keys,
 *          rounds chat playerId, prevWinners map key.
 */
export function replacePlayerIdInRoom(room, oldId, newId) {
  if (!room || !oldId || !newId || oldId === newId) return room
  if ((room.players || []).some(p => p.id === oldId) && (room.players || []).some(p => p.id === newId)) {
    throw new Error('Cannot link identities that both participated in the same game; their records need separate review.')
  }

  const players = (room.players || []).map(p =>
    p.id === oldId ? { ...p, id: newId } : p
  )

  const combatants = { ...room.combatants }
  if (combatants[oldId]) {
    combatants[newId] = combatants[oldId].map(c => ({ ...c, ownerId: newId }))
    delete combatants[oldId]
  }

  const host = room.host === oldId ? newId : room.host

  const rounds = (room.rounds || []).map(rd => ({
    ...rd,
    combatants: (rd.combatants || []).map(c =>
      c.ownerId === oldId ? { ...c, ownerId: newId } : c
    ),
    winner: rd.winner?.ownerId === oldId
      ? { ...rd.winner, ownerId: newId }
      : rd.winner,
    picks: rd.picks
      ? Object.fromEntries(Object.entries(rd.picks).map(([k, v]) => [k === oldId ? newId : k, v]))
      : rd.picks,
    playerReactions: rd.playerReactions
      ? Object.fromEntries(Object.entries(rd.playerReactions).map(([k, v]) => [k === oldId ? newId : k, v]))
      : rd.playerReactions,
    chat: (rd.chat || []).map(m =>
      m.playerId === oldId ? { ...m, playerId: newId } : m
    ),
  }))

  const prevWinners = room.prevWinners ? { ...room.prevWinners } : undefined
  if (prevWinners?.[oldId]) {
    prevWinners[newId] = prevWinners[oldId]
    delete prevWinners[oldId]
  }

  return {
    ...room,
    host,
    players,
    combatants,
    rounds,
    ...(prevWinners !== undefined ? { prevWinners } : {}),
  }
}

// ─── Host kick ────────────────────────────────────────────────────────────────

/**
 * Removes a player from the room. Returns the updated room and any combatants
 * the player had already submitted, so the caller can stash or discard them.
 *
 * Touches: players[], combatants map, drafts map.
 * prevWinners is preserved — it is a historical record from a prior game.
 */
export function kickPlayerFromRoom(room, kickedId) {
  if (!room || !kickedId) return { room, submittedCombatants: [] }
  if (!(room.players || []).some(p => p.id === kickedId)) return { room, submittedCombatants: [] }

  const players = (room.players || []).filter(p => p.id !== kickedId)
  const submittedCombatants = room.combatants?.[kickedId] || []

  const { [kickedId]: _c, ...remainingCombatants } = room.combatants || {}

  const drafts = room.drafts ? { ...room.drafts } : undefined
  if (drafts) delete drafts[kickedId]

  return {
    room: {
      ...room,
      players,
      combatants: remainingCombatants,
      ...(drafts !== undefined ? { drafts } : {}),
    },
    submittedCombatants,
  }
}

// ─── Series standings ─────────────────────────────────────────────────────────

/**
 * Computes cumulative round-win counts per player across all games in a series.
 * Returns rows sorted by wins descending.
 *
 * @param {object[]} rooms  All rooms in the series (any order)
 * @returns {{ playerId: string, playerName: string, wins: number, losses: number, draws: number, games: number }[]}
 */
export function computeSeriesStandings(rooms) {
  const standings = {}  // { [playerId]: { playerName, wins, losses, draws, games } }

  for (const room of (rooms || [])) {
    // A canceled draft was never played, including the one left behind when a series ends.
    if (room.devMode || room.cancelledAt) continue
    // Register every real player who participated
    for (const p of (room.players || []).filter(p => !p.isBot)) {
      if (!standings[p.id]) standings[p.id] = { playerName: p.name, wins: 0, losses: 0, draws: 0, games: 0 }
      standings[p.id].games++
    }
    // Tally round outcomes
    for (const round of (room.rounds || [])) {
      if (!round.winner && !round.draw && !round.merge) continue
      for (const c of (round.combatants || [])) {
        const row = standings[c.ownerId]
        if (!row) continue
        const result = roundResultFor(round, c.id)
        if (result === 'win') row.wins++
        else if (result === 'loss') row.losses++
        else if (result === 'draw') row.draws++
      }
    }
  }

  return Object.entries(standings)
    .map(([playerId, s]) => ({ playerId, ...s }))
    .sort((a, b) => b.wins - a.wins || a.losses - b.losses)
}

// ─── Season progress ─────────────────────────────────────────────────────────

/**
 * The games that count toward a season. A canceled room or draft was never played,
 * so it uses up none of the season's series.
 */
export function seasonGames(rooms) {
  return (rooms || []).filter(room => !room.devMode && !room.cancelledAt)
}

export function countSeasonSeries(rooms) {
  return new Set(seasonGames(rooms).map(room => room.seriesId || room.id)).size
}

// ─── History grouping ─────────────────────────────────────────────────────────

/**
 * Groups a flat list of rooms into display items for ChroniclesScreen.
 *
 * Returns an array sorted newest-first, each item either:
 *   { type: 'series',     seriesId, rooms: Room[], latestAt: number }
 *   { type: 'standalone', room: Room,              latestAt: number }
 *
 * Rooms that share a seriesId are grouped together. Rooms without seriesId
 * but linked via prevRoomId/nextRoomId are grouped by walking the in-memory
 * chain to find the oldest ancestor (backward compat for pre-series rooms).
 */
export function groupRoomsForHistory(rooms) {
  // Build a quick lookup
  const byId = {}
  rooms.forEach(r => { byId[r.id] = r })

  // Find the oldest ancestor in a prevRoomId chain for rooms without seriesId
  function chainRoot(room) {
    let current = room
    const visited = new Set()
    while (current.prevRoomId && !visited.has(current.id)) {
      visited.add(current.id)
      const prev = byId[current.prevRoomId]
      if (!prev) break
      current = prev
    }
    return current.id
  }

  const seriesMap = {}   // seriesId → Room[]

  rooms.forEach(r => {
    // Determine the canonical series key
    let key
    if (r.seriesId) {
      key = r.seriesId
    } else if (r.prevRoomId || r.nextRoomId) {
      key = chainRoot(r)
    } else {
      key = null  // truly standalone
    }

    if (key) {
      if (!seriesMap[key]) seriesMap[key] = []
      seriesMap[key].push(r)
    }
  })

  const items = []

  // Series items
  Object.entries(seriesMap).forEach(([seriesId, seriesRooms]) => {
    const sorted = [...seriesRooms].sort((a, b) => (a.seriesIndex || 0) - (b.seriesIndex || 0))
    const latestAt = Math.max(...seriesRooms.map(r => r.createdAt))
    items.push({ type: 'series', seriesId, rooms: sorted, latestAt })
  })

  // Standalone items
  rooms.forEach(r => {
    if (!r.seriesId && !r.prevRoomId && !r.nextRoomId) {
      items.push({ type: 'standalone', room: r, latestAt: r.createdAt })
    }
  })

  return items.sort((a, b) => b.latestAt - a.latestAt)
}

// ─── Voting engine ────────────────────────────────────────────────────────────

/**
 * Pure voting resolution function. Determines the outcome of a ballot phase.
 * Called by VotingPanel on every state change and used directly in unit tests.
 *
 * @param {object}   params
 * @param {{ nomineeId: string }[]} params.votes          — actual nominations cast; abstains are absent
 * @param {number}                  params.voterCount     — total eligible voters
 * @param {string[]}                params.lockedVoterIds — voters who locked in (voted OR abstained)
 * @param {'nomination'|'runoff'}   params.phase
 * @param {boolean}                 params.hostClose      — true when host forces early resolution
 * @param {string[]|null}           [params.runoffPool]   — nominee IDs active in the runoff phase;
 *                                                          required when phase is 'runoff' and hostClose is true
 *
 * @returns {{ outcome: string, winnerIds: string[] }}
 *   pending   — not everyone has locked in and host hasn't closed; nothing to resolve yet
 *   winner    — one clear winner; winnerIds has exactly one entry
 *   runoff    — nomination-phase tie with no host close; winnerIds lists the tied nominees
 *   co_award  — forced tie resolution; winnerIds lists all co-recipients
 *   no_votes  — no nominations were cast; no award
 */
export function resolveVotingPhase({ votes, voterCount, lockedVoterIds, phase, hostClose, runoffPool }) {
  const allLockedIn = lockedVoterIds.length >= voterCount
  if (!allLockedIn && !hostClose) return { outcome: 'pending', winnerIds: [] }

  // Closing the runoff early co-awards all runoff nominees regardless of current votes.
  // (This differs from closing nomination early, which resolves with current votes.)
  if (phase === 'runoff' && hostClose) {
    const ids = runoffPool?.length ? runoffPool : []
    return ids.length ? { outcome: 'co_award', winnerIds: ids } : { outcome: 'no_votes', winnerIds: [] }
  }

  const tally = {}
  for (const v of votes) {
    tally[v.nomineeId] = (tally[v.nomineeId] || 0) + 1
  }

  if (Object.keys(tally).length === 0) return { outcome: 'no_votes', winnerIds: [] }

  const maxVotes = Math.max(...Object.values(tally))
  const leaders  = Object.keys(tally).filter(id => tally[id] === maxVotes)

  if (leaders.length === 1) return { outcome: 'winner', winnerIds: leaders }

  // Tie: open runoff only during nomination without a host close.
  // Any other tie context (runoff deadlock, nomination host close) resolves as co-award.
  if (phase === 'nomination' && !hostClose) return { outcome: 'runoff', winnerIds: leaders }
  return { outcome: 'co_award', winnerIds: leaders }
}


// A player's Classic record across rooms. A cancelled lobby or a draft whose rounds were never
// decided is not a game anyone played, so it does not count. Brackets keep their own career.
export function classicPlayerCareer(rooms, playerId) {
  const career = { games: 0, wins: 0, losses: 0, draws: 0, trapsSet: 0, trapsTriggered: 0 }
  for (const room of rooms || []) {
    if (!room || room.devMode || room.mode === 'brackets') continue
    if (!(room.players || []).some(p => p.id === playerId && !p.isBot)) continue
    if ((room.rounds || []).some(rd => rd.winner || rd.draw)) career.games++
    for (const c of room.combatants?.[playerId] || []) {
      career.wins += c.wins || 0
      career.losses += c.losses || 0
      career.draws += c.draws || 0
      if (c.trapTarget) {
        career.trapsSet++
        if (c.trapTriggered) career.trapsTriggered++
      }
    }
  }
  return career
}

/**
 * Normalizes an arena in either shape (Workshop row or round snapshot).
 */
export function arenaText(arena) {
  return {
    description: arena?.description ?? arena?.bio ?? '',
    houseRules: arena?.houseRules ?? arena?.rules ?? '',
  }
}

// Dev games never count, and a bracket counts only once its championship is published.
function countsTowardCareer(room) {
  if (!room || room.devMode) return false
  return room.mode !== 'brackets' || (room.phase === 'ended' && room.endedReason === 'published')
}

const RIVALRY_RANK = { win: 2, draw: 1, loss: 0 }

/**
 * Aggregates head-to-head rivalry records for a combatant across rooms using
 * roundResultFor. In 3+ player rounds, two non-winners do not record losses
 * against each other; co-advancing combatants (all_advance or merge parents)
 * record draws against each other, and unscored combatants are omitted.
 */
export function computeCombatantRivalries(rooms, combatantId) {
  const record = {}
  for (const room of (rooms || []).filter(countsTowardCareer)) {
    for (const round of room.rounds || []) {
      const combatants = round?.combatants || []
      if (!combatants.some(c => c.id === combatantId)) continue
      const myResult = roundResultFor(round, combatantId)
      if (!myResult) continue
      for (const opp of combatants) {
        if (opp.id === combatantId) continue
        const oppResult = roundResultFor(round, opp.id)
        if (!oppResult) continue
        if (myResult === 'loss' && oppResult === 'loss') continue
        if (!record[opp.id]) record[opp.id] = { opponentName: opp.name, wins: 0, losses: 0, draws: 0 }
        if (RIVALRY_RANK[myResult] > RIVALRY_RANK[oppResult]) record[opp.id].wins++
        else if (RIVALRY_RANK[myResult] < RIVALRY_RANK[oppResult]) record[opp.id].losses++
        else record[opp.id].draws++
      }
    }
  }
  return Object.values(record)
    .sort((a, b) => (b.wins + b.losses + b.draws) - (a.wins + a.losses + a.draws))
}

// One form's scored rounds in the order they happened.
//   at     when the round itself was resolved, for display. Falls back to its game's date, else null.
//   order  the sort key. Never shown, because it can borrow another round's time.
function careerRounds(rooms, combatantId) {
  const career = []
  for (const room of (rooms || []).filter(countsTowardCareer)) {
    const resolved = (room.rounds || []).filter(round => round?.winner || round?.draw || round?.merge)
    // Prefer the server's time. resolvedAt comes from a player's device.
    const times = resolved.map(round => round.serverResolvedAt ?? round.resolvedAt ?? round.createdAt ?? null)
    // A bracket round repaired after a correction takes a new time. It still came before the rounds
    // that followed, so no round sorts after a later round of its game. A missing time moves nothing.
    const orders = []
    let next = Infinity
    for (let i = resolved.length - 1; i >= 0; i--) {
      if (times[i] !== null) next = Math.min(next, times[i])
      orders[i] = next
    }
    // An undated round with no dated round after it stays with the round before it.
    for (let i = 0; i < resolved.length; i++) {
      if (orders[i] === Infinity) orders[i] = orders[i - 1] ?? room.createdAt ?? 0
    }
    resolved.forEach((round, i) => {
      if (!round.combatants?.some(c => c.id === combatantId)) return
      const result = roundResultFor(round, combatantId)
      if (result) career.push({ room, round, result, at: times[i] ?? room.createdAt ?? null, order: orders[i] })
    })
  }
  return career.sort((a, b) => a.order - b.order)
}

/**
 * One form's debut, longest run of round wins and current run, across Classic and Brackets.
 * Returns null when it has no scored rounds.
 *
 * A moment is { room, round, result, at, opponents, winners, tied }, with names from the
 * round's own snapshot. winners is empty when nobody won. at is the round's own time, or its
 * game's, or null. It is for display only, since rounds are not always ordered by it.
 *   debut    the first scored round
 *   best     { length, first, last, end } or null below two wins. The earlier run wins a tie.
 *            end is the round that broke it, or null while it is still going.
 *   current  the same shape, or null when it is the best run or below two wins
 */
export function computeCombatantStory(rooms, combatantId) {
  const career = careerRounds(rooms, combatantId)
  if (!career.length) return null

  const runs = []
  let run = null
  for (const entry of career) {
    if (entry.result === 'win') {
      if (!run) runs.push(run = { length: 0, first: entry, end: null })
      run.length++
      run.last = entry
    } else if (run) {
      run.end = entry
      run = null
    }
  }

  function moment({ round, order: _order, ...entry }) {
    const others = [...new Map(round.combatants.map(c => [c.id, c])).values()].filter(c => c.id !== combatantId)
    const named = result => others.filter(c => roundResultFor(round, c.id) === result).map(c => c.name)
    return { ...entry, round, opponents: others.map(c => c.name), winners: named('win'), tied: named('draw') }
  }
  const tell = r => r && r.length >= 2
    ? { length: r.length, first: moment(r.first), last: moment(r.last), end: r.end && moment(r.end) }
    : null
  const best = runs.reduce((longest, r) => !longest || r.length > longest.length ? r : longest, null)
  return { debut: moment(career[0]), best: tell(best), current: run === best ? null : tell(run) }
}

// How long a round took, in the largest units that still say something: 12m, 1h 5m, 3 days.
// A remote table can leave a round open for days. Under a minute is not worth a mention.
export function describeDuration(ms) {
  const minutes = Math.round(ms / 60000)
  if (!(minutes > 0)) return ''
  if (minutes < 60) return `${minutes}m`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ''}`
  const days = Math.round(minutes / (24 * 60))
  return `${days} day${days === 1 ? '' : 's'}`
}
