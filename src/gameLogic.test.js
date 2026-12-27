import { describe, it, expect, beforeEach } from 'vitest'
import {
  arenaText, describeDuration, computeCombatantRivalries, computeCombatantStory, joinNames, initials, playerColor, COLORS, classicPlayerCareer,
  BOT_COMBATANTS, BOT_BIOS, makeBotCombatants, makeBots,
  totalRoundsFor, matchupForRound,
  applyWinner, undoRound,
  tallyReactions, toggleReaction,
  isFinalRound,
  authFlowFor,
  ownerLabel,
  slotMatchesPrevWinner, areAllPrevWinnersPlaced, getUnplacedWinners,
  buildCombatantFromDraft, prepareDraftLock, findConflictingDraftSlots, isDraftComplete,
  getReadyPlayerCount, canForceStart,
  canUndoLastRound, canEditCombatant, changeOpenRound, startDraft, startWithReadyPlayers,
  extractPreviousWinners,
  normalizeRoomSettings,
  resolveTone,
  computeSeasonToneDisplay,
  simulateGameToEnd,
  groupRoomsForHistory,
  prepareNextGame,
  computeSeriesStandings,
  countSeasonSeries,
  playlistArena,
  seasonGames,
  applyDraw,
  applyMerge,
  combatantIdsInGame,
  replacePlayerIdInRoom,
  buildEvolutionRound,
  isNameTaken,
  getEphemeralBadges,
  getCombatantsToPublish,
  getUndoGlobalStats,
  roundResultFor,
  kickPlayerFromRoom,
  resolveVotingPhase,
  resolveAllAdvanceSelection,
} from './gameLogic.js'
import roundResultCases from './roundResultCases.json'

describe('roundResultFor (shared cases)', () => {
  it.each(roundResultCases)('$name', ({ round, combatantId, expected }) => {
    expect(roundResultFor(round, combatantId)).toBe(expected)
  })
})

describe('getUndoGlobalStats', () => {
  it('reverses the outcome recorded for ordinary and partial draws', () => {
    expect(getUndoGlobalStats({ winner: { id: 'a' } }, 'a')).toEqual({ wins: -1 })
    expect(getUndoGlobalStats({ draw: { combatantIds: ['a', 'b'] } }, 'a')).toEqual({ draws: -1 })
    expect(getUndoGlobalStats({ draw: { combatantIds: ['a', 'b'] } }, 'c')).toEqual({ losses: -1 })
    expect(getUndoGlobalStats({ draw: { combatantIds: ['a', 'b'] }, drawOutcome: 'all_advance' }, 'a')).toEqual({ wins: -1 })
    expect(getUndoGlobalStats({ draw: { combatantIds: ['a', 'b'] }, merge: {} }, 'c')).toBeNull()
    expect(getUndoGlobalStats({ draw: { combatantIds: ['a', 'b'] }, drawOutcome: 'all_advance', merge: { fromIds: ['a', 'b'] } }, 'a')).toEqual({ wins: -1 })
    expect(getUndoGlobalStats({ draw: { combatantIds: ['a', 'b'] }, drawOutcome: 'all_advance', merge: { fromIds: ['a', 'b'] } }, 'c')).toBeNull()
  })
})

// --- Helpers ------------------------------------------------------------------

function makeCombatant(overrides = {}) {
  return { id: 'c1', name: 'Fighter', bio: '', ownerId: 'p1', ownerName: 'Alice', wins: 0, losses: 0, battles: [], ...overrides }
}

function makeRoom(overrides = {}) {
  const p1 = { id: 'p1', name: 'Alice', color: '#fff', isBot: false }
  const p2 = { id: 'p2', name: 'Bob',   color: '#000', isBot: false }
  const base = {
    id: 'ROOM1', code: 'ROOM1', host: 'p1', phase: 'battle',
    players: [p1, p2],
    combatants: {
      p1: Array(8).fill(0).map((_, i) => makeCombatant({ id: `p1c${i}`, name: `Alice-${i}`, ownerId: 'p1', ownerName: 'Alice' })),
      p2: Array(8).fill(0).map((_, i) => makeCombatant({ id: `p2c${i}`, name: `Bob-${i}`,   ownerId: 'p2', ownerName: 'Bob'   })),
    },
    rounds: [], currentRound: 0, createdAt: Date.now(),
  }
  return { ...base, ...overrides }
}

function makeRound(winnerId, combatants, overrides = {}) {
  return {
    id: 'rd1', number: 1, picks: {}, playerReactions: {},
    combatants,
    winner: combatants.find(c => c.id === winnerId) || null,
    createdAt: Date.now(),
    ...overrides,
  }
}

// --- initials -----------------------------------------------------------------

describe('initials', () => {
  it('takes first letter of each word, uppercased, max 2', () => {
    expect(initials('Alice')).toBe('A')
    expect(initials('Alice Bob')).toBe('AB')
    expect(initials('alice bob charlie')).toBe('AB')
  })

  it('handles single character names', () => {
    expect(initials('X')).toBe('X')
  })
})

// --- playerColor --------------------------------------------------------------

describe('playerColor', () => {
  it('returns the correct color for indices 0-7', () => {
    COLORS.forEach((col, i) => expect(playerColor(i)).toBe(col))
  })

  it('wraps at 8', () => {
    expect(playerColor(8)).toBe(playerColor(0))
    expect(playerColor(9)).toBe(playerColor(1))
  })
})

// --- totalRoundsFor -----------------------------------------------------------

describe('totalRoundsFor', () => {
  it('returns minimum combatant count across players', () => {
    const room = makeRoom()
    expect(totalRoundsFor(room)).toBe(8)
  })

  it('is limited by the player with fewest combatants', () => {
    const room = makeRoom()
    room.combatants.p2 = room.combatants.p2.slice(0, 5)
    expect(totalRoundsFor(room)).toBe(5)
  })

  it('returns 0 when a player has no combatants', () => {
    const room = makeRoom()
    room.combatants.p1 = []
    expect(totalRoundsFor(room)).toBe(0)
  })

  it('handles a missing player combatant key gracefully', () => {
    const room = makeRoom()
    delete room.combatants.p2
    // p2 treated as 0 length -> min is 0
    expect(totalRoundsFor(room)).toBe(0)
  })
})

// --- matchupForRound ----------------------------------------------------------

describe('matchupForRound', () => {
  it('picks slot [roundNum-1] from each player', () => {
    const room = makeRoom()
    const matchup = matchupForRound(room, 1)
    expect(matchup).toHaveLength(2)
    expect(matchup[0].id).toBe('p1c0')
    expect(matchup[1].id).toBe('p2c0')
  })

  it('picks the correct slot for later rounds', () => {
    const room = makeRoom()
    const matchup = matchupForRound(room, 4)
    expect(matchup[0].id).toBe('p1c3')
    expect(matchup[1].id).toBe('p2c3')
  })

  it('filters out missing slots (bot with fewer combatants)', () => {
    const room = makeRoom()
    room.combatants.p2 = room.combatants.p2.slice(0, 2)
    const matchup = matchupForRound(room, 3) // p2 has no slot 2
    expect(matchup).toHaveLength(1)
    expect(matchup[0].id).toBe('p1c2')
  })
})

// --- applyWinner --------------------------------------------------------------

describe('applyWinner', () => {
  it('increments winner wins and loser losses', () => {
    const room = makeRoom()
    const c1 = room.combatants.p1[0]
    const c2 = room.combatants.p2[0]
    const round = makeRound(c1.id, [c1, c2])

    const result = applyWinner(room, round, c1.id)
    expect(result.p1[0].wins).toBe(1)
    expect(result.p1[0].losses).toBe(0)
    expect(result.p2[0].wins).toBe(0)
    expect(result.p2[0].losses).toBe(1)
  })

  it('appends a round record to both combatants', () => {
    const room = makeRoom()
    const c1 = room.combatants.p1[0]
    const c2 = room.combatants.p2[0]
    const round = makeRound(c1.id, [c1, c2])

    const result = applyWinner(room, round, c1.id)
    expect(result.p1[0].battles).toHaveLength(1)
    expect(result.p1[0].battles[0].result).toBe('win')
    expect(result.p2[0].battles[0].result).toBe('loss')
  })

  it('records the correct opponent name', () => {
    const room = makeRoom()
    const c1 = room.combatants.p1[0]
    const c2 = room.combatants.p2[0]
    const round = makeRound(c1.id, [c1, c2])

    const result = applyWinner(room, round, c1.id)
    expect(result.p1[0].battles[0].opponent).toBe(c2.name)
    expect(result.p2[0].battles[0].opponent).toBe(c1.name)
  })

  it('does not modify combatants not in the round', () => {
    const room = makeRoom()
    const c1 = room.combatants.p1[0]
    const c2 = room.combatants.p2[0]
    const round = makeRound(c1.id, [c1, c2])

    const result = applyWinner(room, round, c1.id)
    // Slot 1 of each player was not in the round
    expect(result.p1[1].wins).toBe(0)
    expect(result.p2[1].losses).toBe(0)
  })

  it('returns unchanged combatants if winnerId is not found in round', () => {
    const room = makeRoom()
    const c1 = room.combatants.p1[0]
    const c2 = room.combatants.p2[0]
    const round = makeRound(c1.id, [c1, c2])

    const result = applyWinner(room, round, 'nonexistent')
    expect(result.p1[0].wins).toBe(0)
    expect(result.p2[0].losses).toBe(0)
  })

  it('does not mutate the original room', () => {
    const room = makeRoom()
    const c1 = room.combatants.p1[0]
    const c2 = room.combatants.p2[0]
    const round = makeRound(c1.id, [c1, c2])

    applyWinner(room, round, c1.id)
    expect(room.combatants.p1[0].wins).toBe(0)
  })
})

// --- undoRound ----------------------------------------------------------------

describe('undoRound', () => {
  it('decrements winner wins and loser losses', () => {
    const room = makeRoom()
    room.combatants.p1[0].wins   = 1
    room.combatants.p2[0].losses = 1
    const c1 = room.combatants.p1[0]
    const c2 = room.combatants.p2[0]
    const round = makeRound(c1.id, [c1, c2])

    const result = undoRound(room, round)
    expect(result.p1[0].wins).toBe(0)
    expect(result.p2[0].losses).toBe(0)
  })

  it('never goes below 0', () => {
    const room = makeRoom() // wins/losses both 0
    const c1 = room.combatants.p1[0]
    const c2 = room.combatants.p2[0]
    const round = makeRound(c1.id, [c1, c2])

    const result = undoRound(room, round)
    expect(result.p1[0].wins).toBe(0)
    expect(result.p2[0].losses).toBe(0)
  })

  it('removes only the matching round record', () => {
    const room = makeRoom()
    room.combatants.p1[0].battles = [
      { roundId: 'rd1', opponent: 'Bob-0', result: 'win'  },
      { roundId: 'rd2', opponent: 'Bob-1', result: 'loss' },
    ]
    const c1 = room.combatants.p1[0]
    const c2 = room.combatants.p2[0]
    const round = makeRound(c1.id, [c1, c2], { id: 'rd1' })

    const result = undoRound(room, round)
    expect(result.p1[0].battles).toHaveLength(1)
    expect(result.p1[0].battles[0].roundId).toBe('rd2')
  })

  it('is the inverse of applyWinner', () => {
    const room = makeRoom()
    const c1 = room.combatants.p1[0]
    const c2 = room.combatants.p2[0]
    const round = makeRound(c1.id, [c1, c2])

    const after  = applyWinner(room, round, c1.id)
    const roomAfter = { ...room, combatants: after }
    const undone = undoRound(roomAfter, { ...round, winner: c1 })

    expect(undone.p1[0].wins).toBe(0)
    expect(undone.p1[0].losses).toBe(0)
    expect(undone.p2[0].wins).toBe(0)
    expect(undone.p2[0].losses).toBe(0)
    expect(undone.p1[0].battles).toHaveLength(0)
    expect(undone.p2[0].battles).toHaveLength(0)
  })

  it('does not mutate the original room', () => {
    const room = makeRoom()
    room.combatants.p1[0].wins = 2
    const c1 = room.combatants.p1[0]
    const c2 = room.combatants.p2[0]
    const round = makeRound(c1.id, [c1, c2])

    undoRound(room, round)
    expect(room.combatants.p1[0].wins).toBe(2)
  })
})

// --- tallyReactions -----------------------------------------------------------

describe('tallyReactions', () => {
  it('counts each reaction type correctly', () => {
    const pr = {
      p1: { c1: 'heart' },
      p2: { c1: 'heart' },
      p3: { c1: 'angry' },
    }
    expect(tallyReactions(pr, 'c1')).toEqual({ heart: 2, angry: 1, cry: 0 })
  })

  it('ignores reactions for other combatants', () => {
    const pr = { p1: { c2: 'heart' } }
    expect(tallyReactions(pr, 'c1')).toEqual({ heart: 0, angry: 0, cry: 0 })
  })

  it('handles null/undefined playerReactions', () => {
    expect(tallyReactions(null, 'c1')).toEqual({ heart: 0, angry: 0, cry: 0 })
    expect(tallyReactions(undefined, 'c1')).toEqual({ heart: 0, angry: 0, cry: 0 })
  })

  it('handles empty playerReactions', () => {
    expect(tallyReactions({}, 'c1')).toEqual({ heart: 0, angry: 0, cry: 0 })
  })
})

// --- toggleReaction -----------------------------------------------------------

describe('toggleReaction', () => {
  it('adds a reaction when none exists', () => {
    const result = toggleReaction({}, 'p1', 'c1', 'heart')
    expect(result.p1.c1).toBe('heart')
  })

  it('replaces a different emoji', () => {
    const pr = { p1: { c1: 'heart' } }
    const result = toggleReaction(pr, 'p1', 'c1', 'angry')
    expect(result.p1.c1).toBe('angry')
  })

  it('removes the emoji when toggled off (same emoji again)', () => {
    const pr = { p1: { c1: 'heart' } }
    const result = toggleReaction(pr, 'p1', 'c1', 'heart')
    expect(result.p1.c1).toBeUndefined()
  })

  it('does not affect other players reactions', () => {
    const pr = { p2: { c1: 'angry' } }
    const result = toggleReaction(pr, 'p1', 'c1', 'heart')
    expect(result.p2.c1).toBe('angry')
    expect(result.p1.c1).toBe('heart')
  })

  it('does not mutate original playerReactions', () => {
    const pr = { p1: { c1: 'heart' } }
    toggleReaction(pr, 'p1', 'c1', 'angry')
    expect(pr.p1.c1).toBe('heart')
  })
})

// --- isFinalRound -------------------------------------------------------------

describe('isFinalRound', () => {
  it('returns true when currentRound equals the total number of rounds', () => {
    const room = makeRoom({ currentRound: 8 })
    expect(isFinalRound(room)).toBe(true)
  })

  it('returns false before the last round', () => {
    const room = makeRoom({ currentRound: 7 })
    expect(isFinalRound(room)).toBe(false)
  })

  it('returns false when currentRound is 0', () => {
    const room = makeRoom({ currentRound: 0 })
    expect(isFinalRound(room)).toBe(false)
  })

  it('accounts for uneven rosters', () => {
    const room = makeRoom({ currentRound: 5 })
    room.combatants.p2 = room.combatants.p2.slice(0, 5)
    expect(isFinalRound(room)).toBe(true)
  })
})

// --- getCombatantsToPublish ---------------------------------------------------

describe('getCombatantsToPublish', () => {
  const roster = (ids) => ids.map(id => ({ id }))

  it('returns all roster combatant IDs for a full-roster game', () => {
    const combatants = { p1: roster(['a', 'b']), p2: roster(['c', 'd']) }
    const result = getCombatantsToPublish(combatants, [], 2)
    expect(result.sort()).toEqual(['a', 'b', 'c', 'd'].sort())
  })

  it('excludes players who submitted a partial roster (force-start case)', () => {
    const combatants = { p1: roster(['a', 'b']), p2: roster(['c']) }
    const result = getCombatantsToPublish(combatants, [], 2)
    expect(result.sort()).toEqual(['a', 'b'].sort())
  })

  it('includes variant IDs from evolution rounds', () => {
    const combatants = { p1: roster(['a']), p2: roster(['b']) }
    const rounds = [{ evolution: { toId: 'a2' } }]
    const result = getCombatantsToPublish(combatants, rounds, 1)
    expect(result.sort()).toEqual(['a', 'a2', 'b'].sort())
  })

  it('deduplicates IDs appearing in both roster and variants', () => {
    const combatants = { p1: roster(['a']), p2: roster(['b']) }
    const rounds = [{ evolution: { toId: 'a' } }]
    const result = getCombatantsToPublish(combatants, rounds, 1)
    expect(result.filter(id => id === 'a').length).toBe(1)
  })

  it('skips rounds without evolution', () => {
    const combatants = { p1: roster(['a']), p2: roster(['b']) }
    const rounds = [{ winner: { id: 'a' } }, { evolution: { toId: 'b2' } }]
    const result = getCombatantsToPublish(combatants, rounds, 1)
    expect(result.sort()).toEqual(['a', 'b', 'b2'].sort())
  })

  it('returns empty array when combatants is empty', () => {
    expect(getCombatantsToPublish({}, [], 2)).toEqual([])
  })

  it('Workshop combatants (stashed, source=created) are included by ID like any other', () => {
    const workshopId = 'workshop-combatant-id'
    const combatants = { p1: roster([workshopId, 'regular-id']) }
    const result = getCombatantsToPublish(combatants, [], 2)
    expect(result.sort()).toEqual(['regular-id', workshopId].sort())
  })
})

// --- authFlowFor --------------------------------------------------------------

describe('authFlowFor', () => {
  it('returns register when no user found', () => {
    expect(authFlowFor(null)).toBe('register')
    expect(authFlowFor(undefined)).toBe('register')
  })

  it('returns set_pin when user needs_reset', () => {
    expect(authFlowFor({ id: 'u1', username: 'Mike', needs_reset: true })).toBe('set_pin')
  })

  it('returns login for a normal existing user', () => {
    expect(authFlowFor({ id: 'u1', username: 'Mike', needs_reset: false })).toBe('login')
  })
})

// --- ownerLabel ---------------------------------------------------------------

describe('ownerLabel', () => {
  it('appends (guest) for guest players', () => {
    expect(ownerLabel('Alice', true)).toBe('Alice (guest)')
  })

  it('returns bare name for logged-in players', () => {
    expect(ownerLabel('Alice', false)).toBe('Alice')
  })
})

// --- makeBotCombatants --------------------------------------------------------

describe('makeBotCombatants', () => {
  let n = 0
  const seqId = () => 'id' + (++n)
  beforeEach(() => { n = 0 })

  it('returns 8 combatants by default', () => {
    const result = makeBotCombatants(0, 'bot_0', 'Bot Alpha', { idFn: seqId })
    expect(result).toHaveLength(8)
  })

  it('respects rosterSize option', () => {
    expect(makeBotCombatants(0, 'b', 'B', { rosterSize: 4, idFn: seqId })).toHaveLength(4)
    expect(makeBotCombatants(0, 'b', 'B', { rosterSize: 6, idFn: seqId })).toHaveLength(6)
  })

  it('uses the first template list for botIdx 0 or even', () => {
    const result = makeBotCombatants(0, 'bot_0', 'Bot Alpha', { idFn: seqId })
    expect(result[0].name).toBe(BOT_COMBATANTS[0][0])
  })

  it('uses the second template list for botIdx 1 or odd', () => {
    const result = makeBotCombatants(1, 'bot_1', 'Bot Beta', { idFn: seqId })
    expect(result[0].name).toBe(BOT_COMBATANTS[1][0])
  })

  it('wraps template list selection (botIdx 2 -> list 0)', () => {
    const r0 = makeBotCombatants(0, 'b', 'B', { idFn: seqId })
    n = 0
    const r2 = makeBotCombatants(2, 'b', 'B', { idFn: seqId })
    expect(r2.map(c => c.name)).toEqual(r0.map(c => c.name))
  })

  it('assigns ownerId and ownerName correctly', () => {
    const result = makeBotCombatants(0, 'bot_0', 'Bot Alpha', { idFn: seqId })
    result.forEach(c => {
      expect(c.ownerId).toBe('bot_0')
      expect(c.ownerName).toBe('Bot Alpha')
    })
  })

  it('marks all combatants as bots with zero stats', () => {
    const result = makeBotCombatants(0, 'bot_0', 'Bot Alpha', { idFn: seqId })
    result.forEach(c => {
      expect(c.isBot).toBe(true)
      expect(c.wins).toBe(0)
      expect(c.losses).toBe(0)
      expect(c.battles).toEqual([])
    })
  })

  it('assigns a unique id per combatant via idFn', () => {
    const result = makeBotCombatants(0, 'bot_0', 'Bot Alpha', { idFn: seqId })
    const ids = result.map(c => c.id)
    expect(new Set(ids).size).toBe(8)
  })

  it('uses BOT_BIOS in order', () => {
    const result = makeBotCombatants(0, 'bot_0', 'Bot Alpha', { idFn: seqId })
    result.forEach((c, i) => expect(c.bio).toBe(BOT_BIOS[i]))
  })
})

// --- makeBots -----------------------------------------------------------------

describe('makeBots', () => {
  it('returns the requested number of bots', () => {
    expect(makeBots(2)).toHaveLength(2)
    expect(makeBots(1)).toHaveLength(1)
  })

  it('names the first two bots Alpha and Beta', () => {
    const bots = makeBots(2)
    expect(bots[0].name).toBe('Bot Alpha')
    expect(bots[1].name).toBe('Bot Beta')
  })

  it('falls back to "Bot N" for indices beyond 1', () => {
    const bots = makeBots(3)
    expect(bots[2].name).toBe('Bot 2')
  })

  it('marks all bots as ready and isBot:true', () => {
    makeBots(2).forEach(b => {
      expect(b.isBot).toBe(true)
      expect(b.ready).toBe(true)
    })
  })

  it('gives each bot a deterministic stable id', () => {
    const bots = makeBots(2)
    expect(bots[0].id).toBe('bot_0')
    expect(bots[1].id).toBe('bot_1')
  })
})

// --- slotMatchesPrevWinner ----------------------------------------------------

describe('slotMatchesPrevWinner', () => {
  const winner = { id: 'gid1', name: 'Thunder Fist' }

  it('matches by exact name (case-insensitive)', () => {
    expect(slotMatchesPrevWinner(['Thunder Fist'], [null], 0, winner)).toBe(true)
    expect(slotMatchesPrevWinner(['thunder fist'], [null], 0, winner)).toBe(true)
    expect(slotMatchesPrevWinner(['THUNDER FIST'], [null], 0, winner)).toBe(true)
  })

  it('matches by global id', () => {
    expect(slotMatchesPrevWinner(['Something Else'], ['gid1'], 0, winner)).toBe(true)
  })

  it('does not match on wrong name and no id', () => {
    expect(slotMatchesPrevWinner(['Other Fighter'], [null], 0, winner)).toBe(false)
  })

  it('trims whitespace from the slot name before comparing', () => {
    expect(slotMatchesPrevWinner(['  Thunder Fist  '], [null], 0, winner)).toBe(true)
  })

  it('does not match when global id is null even if name also differs', () => {
    expect(slotMatchesPrevWinner(['Nope'], [null], 0, winner)).toBe(false)
  })

  it('checks the correct slot index', () => {
    const names = ['Wrong', 'Thunder Fist']
    const gids  = [null, null]
    expect(slotMatchesPrevWinner(names, gids, 0, winner)).toBe(false)
    expect(slotMatchesPrevWinner(names, gids, 1, winner)).toBe(true)
  })
})

// --- areAllPrevWinnersPlaced --------------------------------------------------

describe('areAllPrevWinnersPlaced', () => {
  it('returns true when every winner appears in at least one slot', () => {
    const winners = [{ id: 'g1', name: 'Fighter A' }, { id: 'g2', name: 'Fighter B' }]
    const names   = ['Fighter A', 'Fighter B', '', '', '', '', '', '']
    const gids    = Array(8).fill(null)
    expect(areAllPrevWinnersPlaced(winners, names, gids)).toBe(true)
  })

  it('returns false when a winner is not in any slot', () => {
    const winners = [{ id: 'g1', name: 'Fighter A' }, { id: 'g2', name: 'Missing One' }]
    const names   = ['Fighter A', '', '', '', '', '', '', '']
    const gids    = Array(8).fill(null)
    expect(areAllPrevWinnersPlaced(winners, names, gids)).toBe(false)
  })

  it('returns true when prevWinners is empty', () => {
    expect(areAllPrevWinnersPlaced([], ['Anything'], [null])).toBe(true)
  })

  it('matches via global id even if name differs', () => {
    const winners = [{ id: 'g1', name: 'Fighter A' }]
    const names   = ['Different Name']
    const gids    = ['g1']
    expect(areAllPrevWinnersPlaced(winners, names, gids)).toBe(true)
  })
})

// --- getUnplacedWinners -------------------------------------------------------

describe('getUnplacedWinners', () => {
  it('returns winners not found in any slot', () => {
    const winners = [{ id: 'g1', name: 'A' }, { id: 'g2', name: 'B' }]
    const names   = ['A', '', '', '', '', '', '', '']
    const gids    = Array(8).fill(null)
    const result  = getUnplacedWinners(winners, names, gids)
    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('B')
  })

  it('returns empty array when all winners are placed', () => {
    const winners = [{ id: 'g1', name: 'A' }]
    expect(getUnplacedWinners(winners, ['A'], [null])).toEqual([])
  })

  it('returns all winners when none are placed', () => {
    const winners = [{ id: 'g1', name: 'A' }, { id: 'g2', name: 'B' }]
    const result  = getUnplacedWinners(winners, ['', ''], [null, null])
    expect(result).toHaveLength(2)
  })

  it('is the complement of areAllPrevWinnersPlaced', () => {
    const winners = [{ id: 'g1', name: 'A' }, { id: 'g2', name: 'B' }]
    const names   = ['A', '']
    const gids    = [null, null]
    const unplaced = getUnplacedWinners(winners, names, gids)
    expect(unplaced.length > 0).toBe(!areAllPrevWinnersPlaced(winners, names, gids))
  })
})

// --- buildCombatantFromDraft --------------------------------------------------

describe('buildCombatantFromDraft', () => {
  it('trims name and bio', () => {
    const c = buildCombatantFromDraft('  Blaster  ', '  Born fighting.  ', null, 'p1', 'Alice')
    expect(c.name).toBe('Blaster')
    expect(c.bio).toBe('Born fighting.')
  })

  it('reuses globalId when provided', () => {
    const c = buildCombatantFromDraft('Blaster', '', 'existing-id', 'p1', 'Alice')
    expect(c.id).toBe('existing-id')
  })

  it('generates a new id when globalId is null', () => {
    const c = buildCombatantFromDraft('Blaster', '', null, 'p1', 'Alice', () => 'new-id')
    expect(c.id).toBe('new-id')
  })

  it('sets ownerId and ownerName', () => {
    const c = buildCombatantFromDraft('F', '', null, 'p1', 'Alice', () => 'x')
    expect(c.ownerId).toBe('p1')
    expect(c.ownerName).toBe('Alice')
  })

  it('initialises stats at zero', () => {
    const c = buildCombatantFromDraft('F', '', null, 'p1', 'Alice', () => 'x')
    expect(c.wins).toBe(0)
    expect(c.losses).toBe(0)
    expect(c.battles).toEqual([])
  })
})

// --- isDraftComplete ----------------------------------------------------------

describe('isDraftComplete', () => {
  const p1 = { id: 'p1', isBot: false }
  const p2 = { id: 'p2', isBot: false }
  const bot = { id: 'bot_0', isBot: true }
  const full8 = Array(8).fill({ id: 'c', name: 'F', bio: '' })

  it('returns true when all real players have 8 combatants (default rosterSize)', () => {
    expect(isDraftComplete([p1, p2], { p1: full8, p2: full8 })).toBe(true)
  })

  it('returns false when any real player has fewer than rosterSize', () => {
    expect(isDraftComplete([p1, p2], { p1: full8, p2: full8.slice(0, 7) })).toBe(false)
  })

  it('returns false when a player has no combatants yet', () => {
    expect(isDraftComplete([p1, p2], { p1: full8 })).toBe(false)
  })

  it('ignores bots', () => {
    expect(isDraftComplete([p1, bot], { p1: full8, bot_0: [] })).toBe(true)
  })

  it('returns true for a single real player who is done', () => {
    expect(isDraftComplete([p1], { p1: full8 })).toBe(true)
  })

  it('respects a custom rosterSize', () => {
    const full5 = Array(5).fill({ id: 'c', name: 'F', bio: '' })
    expect(isDraftComplete([p1], { p1: full5 }, 5)).toBe(true)
    expect(isDraftComplete([p1], { p1: full5 }, 8)).toBe(false)
  })
})

// --- getReadyPlayerCount ------------------------------------------------------

describe('getReadyPlayerCount', () => {
  const p1 = { id: 'p1', isBot: false }
  const p2 = { id: 'p2', isBot: false }
  const bot = { id: 'bot_0', isBot: true }
  const full8 = Array(8).fill({ id: 'c' })

  it('counts players with exactly rosterSize combatants (default 8)', () => {
    expect(getReadyPlayerCount([p1, p2], { p1: full8, p2: full8 })).toBe(2)
  })

  it('does not count players with fewer than rosterSize', () => {
    expect(getReadyPlayerCount([p1, p2], { p1: full8, p2: [] })).toBe(1)
  })

  it('does not count bots', () => {
    expect(getReadyPlayerCount([p1, bot], { p1: full8, bot_0: full8 })).toBe(1)
  })

  it('returns 0 when nobody is ready', () => {
    expect(getReadyPlayerCount([p1, p2], {})).toBe(0)
  })

  it('respects a custom rosterSize', () => {
    const full5 = Array(5).fill({ id: 'c' })
    expect(getReadyPlayerCount([p1, p2], { p1: full5, p2: full5 }, 5)).toBe(2)
    expect(getReadyPlayerCount([p1, p2], { p1: full5, p2: full5 }, 8)).toBe(0)
  })
})

// --- groupRoomsForHistory -----------------------------------------------------

describe('groupRoomsForHistory', () => {
  function room(id, overrides = {}) {
    return { id, code: id.toUpperCase(), createdAt: Date.now(), rounds: [], players: [], ...overrides }
  }

  it('returns empty array for no rooms', () => {
    expect(groupRoomsForHistory([])).toEqual([])
  })

  it('returns standalone items for unlinked rooms', () => {
    const rooms = [room('a'), room('b')]
    const result = groupRoomsForHistory(rooms)
    expect(result).toHaveLength(2)
    expect(result.every(i => i.type === 'standalone')).toBe(true)
  })

  it('groups rooms sharing a seriesId into one series item', () => {
    const sid = 'series1'
    const rooms = [
      room('a', { seriesId: sid, seriesIndex: 1 }),
      room('b', { seriesId: sid, seriesIndex: 2 }),
      room('c', { seriesId: sid, seriesIndex: 3 }),
    ]
    const result = groupRoomsForHistory(rooms)
    expect(result).toHaveLength(1)
    expect(result[0].type).toBe('series')
    expect(result[0].rooms).toHaveLength(3)
    expect(result[0].seriesId).toBe(sid)
  })

  it('sorts rooms within a series by seriesIndex', () => {
    const sid = 'sid'
    const rooms = [
      room('c', { seriesId: sid, seriesIndex: 3 }),
      room('a', { seriesId: sid, seriesIndex: 1 }),
      room('b', { seriesId: sid, seriesIndex: 2 }),
    ]
    const result = groupRoomsForHistory(rooms)
    expect(result[0].rooms.map(r => r.seriesIndex)).toEqual([1, 2, 3])
  })

  it('groups legacy linked rooms (prevRoomId/nextRoomId, no seriesId) into a series', () => {
    const r1 = room('g1', { nextRoomId: 'g2' })
    const r2 = room('g2', { prevRoomId: 'g1', nextRoomId: 'g3' })
    const r3 = room('g3', { prevRoomId: 'g2' })
    const result = groupRoomsForHistory([r1, r2, r3])
    expect(result).toHaveLength(1)
    expect(result[0].type).toBe('series')
    expect(result[0].rooms).toHaveLength(3)
  })

  it('sorts items newest-first by latestAt', () => {
    const older = room('x', { createdAt: 1000 })
    const newer = room('y', { createdAt: 2000 })
    const result = groupRoomsForHistory([older, newer])
    expect(result[0].room.id).toBe('y')
    expect(result[1].room.id).toBe('x')
  })

  it('stops chain walk when prevRoomId points outside the room set', () => {
    // r2 has a prevRoomId that isn't in the list - chainRoot should stop at r2 itself
    const r2 = room('r2', { prevRoomId: 'missing-room' })
    const result = groupRoomsForHistory([r2])
    // Still grouped as a series (solo chain) since prevRoomId is set - does not throw
    expect(result).toHaveLength(1)
    expect(result[0].type).toBe('series')
    expect(result[0].rooms).toHaveLength(1)
    expect(result[0].rooms[0].id).toBe('r2')
  })

  it('mixed: series and standalone both appear', () => {
    const sid = 'sX'
    const rooms = [
      room('a', { seriesId: sid, seriesIndex: 1 }),
      room('b', { seriesId: sid, seriesIndex: 2 }),
      room('standalone'),
    ]
    const result = groupRoomsForHistory(rooms)
    expect(result).toHaveLength(2)
    const types = result.map(i => i.type).sort()
    expect(types).toEqual(['series', 'standalone'])
  })
})

// --- prepareNextGame ----------------------------------------------------------

describe('prepareNextGame', () => {
  const baseRoom = {
    id: 'ROOM1', code: 'ROOM1', host: 'p1', phase: 'battle',
    players: [{ id: 'p1', name: 'Alice', isBot: false }],
    combatants: {}, rounds: [], currentRound: 0, createdAt: 1000,
  }

  it('preserves series ownership when the game host changes', () => {
    const room = { ...baseRoom, host: 'p2', seriesOwnerId: 'p1', seasonId: 's1' }
    const { newRoom, updatedCompletedRoom } = prepareNextGame(room, { newRoomCode: 'ROOM2', hostId: 'p2' })
    expect(newRoom.host).toBe('p2')
    expect(newRoom.seriesOwnerId).toBe('p1')
    expect(newRoom.seasonId).toBe('s1')
    expect(updatedCompletedRoom.seriesOwnerId).toBe('p1')
    expect(updatedCompletedRoom.phase).toBe('ended')
  })

  it('sets seriesId from completedRoom.id when no prior series', () => {
    const { newRoom, updatedCompletedRoom } = prepareNextGame(baseRoom, { newRoomCode: 'ROOM2', hostId: 'p1', now: 2000 })
    expect(newRoom.seriesId).toBe('ROOM1')
    expect(updatedCompletedRoom.seriesId).toBe('ROOM1')
  })

  it('keeps the tone for the next game', () => {
    const tone = { tags: ['spooky'], premise: 'After midnight' }
    expect(prepareNextGame({ ...baseRoom, tone }, { newRoomCode: 'ROOM2', hostId: 'p1' }).newRoom.tone).toEqual(tone)
    expect(prepareNextGame(baseRoom, { newRoomCode: 'ROOM2', hostId: 'p1' }).newRoom).not.toHaveProperty('tone')
  })

  it('inherits existing seriesId', () => {
    const room = { ...baseRoom, seriesId: 'ORIG', seriesIndex: 2 }
    const { newRoom, updatedCompletedRoom } = prepareNextGame(room, { newRoomCode: 'ROOM3', hostId: 'p1', now: 3000 })
    expect(newRoom.seriesId).toBe('ORIG')
    expect(updatedCompletedRoom.seriesId).toBe('ORIG')
  })

  it('increments seriesIndex', () => {
    const room = { ...baseRoom, seriesId: 'S1', seriesIndex: 1 }
    const { newRoom } = prepareNextGame(room, { newRoomCode: 'ROOM2', hostId: 'p1', now: 2000 })
    expect(newRoom.seriesIndex).toBe(2)
  })

  it('stamps seriesIndex: 1 on the completed room when first next-game', () => {
    const { updatedCompletedRoom } = prepareNextGame(baseRoom, { newRoomCode: 'ROOM2', hostId: 'p1', now: 2000 })
    expect(updatedCompletedRoom.seriesIndex).toBe(1)
  })

  it('sets prevRoomId and nextRoomId correctly', () => {
    const { newRoom, updatedCompletedRoom } = prepareNextGame(baseRoom, { newRoomCode: 'ROOM2', hostId: 'p1', now: 2000 })
    expect(newRoom.prevRoomId).toBe('ROOM1')
    expect(updatedCompletedRoom.nextRoomId).toBe('ROOM2')
  })

  it('starts new room with empty combatants and rounds', () => {
    const { newRoom } = prepareNextGame(baseRoom, { newRoomCode: 'ROOM2', hostId: 'p1', now: 2000 })
    expect(newRoom.combatants).toEqual({})
    expect(newRoom.rounds).toEqual([])
    expect(newRoom.phase).toBe('draft')
  })

  it('pre-populates bot combatants when devMode is true', () => {
    const room = {
      ...baseRoom,
      devMode: true,
      players: [
        { id: 'p1', name: 'Alice', isBot: false },
        { id: 'bot1', name: 'Robo', isBot: true },
      ],
    }
    const { newRoom } = prepareNextGame(room, { newRoomCode: 'ROOM2', hostId: 'p1', now: 2000 })
    expect(newRoom.combatants['bot1']).toBeDefined()
    expect(newRoom.combatants['bot1'].length).toBeGreaterThan(0)
  })

  it('translates evolved winners to their active form in prevWinners', () => {
    const room = {
      ...baseRoom,
      rounds: [{
        id: 'r1', number: 1,
        combatants: [{ id: 'c1', name: 'MJ', ownerId: 'p1', ownerName: 'Alice' }],
        winner: { id: 'c1', name: 'MJ', ownerId: 'p1' },
        picks: {},
        evolution: { fromId: 'c1', fromName: 'MJ', toId: 'c2', toName: 'MJ Evolved', toBio: 'new form', ownerId: 'p1', ownerName: 'Alice' },
      }],
    }
    const { newRoom } = prepareNextGame(room, { newRoomCode: 'ROOM2', hostId: 'p1', now: 2000 })
    const winners = newRoom.prevWinners?.p1 || []
    expect(winners.some(w => w.id === 'c2' && w.name === 'MJ Evolved')).toBe(true)
  })
})

// --- canForceStart ------------------------------------------------------------

describe('canForceStart', () => {
  it('returns true when host, 2+ ready, and at least 1 not ready', () => {
    expect(canForceStart(true, 2, 3)).toBe(true)
  })

  it('returns false when not host', () => {
    expect(canForceStart(false, 2, 3)).toBe(false)
  })

  it('returns false when fewer than 2 players ready', () => {
    expect(canForceStart(true, 1, 3)).toBe(false)
  })

  it('returns false when all players are ready (no need to force)', () => {
    expect(canForceStart(true, 3, 3)).toBe(false)
  })

  it('returns false when nobody is ready', () => {
    expect(canForceStart(true, 0, 3)).toBe(false)
  })
})

// --- startDraft and startWithReadyPlayers -------------------------------------

describe('startDraft', () => {
  const lobby = { phase: 'lobby', players: [{ id: 'p1' }, { id: 'p2' }], tone: null }

  it('moves a lobby with enough players to the draft and keeps everyone seated', () => {
    const late = { ...lobby, players: [...lobby.players, { id: 'p3' }] }
    expect(startDraft(late, { tags: ['odd'] })).toEqual({ ...late, phase: 'draft', tone: { tags: ['odd'] } })
  })

  it.each([
    ['the other player left', { ...lobby, players: [{ id: 'p1' }] }],
    ['the game already started', { ...lobby, phase: 'draft' }],
    ['the room was cancelled', { ...lobby, phase: 'ended' }],
  ])('returns null when %s', (_, room) => {
    expect(startDraft(room, null)).toBeNull()
  })
})

describe('startWithReadyPlayers', () => {
  const roster = ['a', 'b'].map(id => ({ id }))
  const draft = { phase: 'draft', settings: { rosterSize: 2 }, players: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }], combatants: { p1: roster, p2: roster } }

  it('starts the rounds when two rosters are locked', () => {
    expect(startWithReadyPlayers(draft)).toEqual({ ...draft, phase: 'battle' })
  })

  it.each([
    ['a ready player was removed', { ...draft, players: draft.players.slice(1) }],
    ['a roster is incomplete', { ...draft, combatants: { p1: roster, p2: roster.slice(1) } }],
    ['the rounds already started', { ...draft, phase: 'battle' }],
  ])('returns null when %s', (_, room) => {
    expect(startWithReadyPlayers(room)).toBeNull()
  })
})

// --- changeOpenRound ----------------------------------------------------------

describe('changeOpenRound', () => {
  const open = { phase: 'voting', currentRound: 2, rounds: [{ id: 'r1', winner: { id: 'c1' } }, { id: 'r2', winner: null, chat: ['hi'] }] }
  const mark = round => ({ ...round, marked: true })

  it('changes only the round on the table and leaves the given room alone', () => {
    const before = structuredClone(open)
    expect(changeOpenRound(open, 'r2', mark)).toEqual({ ...open, rounds: [open.rounds[0], { ...open.rounds[1], marked: true }] })
    expect(open).toEqual(before)
  })

  it.each([
    ['the table moved on to another round', open, 'r1'],
    ['the round has a winner', { ...open, rounds: [open.rounds[0], { id: 'r2', winner: { id: 'c1' } }] }, 'r2'],
    ['the round was drawn', { ...open, rounds: [open.rounds[0], { id: 'r2', draw: { combatantIds: [] } }] }, 'r2'],
    ['the game left the vote', { ...open, phase: 'ended' }, 'r2'],
    ['the round was undone', { ...open, currentRound: 0, rounds: [] }, 'r2'],
    ['the room is missing', null, 'r2'],
  ])('returns null when %s', (_, room, id) => {
    expect(changeOpenRound(room, id, mark)).toBeNull()
  })
})

// --- canUndoLastRound ---------------------------------------------------------

describe('canUndoLastRound', () => {
  const roundWithWinner    = { winner: { id: 'c1', name: 'F' } }
  const roundWithoutWinner = { winner: null }

  it('returns true for host, round > 0, and round has winner', () => {
    expect(canUndoLastRound(true, 1, roundWithWinner)).toBe(true)
  })

  it('returns false when not host', () => {
    expect(canUndoLastRound(false, 1, roundWithWinner)).toBe(false)
  })

  it('returns false when currentRound is 0', () => {
    expect(canUndoLastRound(true, 0, roundWithWinner)).toBe(false)
  })

  it('returns false when round has no winner yet', () => {
    expect(canUndoLastRound(true, 1, roundWithoutWinner)).toBe(false)
  })

  it('returns false when round is undefined', () => {
    expect(canUndoLastRound(true, 1, undefined)).toBe(false)
  })
})

// --- canEditCombatant ---------------------------------------------------------

describe('canEditCombatant', () => {
  it('returns true for the combatant owner', () => {
    expect(canEditCombatant('p1', 'p1', 'p2')).toBe(true)
  })

  it('returns true for the room host', () => {
    expect(canEditCombatant('p1', 'p2', 'p2')).toBe(true)
  })

  it('returns false for a third-party player', () => {
    expect(canEditCombatant('p1', 'p3', 'p2')).toBe(false)
  })

  it('returns true when owner and host are the same player', () => {
    expect(canEditCombatant('p1', 'p1', 'p1')).toBe(true)
  })
})

// --- extractPreviousWinners ---------------------------------------------------

describe('extractPreviousWinners', () => {
  function makeRound(winner) {
    return { id: 'rd' + winner.id, combatants: [], winner, picks: {} }
  }

  it('groups winners by ownerId', () => {
    const w1 = { id: 'c1', name: 'Titan',  bio: 'Mighty.', ownerId: 'p1' }
    const w2 = { id: 'c2', name: 'Specter', bio: 'Ghostly.', ownerId: 'p2' }
    const result = extractPreviousWinners([makeRound(w1), makeRound(w2)])
    expect(result.p1).toHaveLength(1)
    expect(result.p1[0].name).toBe('Titan')
    expect(result.p2[0].name).toBe('Specter')
  })

  it('accumulates multiple winners for the same player', () => {
    const w1 = { id: 'c1', name: 'A', bio: '', ownerId: 'p1' }
    const w2 = { id: 'c2', name: 'B', bio: '', ownerId: 'p1' }
    const result = extractPreviousWinners([makeRound(w1), makeRound(w2)])
    expect(result.p1).toHaveLength(2)
  })

  it('skips rounds without a winner', () => {
    const result = extractPreviousWinners([{ id: 'rd1', winner: null, combatants: [], picks: {} }])
    expect(Object.keys(result)).toHaveLength(0)
  })

  it('defaults bio to empty string when winner.bio is undefined', () => {
    const w = { id: 'c1', name: 'Fighter', ownerId: 'p1' } // no bio field
    const result = extractPreviousWinners([makeRound(w)])
    expect(result.p1[0].bio).toBe('')
  })

  it('returns an empty object for empty rounds', () => {
    expect(extractPreviousWinners([])).toEqual({})
  })

  it('handles null/undefined gracefully', () => {
    expect(() => extractPreviousWinners(null)).not.toThrow()
    expect(() => extractPreviousWinners(undefined)).not.toThrow()
  })

  it('only includes id, name, bio in each entry (not full combatant)', () => {
    const w = { id: 'c1', name: 'X', bio: 'Y', ownerId: 'p1', wins: 99, losses: 0 }
    const result = extractPreviousWinners([makeRound(w)])
    const entry = result.p1[0]
    expect(Object.keys(entry).sort()).toEqual(['bio', 'id', 'name'])
  })
})

// --- normalizeRoomSettings ----------------------------------------------------

describe('normalizeRoomSettings', () => {
  it('fills all defaults when passed undefined', () => {
    const s = normalizeRoomSettings(undefined)
    expect(s.rosterSize).toBe(8)
    expect(s.spectatorsAllowed).toBe(true)
    expect(s.anonymousCombatants).toBe(false)
    expect(s.blindVoting).toBe(false)
    expect(s.biosRequired).toBe(false)
    expect(s.allowEvolutions).toBe(true)
    expect(s.allowDraws).toBe(true)
    expect(s.allowMerges).toBe(true)
  })

  it('fills all defaults when passed an empty object', () => {
    const s = normalizeRoomSettings({})
    expect(s.rosterSize).toBe(8)
    expect(s.spectatorsAllowed).toBe(true)
    expect(s.allowEvolutions).toBe(true)
    expect(s.allowDraws).toBe(true)
    expect(s.allowMerges).toBe(true)
  })

  it('preserves explicit values', () => {
    const s = normalizeRoomSettings({ rosterSize: 5, blindVoting: true })
    expect(s.rosterSize).toBe(5)
    expect(s.blindVoting).toBe(true)
    expect(s.biosRequired).toBe(false) // still defaulted
  })

  it('preserves false explicitly set', () => {
    const s = normalizeRoomSettings({ spectatorsAllowed: false })
    expect(s.spectatorsAllowed).toBe(false)
  })

  it('allowEvolutions defaults to true, can be set false', () => {
    expect(normalizeRoomSettings({}).allowEvolutions).toBe(true)
    expect(normalizeRoomSettings({ allowEvolutions: false }).allowEvolutions).toBe(false)
  })

  it('allowDraws defaults to true, can be set false', () => {
    expect(normalizeRoomSettings({}).allowDraws).toBe(true)
    expect(normalizeRoomSettings({ allowDraws: false }).allowDraws).toBe(false)
  })

  it('allowMerges defaults to true, can be set false', () => {
    expect(normalizeRoomSettings({}).allowMerges).toBe(true)
    expect(normalizeRoomSettings({ allowMerges: false }).allowMerges).toBe(false)
  })

  it('isPublic defaults to false, can be set true', () => {
    expect(normalizeRoomSettings({}).isPublic).toBe(false)
    expect(normalizeRoomSettings({ isPublic: true }).isPublic).toBe(true)
  })

  it('is non-destructive - does not mutate the input', () => {
    const input = { rosterSize: 6 }
    const result = normalizeRoomSettings(input)
    expect(result).not.toBe(input)
    expect(input.biosRequired).toBeUndefined()
  })
})

// --- applyWinner - trap detection --------------------------------------------

describe('applyWinner trap detection', () => {
  function makeRoomWithCombatants(c1, c2) {
    return {
      combatants: { p1: [c1], p2: [c2] },
    }
  }

  it('sets trapTriggered when trap target is in the same round', () => {
    const trapper = { id: 'c1', ownerId: 'p1', wins: 0, losses: 0, battles: [], trapTarget: { targetId: 'c2' } }
    const target  = { id: 'c2', ownerId: 'p2', wins: 0, losses: 0, battles: [] }
    const round   = { id: 'r1', combatants: [trapper, target], winner: trapper }
    const room    = makeRoomWithCombatants(trapper, target)
    const result  = applyWinner(room, round, 'c1')
    expect(result.p1[0].trapTriggered).toBe(true)
  })

  it('does not set trapTriggered when trap target is not in the round', () => {
    const trapper = { id: 'c1', ownerId: 'p1', wins: 0, losses: 0, battles: [], trapTarget: { targetId: 'c99' } }
    const other   = { id: 'c2', ownerId: 'p2', wins: 0, losses: 0, battles: [] }
    const round   = { id: 'r1', combatants: [trapper, other], winner: trapper }
    const room    = makeRoomWithCombatants(trapper, other)
    const result  = applyWinner(room, round, 'c1')
    expect(result.p1[0].trapTriggered).toBeUndefined()
  })

  it('does not set trapTriggered on combatants with no trapTarget', () => {
    const c1 = { id: 'c1', ownerId: 'p1', wins: 0, losses: 0, battles: [] }
    const c2 = { id: 'c2', ownerId: 'p2', wins: 0, losses: 0, battles: [] }
    const round = { id: 'r1', combatants: [c1, c2], winner: c1 }
    const result = applyWinner(makeRoomWithCombatants(c1, c2), round, 'c1')
    expect(result.p1[0].trapTriggered).toBeUndefined()
    expect(result.p2[0].trapTriggered).toBeUndefined()
  })

  it('does not mutate the original room', () => {
    const c1 = { id: 'c1', ownerId: 'p1', wins: 0, losses: 0, battles: [] }
    const c2 = { id: 'c2', ownerId: 'p2', wins: 0, losses: 0, battles: [] }
    const room = makeRoomWithCombatants(c1, c2)
    const original = JSON.parse(JSON.stringify(room))
    applyWinner(room, { id: 'r1', combatants: [c1, c2], winner: c1 }, 'c1')
    expect(room).toEqual(original)
  })
})

// --- simulateGameToEnd --------------------------------------------------------

describe('simulateGameToEnd', () => {
  it('simulates all 8 rounds from a fresh game (currentRound 0)', () => {
    const room = makeRoom({ currentRound: 0, rounds: [] })
    const result = simulateGameToEnd(room)
    expect(result.rounds).toHaveLength(8)
    expect(result.currentRound).toBe(8)
    expect(result.phase).toBe('battle')
  })

  it('every simulated round has a winner', () => {
    const room = makeRoom({ currentRound: 0, rounds: [] })
    const result = simulateGameToEnd(room)
    result.rounds.forEach(r => {
      expect(r.winner).not.toBeNull()
      expect(r.winner).toBeDefined()
    })
  })

  it('continues from mid-game (currentRound 3, 3 completed rounds)', () => {
    const room = makeRoom({ currentRound: 0, rounds: [] })
    // Build 3 completed rounds manually
    let partial = simulateGameToEnd({ ...room, currentRound: 0, rounds: [] })
    // Trim to 3 rounds to simulate mid-game state
    partial = { ...partial, rounds: partial.rounds.slice(0, 3), currentRound: 3 }
    const result = simulateGameToEnd(partial)
    expect(result.rounds).toHaveLength(8)
    expect(result.currentRound).toBe(8)
  })

  it('resolves an open (winner-less) round in-place without duplicating it', () => {
    const room = makeRoom({ currentRound: 0, rounds: [] })
    const c1 = room.combatants.p1[0]
    const c2 = room.combatants.p2[0]
    // Simulate round 1 open - round exists, no winner
    const openRound = { id: 'rd_open', number: 1, combatants: [c1, c2], picks: {}, winner: null, createdAt: Date.now() }
    const midRoom = { ...room, currentRound: 1, rounds: [openRound] }
    const result = simulateGameToEnd(midRoom)
    // Round 1 should be resolved in-place (same id), not duplicated
    expect(result.rounds[0].id).toBe('rd_open')
    expect(result.rounds[0].winner).not.toBeNull()
    expect(result.rounds).toHaveLength(8)
  })

  it('accumulates win/loss stats on combatants', () => {
    const room = makeRoom({ currentRound: 0, rounds: [] })
    const result = simulateGameToEnd(room)
    // Each player's combatants should have 1 win+loss total across all 8 slots
    const p1Stats = result.combatants.p1.map(c => c.wins + c.losses)
    const p2Stats = result.combatants.p2.map(c => c.wins + c.losses)
    p1Stats.forEach(total => expect(total).toBe(1))
    p2Stats.forEach(total => expect(total).toBe(1))
  })

  it('each combatant gets exactly one round record', () => {
    const room = makeRoom({ currentRound: 0, rounds: [] })
    const result = simulateGameToEnd(room)
    result.combatants.p1.forEach(c => expect(c.battles).toHaveLength(1))
    result.combatants.p2.forEach(c => expect(c.battles).toHaveLength(1))
  })

  it('breaks early if a matchup slot is empty', () => {
    const room = makeRoom()
    // Give p2 only 3 combatants - totalRounds will be 3
    room.combatants.p2 = room.combatants.p2.slice(0, 3)
    const result = simulateGameToEnd({ ...room, currentRound: 0, rounds: [] })
    expect(result.rounds).toHaveLength(3)
  })

  it("sets phase to 'battle' even when totalRounds is 0", () => {
    const room = makeRoom()
    room.combatants.p1 = []
    const result = simulateGameToEnd({ ...room, currentRound: 0, rounds: [] })
    expect(result.rounds).toHaveLength(0)
    expect(result.phase).toBe('battle')
  })

  it('does not mutate the original room', () => {
    const room = makeRoom({ currentRound: 0, rounds: [] })
    const original = JSON.parse(JSON.stringify(room))
    simulateGameToEnd(room)
    expect(room).toEqual(original)
  })

  it('winner is always one of the round combatants', () => {
    const room = makeRoom({ currentRound: 0, rounds: [] })
    const result = simulateGameToEnd(room)
    result.rounds.forEach(r => {
      const ids = r.combatants.map(c => c.id)
      expect(ids).toContain(r.winner.id)
    })
  })
})

// --- playlistArena -----------------------------------------------------------

describe('playlistArena', () => {
  const arena = id => ({ id, name: id })
  const playlist = [arena('lake'), arena('barn'), arena('roof')]
  const round = (number, id, into) => ({ number, arena: arena(id), ...(into && { arenaEvolution: { variantId: into, snapshot: arena(into) } }) })
  const at = (rounds, number, arenas = playlist) => playlistArena(arenas, rounds, number)?.id

  it('plays the playlist in order and starts again at the end', () => {
    expect([1, 2, 3, 4].map(number => at([], number))).toEqual(['lake', 'barn', 'roof', 'lake'])
    expect(playlistArena([], [], 1)).toBeNull()
  })

  it('gives an evolved arena only its own slot', () => {
    const rounds = [round(1, 'lake', 'ice')]
    expect([2, 3, 4, 5].map(number => at(rounds, number))).toEqual(['barn', 'roof', 'ice', 'barn'])
  })

  it('keeps every form in its slot, including one that evolved again', () => {
    const rounds = [round(1, 'lake', 'ice'), round(2, 'barn', 'ash'), round(3, 'roof'), round(4, 'ice', 'steam')]
    expect([5, 6, 7].map(number => at(rounds, number))).toEqual(['ash', 'roof', 'steam'])
  })

  it('leaves the same arena in another slot alone', () => {
    expect(at([round(1, 'lake', 'ice')], 2, [arena('lake'), arena('lake')])).toBe('lake')
  })

  it('ignores a form whose arena is no longer in the slot', () => {
    expect(at([round(1, 'lake', 'ice')], 3, [arena('barn'), arena('roof')])).toBe('barn')
  })
})

// --- season progress ---------------------------------------------------------

describe('season progress', () => {
  const played = { id: 'A', seriesId: 'A', phase: 'ended' }
  const second = { id: 'B', seriesId: 'A', phase: 'battle' }
  const canceledDraft = { id: 'C', seriesId: 'A', phase: 'ended', cancelledAt: 1 }
  const canceledLobby = { id: 'D', phase: 'ended', cancelledAt: 1 }

  it('leaves out canceled and dev rooms', () => {
    expect(seasonGames([played, second, canceledDraft, canceledLobby, { id: 'E', devMode: true }])).toEqual([played, second])
    expect(seasonGames(null)).toEqual([])
  })

  it('counts each series once and a canceled room not at all', () => {
    expect(countSeasonSeries([played, second, canceledDraft])).toBe(1)
    expect(countSeasonSeries([played, canceledLobby, { id: 'F', phase: 'lobby' }])).toBe(2)
    expect(countSeasonSeries([canceledLobby])).toBe(0)
  })
})

// --- computeSeriesStandings ---------------------------------------------------

describe('computeSeriesStandings', () => {
  const p1 = { id: 'p1', name: 'Alice', isBot: false }
  const p2 = { id: 'p2', name: 'Bob',   isBot: false }
  const bot = { id: 'bot1', name: 'Bot', isBot: true }

  function makeRoom(players, rounds, opts = {}) {
    return { id: 'r' + Math.random(), players, rounds, devMode: false, ...opts }
  }

  it('returns empty array for no rooms', () => {
    expect(computeSeriesStandings([])).toEqual([])
    expect(computeSeriesStandings(null)).toEqual([])
  })

  it('does not count a canceled draft as a game', () => {
    const rounds = [{ winner: { id: 'c1', ownerId: 'p1' }, combatants: [{ id: 'c1', ownerId: 'p1' }, { id: 'c2', ownerId: 'p2' }] }]
    const rows = computeSeriesStandings([makeRoom([p1, p2], rounds), makeRoom([p1, p2], [], { phase: 'ended', cancelledAt: 1 })])
    expect(rows.map(row => row.games)).toEqual([1, 1])
  })

  it('counts wins and losses across a single room', () => {
    const rounds = [
      { winner: { id: 'c1', ownerId: 'p1' }, combatants: [{ id: 'c1', ownerId: 'p1' }, { id: 'c2', ownerId: 'p2' }] },
      { winner: { id: 'c3', ownerId: 'p2' }, combatants: [{ id: 'c3', ownerId: 'p2' }, { id: 'c4', ownerId: 'p1' }] },
    ]
    const rows = computeSeriesStandings([makeRoom([p1, p2], rounds)])
    const alice = rows.find(r => r.playerId === 'p1')
    const bob   = rows.find(r => r.playerId === 'p2')
    expect(alice).toMatchObject({ wins: 1, losses: 1, games: 1 })
    expect(bob).toMatchObject({ wins: 1, losses: 1, games: 1 })
  })

  it('accumulates across multiple rooms', () => {
    const winRound = (winnerId, loserId) => ({
      winner: { id: 'c-' + winnerId, ownerId: winnerId },
      combatants: [{ id: 'c-' + winnerId, ownerId: winnerId }, { id: 'c-' + loserId, ownerId: loserId }],
    })
    const room1 = makeRoom([p1, p2], [winRound('p1', 'p2'), winRound('p1', 'p2')])
    const room2 = makeRoom([p1, p2], [winRound('p2', 'p1')])
    const rows = computeSeriesStandings([room1, room2])
    const alice = rows.find(r => r.playerId === 'p1')
    const bob   = rows.find(r => r.playerId === 'p2')
    expect(alice).toMatchObject({ wins: 2, losses: 1, games: 2 })
    expect(bob).toMatchObject({ wins: 1, losses: 2, games: 2 })
  })

  it('sorts by wins descending, losses ascending as tiebreak', () => {
    const winRound = (winnerId, loserId) => ({
      winner: { id: 'c-' + winnerId, ownerId: winnerId },
      combatants: [{ id: 'c-' + winnerId, ownerId: winnerId }, { id: 'c-' + loserId, ownerId: loserId }],
    })
    const room = makeRoom([p1, p2], [winRound('p1', 'p2'), winRound('p1', 'p2'), winRound('p2', 'p1')])
    const rows = computeSeriesStandings([room])
    expect(rows[0].playerId).toBe('p1')
    expect(rows[1].playerId).toBe('p2')
  })

  it('counts draws for both combatant owners', () => {
    const drawRound = {
      draw: true,
      combatants: [{ id: 'c1', ownerId: 'p1' }, { id: 'c2', ownerId: 'p2' }],
    }
    const rows = computeSeriesStandings([makeRoom([p1, p2], [drawRound])])
    const alice = rows.find(r => r.playerId === 'p1')
    const bob   = rows.find(r => r.playerId === 'p2')
    expect(alice).toMatchObject({ wins: 0, losses: 0, draws: 1 })
    expect(bob).toMatchObject({ wins: 0, losses: 0, draws: 1 })
  })

  it('skips devMode rooms', () => {
    const round = { winner: { id: 'c1', ownerId: 'p1' }, combatants: [{ id: 'c1', ownerId: 'p1' }, { id: 'c2', ownerId: 'p2' }] }
    const rows = computeSeriesStandings([makeRoom([p1, p2], [round], { devMode: true })])
    expect(rows).toEqual([])
  })

  it('excludes bots from standings', () => {
    const round = { winner: { id: 'c1', ownerId: 'p1' }, combatants: [{ id: 'c1', ownerId: 'p1' }, { id: 'c2', ownerId: 'bot1' }] }
    const rows = computeSeriesStandings([makeRoom([p1, bot], [round])])
    expect(rows.find(r => r.playerId === 'bot1')).toBeUndefined()
    expect(rows.find(r => r.playerId === 'p1')).toMatchObject({ wins: 1, games: 1 })
  })

  it('handles rooms with no completed rounds', () => {
    const rows = computeSeriesStandings([makeRoom([p1, p2], [])])
    expect(rows.find(r => r.playerId === 'p1')).toMatchObject({ wins: 0, losses: 0, draws: 0, games: 1 })
  })

  it('handles rooms with no rounds key at all', () => {
    const room = { id: 'r1', players: [p1, p2], devMode: false }
    expect(() => computeSeriesStandings([room])).not.toThrow()
    const rows = computeSeriesStandings([room])
    expect(rows.find(r => r.playerId === 'p1')).toMatchObject({ games: 1 })
  })

  it('does not credit a draw to a combatant whose owner is not in standings (e.g. bot)', () => {
    const drawRound = {
      draw: true,
      combatants: [{ id: 'c1', ownerId: 'p1' }, { id: 'cbot', ownerId: 'bot1' }],
    }
    const rows = computeSeriesStandings([makeRoom([p1, bot], [drawRound])])
    const alice = rows.find(r => r.playerId === 'p1')
    // p1 gets a draw credit; bot1 is excluded from standings
    expect(alice).toMatchObject({ draws: 1 })
    expect(rows.find(r => r.playerId === 'bot1')).toBeUndefined()
  })

  it('scores partial draw, shared advance, and merge with someone left out', () => {
    const p3 = { id: 'p3', name: 'Cara', isBot: false }
    const combatants = [{ id: 'c1', ownerId: 'p1' }, { id: 'c2', ownerId: 'p2' }, { id: 'c3', ownerId: 'p3' }]
    const rounds = [
      { combatants, draw: { combatantIds: ['c1', 'c2'] } },
      { combatants, draw: { combatantIds: ['c1', 'c2'] }, drawOutcome: 'all_advance' },
      { combatants, draw: { combatantIds: ['c1', 'c2'] }, drawOutcome: 'all_advance', merge: { fromIds: ['c1', 'c2'] } },
    ]
    const rows = computeSeriesStandings([makeRoom([p1, p2, p3], rounds)])
    expect(rows.find(r => r.playerId === 'p1')).toMatchObject({ wins: 2, losses: 0, draws: 1 })
    expect(rows.find(r => r.playerId === 'p3')).toMatchObject({ wins: 0, losses: 2, draws: 0 })
  })
})

// --- applyDraw / undoRound (draw) ---------------------------------------------

describe('applyDraw', () => {
  const room = {
    combatants: {
      p1: [{ id: 'c1', name: 'A', wins: 1, losses: 0, draws: 0, battles: [] }],
      p2: [{ id: 'c2', name: 'B', wins: 0, losses: 1, draws: 0, battles: [] }],
    },
  }
  const round = { id: 'r1', combatants: [{ id: 'c1', name: 'A', ownerId: 'p1' }, { id: 'c2', name: 'B', ownerId: 'p2' }] }

  it('increments draws for both combatants', () => {
    const result = applyDraw(room, round)
    expect(result.p1[0].draws).toBe(1)
    expect(result.p2[0].draws).toBe(1)
  })

  it('does not increment wins or losses', () => {
    const result = applyDraw(room, round)
    expect(result.p1[0].wins).toBe(1)
    expect(result.p1[0].losses).toBe(0)
    expect(result.p2[0].wins).toBe(0)
    expect(result.p2[0].losses).toBe(1)
  })

  it('appends draw round records for both', () => {
    const result = applyDraw(room, round)
    expect(result.p1[0].battles).toHaveLength(1)
    expect(result.p1[0].battles[0]).toMatchObject({ roundId: 'r1', result: 'draw', opponent: 'B' })
    expect(result.p2[0].battles[0]).toMatchObject({ roundId: 'r1', result: 'draw', opponent: 'A' })
  })

  it('does not mutate input', () => {
    const original = JSON.parse(JSON.stringify(room))
    applyDraw(room, round)
    expect(room).toEqual(original)
  })
})

describe('undoRound (draw)', () => {
  const room = {
    combatants: {
      p1: [{ id: 'c1', name: 'A', wins: 0, losses: 0, draws: 1, battles: [{ roundId: 'r1', result: 'draw' }] }],
      p2: [{ id: 'c2', name: 'B', wins: 0, losses: 0, draws: 1, battles: [{ roundId: 'r1', result: 'draw' }] }],
    },
  }
  const round = { id: 'r1', draw: true, combatants: [{ id: 'c1', ownerId: 'p1' }, { id: 'c2', ownerId: 'p2' }] }

  it('decrements draws for both combatants', () => {
    const result = undoRound(room, round)
    expect(result.p1[0].draws).toBe(0)
    expect(result.p2[0].draws).toBe(0)
  })

  it('removes round records for that round', () => {
    const result = undoRound(room, round)
    expect(result.p1[0].battles).toHaveLength(0)
    expect(result.p2[0].battles).toHaveLength(0)
  })

  it('clamps draws to 0, never negative', () => {
    const noDraws = { combatants: { p1: [{ id: 'c1', draws: 0, battles: [] }], p2: [{ id: 'c2', draws: 0, battles: [] }] } }
    const result = undoRound(noDraws, round)
    expect(result.p1[0].draws).toBe(0)
  })

  it('returns unchanged combatants when round is not resolved', () => {
    const unresolved = { id: 'r9', combatants: round.combatants }
    const result = undoRound(room, unresolved)
    expect(result).toEqual(room.combatants)
  })
})

describe('canUndoLastRound (draw)', () => {
  it('allows undo of a draw round', () => {
    expect(canUndoLastRound(true, 1, { draw: true, combatants: [] })).toBe(true)
  })

  it('disallows undo when round has no winner and no draw', () => {
    expect(canUndoLastRound(true, 1, { combatants: [] })).toBe(false)
  })
})

// --- applyDraw partial draw ---------------------------------------------------

describe('applyDraw (partial draw)', () => {
  const room = {
    combatants: {
      p1: [{ id: 'c1', name: 'A', wins: 0, losses: 0, draws: 0, battles: [] }],
      p2: [{ id: 'c2', name: 'B', wins: 0, losses: 0, draws: 0, battles: [] }],
      p3: [{ id: 'c3', name: 'C', wins: 0, losses: 0, draws: 0, battles: [] }],
    },
  }
  const round = {
    id: 'r1',
    draw: { combatantIds: ['c1', 'c2'] },
    combatants: [
      { id: 'c1', name: 'A', ownerId: 'p1' },
      { id: 'c2', name: 'B', ownerId: 'p2' },
      { id: 'c3', name: 'C', ownerId: 'p3' },
    ],
  }

  it('increments draws only for combatants in combatantIds', () => {
    const result = applyDraw(room, round)
    expect(result.p1[0].draws).toBe(1)
    expect(result.p2[0].draws).toBe(1)
    expect(result.p3[0].draws).toBe(0)
  })

  it('increments losses for combatants not in combatantIds', () => {
    const result = applyDraw(room, round)
    expect(result.p1[0].losses).toBe(0)
    expect(result.p2[0].losses).toBe(0)
    expect(result.p3[0].losses).toBe(1)
  })

  it('appends draw battle records for drawers and loss record for the rest', () => {
    const result = applyDraw(room, round)
    expect(result.p1[0].battles[0]).toMatchObject({ roundId: 'r1', result: 'draw' })
    expect(result.p2[0].battles[0]).toMatchObject({ roundId: 'r1', result: 'draw' })
    expect(result.p3[0].battles[0]).toMatchObject({ roundId: 'r1', result: 'loss' })
  })

  it('does not mutate input', () => {
    const original = JSON.parse(JSON.stringify(room))
    applyDraw(room, round)
    expect(room).toEqual(original)
  })
})

describe('applyDraw (legacy boolean)', () => {
  const room = {
    combatants: {
      p1: [{ id: 'c1', name: 'A', wins: 0, losses: 2, draws: 0, battles: [] }],
      p2: [{ id: 'c2', name: 'B', wins: 0, losses: 1, draws: 0, battles: [] }],
    },
  }
  const round = {
    id: 'r1',
    draw: true,
    combatants: [{ id: 'c1', name: 'A', ownerId: 'p1' }, { id: 'c2', name: 'B', ownerId: 'p2' }],
  }

  it('increments draws for all combatants and does not touch losses', () => {
    const result = applyDraw(room, round)
    expect(result.p1[0].draws).toBe(1)
    expect(result.p2[0].draws).toBe(1)
    expect(result.p1[0].losses).toBe(2)
    expect(result.p2[0].losses).toBe(1)
  })
})

describe('undoRound (partial draw)', () => {
  const room = {
    combatants: {
      p1: [{ id: 'c1', draws: 1, losses: 0, battles: [{ roundId: 'r1', result: 'draw' }] }],
      p2: [{ id: 'c2', draws: 1, losses: 0, battles: [{ roundId: 'r1', result: 'draw' }] }],
      p3: [{ id: 'c3', draws: 0, losses: 1, battles: [{ roundId: 'r1', result: 'loss' }] }],
    },
  }
  const round = {
    id: 'r1',
    draw: { combatantIds: ['c1', 'c2'] },
    combatants: [
      { id: 'c1', ownerId: 'p1' },
      { id: 'c2', ownerId: 'p2' },
      { id: 'c3', ownerId: 'p3' },
    ],
  }

  it('decrements draws for drawers and losses for the rest', () => {
    const result = undoRound(room, round)
    expect(result.p1[0].draws).toBe(0)
    expect(result.p2[0].draws).toBe(0)
    expect(result.p3[0].losses).toBe(0)
  })

  it('does not decrement draws for the loser', () => {
    const result = undoRound(room, round)
    expect(result.p3[0].draws).toBe(0)
  })

  it('does not decrement losses for drawers', () => {
    const result = undoRound(room, round)
    expect(result.p1[0].losses).toBe(0)
    expect(result.p2[0].losses).toBe(0)
  })

  it('removes battle records for the round from all combatants', () => {
    const result = undoRound(room, round)
    expect(result.p1[0].battles).toHaveLength(0)
    expect(result.p2[0].battles).toHaveLength(0)
    expect(result.p3[0].battles).toHaveLength(0)
  })

  it('clamps losses to 0 never negative', () => {
    const noLoss = {
      combatants: {
        p1: [{ id: 'c1', draws: 1, losses: 0, battles: [] }],
        p2: [{ id: 'c2', draws: 1, losses: 0, battles: [] }],
        p3: [{ id: 'c3', draws: 0, losses: 0, battles: [] }],
      },
    }
    const result = undoRound(noLoss, round)
    expect(result.p3[0].losses).toBe(0)
  })
})

// --- drawOutcome: all_advance / no_advance ------------------------------------

describe('applyDraw (all_advance)', () => {
  const room = {
    combatants: {
      p1: [{ id: 'c1', name: 'A', wins: 0, losses: 0, draws: 0, battles: [] }],
      p2: [{ id: 'c2', name: 'B', wins: 0, losses: 0, draws: 0, battles: [] }],
    },
  }
  const round = {
    id: 'r1',
    draw: true,
    drawOutcome: 'all_advance',
    combatants: [{ id: 'c1', name: 'A', ownerId: 'p1' }, { id: 'c2', name: 'B', ownerId: 'p2' }],
  }

  it('increments wins (not draws) for all combatants', () => {
    const result = applyDraw(room, round)
    expect(result.p1[0].wins).toBe(1)
    expect(result.p2[0].wins).toBe(1)
    expect(result.p1[0].draws).toBe(0)
    expect(result.p2[0].draws).toBe(0)
  })

  it('does not touch losses', () => {
    const result = applyDraw(room, round)
    expect(result.p1[0].losses).toBe(0)
    expect(result.p2[0].losses).toBe(0)
  })

  it('appends win battle records', () => {
    const result = applyDraw(room, round)
    expect(result.p1[0].battles[0]).toMatchObject({ roundId: 'r1', result: 'win' })
    expect(result.p2[0].battles[0]).toMatchObject({ roundId: 'r1', result: 'win' })
  })
})

describe('applyDraw (no_advance default)', () => {
  const room = {
    combatants: {
      p1: [{ id: 'c1', name: 'A', wins: 0, losses: 0, draws: 0, battles: [] }],
      p2: [{ id: 'c2', name: 'B', wins: 0, losses: 0, draws: 0, battles: [] }],
    },
  }

  it('increments draws when drawOutcome is no_advance', () => {
    const round = { id: 'r1', draw: true, drawOutcome: 'no_advance', combatants: [{ id: 'c1', name: 'A', ownerId: 'p1' }, { id: 'c2', name: 'B', ownerId: 'p2' }] }
    const result = applyDraw(room, round)
    expect(result.p1[0].draws).toBe(1)
    expect(result.p1[0].wins).toBe(0)
  })

  it('increments draws when drawOutcome is absent (default)', () => {
    const round = { id: 'r1', draw: true, combatants: [{ id: 'c1', name: 'A', ownerId: 'p1' }, { id: 'c2', name: 'B', ownerId: 'p2' }] }
    const result = applyDraw(room, round)
    expect(result.p1[0].draws).toBe(1)
    expect(result.p1[0].wins).toBe(0)
  })
})

describe('applyDraw (all_advance + partial draw)', () => {
  const room = {
    combatants: {
      p1: [{ id: 'c1', name: 'A', wins: 0, losses: 0, draws: 0, battles: [] }],
      p2: [{ id: 'c2', name: 'B', wins: 0, losses: 0, draws: 0, battles: [] }],
      p3: [{ id: 'c3', name: 'C', wins: 0, losses: 0, draws: 0, battles: [] }],
    },
  }
  const round = {
    id: 'r1',
    draw: { combatantIds: ['c1', 'c2'] },
    drawOutcome: 'all_advance',
    combatants: [
      { id: 'c1', name: 'A', ownerId: 'p1' },
      { id: 'c2', name: 'B', ownerId: 'p2' },
      { id: 'c3', name: 'C', ownerId: 'p3' },
    ],
  }

  it('gives wins to drawers and losses to non-drawers', () => {
    const result = applyDraw(room, round)
    expect(result.p1[0].wins).toBe(1)
    expect(result.p2[0].wins).toBe(1)
    expect(result.p3[0].wins).toBe(0)
    expect(result.p3[0].losses).toBe(1)
  })

  it('does not increment draws for anyone', () => {
    const result = applyDraw(room, round)
    expect(result.p1[0].draws).toBe(0)
    expect(result.p2[0].draws).toBe(0)
    expect(result.p3[0].draws).toBe(0)
  })
})

describe('undoRound (all_advance draw)', () => {
  const room = {
    combatants: {
      p1: [{ id: 'c1', wins: 1, draws: 0, losses: 0, battles: [{ roundId: 'r1', result: 'win' }] }],
      p2: [{ id: 'c2', wins: 1, draws: 0, losses: 0, battles: [{ roundId: 'r1', result: 'win' }] }],
    },
  }
  const round = {
    id: 'r1',
    draw: true,
    drawOutcome: 'all_advance',
    combatants: [{ id: 'c1', ownerId: 'p1' }, { id: 'c2', ownerId: 'p2' }],
  }

  it('decrements wins (not draws) for all drawers', () => {
    const result = undoRound(room, round)
    expect(result.p1[0].wins).toBe(0)
    expect(result.p2[0].wins).toBe(0)
    expect(result.p1[0].draws).toBe(0)
    expect(result.p2[0].draws).toBe(0)
  })

  it('does not touch losses', () => {
    const result = undoRound(room, round)
    expect(result.p1[0].losses).toBe(0)
    expect(result.p2[0].losses).toBe(0)
  })

  it('removes battle records', () => {
    const result = undoRound(room, round)
    expect(result.p1[0].battles).toHaveLength(0)
    expect(result.p2[0].battles).toHaveLength(0)
  })

  it('clamps wins to 0 never negative', () => {
    const noWins = {
      combatants: {
        p1: [{ id: 'c1', wins: 0, draws: 0, losses: 0, battles: [] }],
        p2: [{ id: 'c2', wins: 0, draws: 0, losses: 0, battles: [] }],
      },
    }
    const result = undoRound(noWins, round)
    expect(result.p1[0].wins).toBe(0)
  })
})

// --- applyMerge ---------------------------------------------------------------

describe('applyMerge', () => {
  const room = {
    combatants: {
      p1: [{ id: 'c1', name: 'A', wins: 1, losses: 0, draws: 0, battles: [] }],
      p2: [{ id: 'c2', name: 'B', wins: 0, losses: 1, draws: 0, battles: [] }],
      p3: [{ id: 'c3', name: 'C', wins: 0, losses: 0, draws: 0, battles: [] }],
    },
  }
  const round = {
    id: 'r1',
    combatants: [
      { id: 'c1', name: 'A', ownerId: 'p1' },
      { id: 'c2', name: 'B', ownerId: 'p2' },
      { id: 'c3', name: 'C', ownerId: 'p3' },
    ],
    merge: {
      fromIds:   ['c1', 'c2', 'c3'],
      fromNames: ['A', 'B', 'C'],
      toId:      'merged-1',
      toName:    'ABC',
    },
  }

  it('increments wins for all parent combatants', () => {
    const result = applyMerge(room, round)
    expect(result.p1[0].wins).toBe(2)
    expect(result.p2[0].wins).toBe(1)
    expect(result.p3[0].wins).toBe(1)
  })

  it('does not touch losses or draws', () => {
    const result = applyMerge(room, round)
    expect(result.p1[0].losses).toBe(0)
    expect(result.p2[0].losses).toBe(1)
    expect(result.p1[0].draws).toBe(0)
  })

  it('appends win battle records with correct opponent list', () => {
    const result = applyMerge(room, round)
    expect(result.p1[0].battles).toHaveLength(1)
    expect(result.p1[0].battles[0]).toMatchObject({ roundId: 'r1', result: 'win' })
    expect(result.p1[0].battles[0].opponent).toContain('B')
    expect(result.p1[0].battles[0].opponent).toContain('C')
    expect(result.p1[0].battles[0].opponent).not.toContain('A')
  })

  it('does not affect combatants not in fromIds', () => {
    const roomWithExtra = {
      combatants: {
        ...room.combatants,
        p4: [{ id: 'c4', name: 'D', wins: 5, losses: 0, draws: 0, battles: [] }],
      },
    }
    const partialRound = {
      ...round,
      combatants: [...round.combatants, { id: 'c4', name: 'D', ownerId: 'p4' }],
      merge: { ...round.merge, fromIds: ['c1', 'c2'], fromNames: ['A', 'B'] },
    }
    const result = applyMerge(roomWithExtra, partialRound)
    expect(result.p4[0].wins).toBe(5)
    expect(result.p4[0].battles).toHaveLength(0)
  })

  it('does not mutate input', () => {
    const original = JSON.parse(JSON.stringify(room))
    applyMerge(room, round)
    expect(room).toEqual(original)
  })

  it('returns unchanged combatants when round has no merge', () => {
    const result = applyMerge(room, { ...round, merge: undefined })
    expect(result).toEqual(room.combatants)
  })
})

describe('undoRound (merge)', () => {
  const room = {
    combatants: {
      p1: [{ id: 'c1', wins: 2, losses: 0, draws: 0, battles: [{ roundId: 'r1', result: 'win' }] }],
      p2: [{ id: 'c2', wins: 1, losses: 1, draws: 0, battles: [{ roundId: 'r1', result: 'win' }] }],
      p3: [{ id: 'c3', wins: 1, losses: 0, draws: 0, battles: [{ roundId: 'r1', result: 'win' }] }],
    },
  }
  const round = {
    id: 'r1',
    combatants: [
      { id: 'c1', ownerId: 'p1' },
      { id: 'c2', ownerId: 'p2' },
      { id: 'c3', ownerId: 'p3' },
    ],
    merge: { fromIds: ['c1', 'c2', 'c3'], toId: 'merged-1', toName: 'ABC' },
  }

  it('decrements wins for all merge parents', () => {
    const result = undoRound(room, round)
    expect(result.p1[0].wins).toBe(1)
    expect(result.p2[0].wins).toBe(0)
    expect(result.p3[0].wins).toBe(0)
  })

  it('does not touch losses or draws', () => {
    const result = undoRound(room, round)
    expect(result.p2[0].losses).toBe(1)
    expect(result.p1[0].draws).toBe(0)
  })

  it('removes battle records for that round', () => {
    const result = undoRound(room, round)
    expect(result.p1[0].battles).toHaveLength(0)
    expect(result.p2[0].battles).toHaveLength(0)
    expect(result.p3[0].battles).toHaveLength(0)
  })

  it('clamps wins to 0, never negative', () => {
    const noWins = {
      combatants: {
        p1: [{ id: 'c1', wins: 0, losses: 0, draws: 0, battles: [] }],
        p2: [{ id: 'c2', wins: 0, losses: 0, draws: 0, battles: [] }],
        p3: [{ id: 'c3', wins: 0, losses: 0, draws: 0, battles: [] }],
      },
    }
    const result = undoRound(noWins, round)
    expect(result.p1[0].wins).toBe(0)
  })
})

// --- replacePlayerIdInRoom ----------------------------------------------------

describe('combatantIdsInGame', () => {
  it('finds one player\'s roster, evolutions and merges', () => {
    const room = { combatants: { a: [{ id: 'owl' }], b: [{ id: 'fox' }] }, rounds: [
      { evolution: { toId: 'owl2', ownerId: 'a' } }, { merge: { toId: 'both', primaryOwnerId: 'a' } },
      { evolution: { toId: 'fox2', ownerId: 'b' }, merge: null }, {},
    ] }
    expect([...combatantIdsInGame(room, 'a')]).toEqual(['owl', 'owl2', 'both'])
    expect(combatantIdsInGame({}, 'a').size).toBe(0)
  })
})

describe('replacePlayerIdInRoom', () => {
  it('refuses to combine two players already in the same room', () => {
    const room = { players: [{ id: 'guest' }, { id: 'account' }], combatants: {}, rounds: [] }
    expect(() => replacePlayerIdInRoom(room, 'guest', 'account')).toThrow('both participated')
  })
  const OLD = 'guest-1'
  const NEW = 'user-99'

  function makeRoom(overrides = {}) {
    return {
      id: 'room1',
      host: OLD,
      players: [{ id: OLD, name: 'Alice' }, { id: 'p2', name: 'Bob' }],
      combatants: {
        [OLD]: [{ id: 'c1', ownerId: OLD }, { id: 'c2', ownerId: OLD }],
        p2:    [{ id: 'c3', ownerId: 'p2' }],
      },
      rounds: [
        {
          id: 'r1',
          combatants: [{ id: 'c1', ownerId: OLD }, { id: 'c3', ownerId: 'p2' }],
          winner:     { id: 'c1', ownerId: OLD },
          picks:      { [OLD]: 'c1', p2: 'c3' },
          playerReactions: { [OLD]: { c3: 'heart' }, p2: { c1: 'angry' } },
          chat:       [{ playerId: OLD, text: 'hi' }, { playerId: 'p2', text: 'yo' }],
        },
      ],
      prevWinners: { [OLD]: [{ id: 'c1', name: 'A' }], p2: [] },
      ...overrides,
    }
  }

  it('updates host', () => {
    expect(replacePlayerIdInRoom(makeRoom(), OLD, NEW).host).toBe(NEW)
  })

  it('does not change unrelated host', () => {
    const room = makeRoom({ host: 'p2' })
    expect(replacePlayerIdInRoom(room, OLD, NEW).host).toBe('p2')
  })

  it('updates player id in players list', () => {
    const result = replacePlayerIdInRoom(makeRoom(), OLD, NEW)
    expect(result.players.find(p => p.id === NEW)).toBeTruthy()
    expect(result.players.find(p => p.id === OLD)).toBeUndefined()
  })

  it('remaps combatants map key and ownerId', () => {
    const result = replacePlayerIdInRoom(makeRoom(), OLD, NEW)
    expect(result.combatants[NEW]).toHaveLength(2)
    expect(result.combatants[NEW][0].ownerId).toBe(NEW)
    expect(result.combatants[OLD]).toBeUndefined()
    expect(result.combatants.p2[0].ownerId).toBe('p2') // unchanged
  })

  it('updates round combatant ownerId', () => {
    const result = replacePlayerIdInRoom(makeRoom(), OLD, NEW)
    const rc = result.rounds[0].combatants.find(c => c.ownerId === NEW)
    expect(rc).toBeTruthy()
    expect(result.rounds[0].combatants.find(c => c.ownerId === OLD)).toBeUndefined()
  })

  it('updates round winner ownerId', () => {
    const result = replacePlayerIdInRoom(makeRoom(), OLD, NEW)
    expect(result.rounds[0].winner.ownerId).toBe(NEW)
  })

  it('remaps picks key', () => {
    const result = replacePlayerIdInRoom(makeRoom(), OLD, NEW)
    expect(result.rounds[0].picks[NEW]).toBe('c1')
    expect(result.rounds[0].picks[OLD]).toBeUndefined()
    expect(result.rounds[0].picks.p2).toBe('c3') // unchanged
  })

  it('remaps playerReactions key', () => {
    const result = replacePlayerIdInRoom(makeRoom(), OLD, NEW)
    expect(result.rounds[0].playerReactions[NEW]).toEqual({ c3: 'heart' })
    expect(result.rounds[0].playerReactions[OLD]).toBeUndefined()
  })

  it('updates chat playerId', () => {
    const result = replacePlayerIdInRoom(makeRoom(), OLD, NEW)
    expect(result.rounds[0].chat[0].playerId).toBe(NEW)
    expect(result.rounds[0].chat[1].playerId).toBe('p2') // unchanged
  })

  it('remaps prevWinners key', () => {
    const result = replacePlayerIdInRoom(makeRoom(), OLD, NEW)
    expect(result.prevWinners[NEW]).toBeTruthy()
    expect(result.prevWinners[OLD]).toBeUndefined()
    expect(result.prevWinners.p2).toEqual([]) // unchanged
  })

  it('is a no-op when oldId === newId', () => {
    const room = makeRoom()
    expect(replacePlayerIdInRoom(room, OLD, OLD)).toEqual(room)
  })

  it('does not mutate the input', () => {
    const room = makeRoom()
    const original = JSON.parse(JSON.stringify(room))
    replacePlayerIdInRoom(room, OLD, NEW)
    expect(room).toEqual(original)
  })
})

// --- kickPlayerFromRoom -------------------------------------------------------

describe('kickPlayerFromRoom', () => {
  function makeKickRoom() {
    return {
      id: 'ROOM1', code: 'ROOM1', host: 'p1', phase: 'draft',
      players: [
        { id: 'p1', name: 'Alice', color: '#fff', isBot: false },
        { id: 'p2', name: 'Bob',   color: '#000', isBot: false },
        { id: 'p3', name: 'Carol', color: '#aaa', isBot: false },
      ],
      combatants: {
        p1: [{ id: 'c1', name: 'Fighter', ownerId: 'p1' }],
        p2: [{ id: 'c2', name: 'Brawler', ownerId: 'p2' }],
      },
      drafts: { p3: { names: ['Draft'], bios: [''], globalIds: [null] } },
    }
  }

  it('removes kicked player from players array', () => {
    const { room } = kickPlayerFromRoom(makeKickRoom(), 'p2')
    expect(room.players.map(p => p.id)).toEqual(['p1', 'p3'])
  })

  it('removes kicked player combatants from combatants map', () => {
    const { room } = kickPlayerFromRoom(makeKickRoom(), 'p2')
    expect(room.combatants).not.toHaveProperty('p2')
    expect(room.combatants).toHaveProperty('p1')
  })

  it('returns submitted combatants for stashing', () => {
    const { submittedCombatants } = kickPlayerFromRoom(makeKickRoom(), 'p2')
    expect(submittedCombatants).toHaveLength(1)
    expect(submittedCombatants[0].id).toBe('c2')
  })

  it('returns empty submittedCombatants when player has not submitted', () => {
    const { submittedCombatants } = kickPlayerFromRoom(makeKickRoom(), 'p3')
    expect(submittedCombatants).toEqual([])
  })

  it('removes kicked player draft from drafts map', () => {
    const { room } = kickPlayerFromRoom(makeKickRoom(), 'p3')
    expect(room.drafts).not.toHaveProperty('p3')
  })

  it('preserves other players drafts when kicking', () => {
    const base = makeKickRoom()
    base.drafts.p2 = { names: ['Kick'], bios: [''], globalIds: [null] }
    const { room } = kickPlayerFromRoom(base, 'p3')
    expect(room.drafts).toHaveProperty('p2')
  })

  it('preserves prevWinners (historical record)', () => {
    const base = makeKickRoom()
    base.prevWinners = { p2: [{ id: 'pw1', name: 'Legend' }] }
    const { room } = kickPlayerFromRoom(base, 'p2')
    expect(room.prevWinners).toHaveProperty('p2')
  })

  it('returns unchanged room when player not found', () => {
    const base = makeKickRoom()
    const { room } = kickPlayerFromRoom(base, 'ghost')
    expect(room).toEqual(base)
  })

  it('does not mutate the input', () => {
    const base = makeKickRoom()
    const original = JSON.parse(JSON.stringify(base))
    kickPlayerFromRoom(base, 'p2')
    expect(base).toEqual(original)
  })
})

// --- buildEvolutionRound ------------------------------------------------------

describe('buildEvolutionRound', () => {
  const winner   = { id: 'c1', name: 'Titan',   bio: 'Big.', ownerId: 'p1', ownerName: 'Alice' }
  const opponent = { id: 'c2', name: 'Specter', bio: 'Fast.', ownerId: 'p2', ownerName: 'Bob' }

  function makeRound(overrides = {}) {
    return {
      id: 'r1', number: 1,
      combatants: [winner, opponent],
      picks: {},
      evolutionPending: { winnerId: 'c1', requestedFrom: 'p1' },
      ...overrides,
    }
  }

  it('returns a round with winner set to the winning combatant', () => {
    const result = buildEvolutionRound(makeRound(), 'c1', 'v1', 'Titan Prime', 'Upgraded.', 'p1')
    expect(result.winner).toEqual(winner)
  })

  it('builds the evolution object with all required fields', () => {
    const result = buildEvolutionRound(makeRound(), 'c1', 'v1', 'Titan Prime', 'Upgraded.', 'p1')
    expect(result.evolution).toEqual({
      fromId:    'c1',
      fromName:  'Titan',
      toId:      'v1',
      toName:    'Titan Prime',
      toBio:     'Upgraded.',
      ownerId:   'p1',
      ownerName: 'Alice',
      authorId:  'p1',
    })
  })

  it('leaves every vote as it was cast, including the writer\'s vote against their own winner', () => {
    const round = makeRound({ picks: { p1: 'c2', p2: 'c1' } })
    expect(buildEvolutionRound(round, 'c1', 'v1', 'Titan Prime', '', 'p1').picks).toEqual({ p1: 'c2', p2: 'c1' })
  })

  it('sets resolvedAt to a recent timestamp', () => {
    const before = Date.now()
    const result = buildEvolutionRound(makeRound(), 'c1', 'v1', 'Titan Prime', '', 'p1')
    expect(result.resolvedAt).toBeGreaterThanOrEqual(before)
    expect(result.resolvedAt).toBeLessThanOrEqual(Date.now())
  })

  it('removes evolutionPending from the returned round', () => {
    const result = buildEvolutionRound(makeRound(), 'c1', 'v1', 'Titan Prime', '', 'p1')
    expect(result.evolutionPending).toBeUndefined()
  })

  it('defaults variantBio to empty string when falsy', () => {
    const result = buildEvolutionRound(makeRound(), 'c1', 'v1', 'Titan Prime', '', 'p1')
    expect(result.evolution.toBio).toBe('')
  })

  it('preserves all other round fields', () => {
    const round = makeRound({ number: 3, playerReactions: { p1: { c1: 'heart' } } })
    const result = buildEvolutionRound(round, 'c1', 'v1', 'Titan Prime', '', 'p1')
    expect(result.number).toBe(3)
    expect(result.playerReactions).toEqual({ p1: { c1: 'heart' } })
  })

  it('does not mutate the input round', () => {
    const round    = makeRound()
    const original = JSON.parse(JSON.stringify(round))
    buildEvolutionRound(round, 'c1', 'v1', 'Titan Prime', '', 'p1')
    expect(round).toEqual(original)
  })

  it('throws when winnerId is not found in round.combatants', () => {
    expect(() => buildEvolutionRound(makeRound(), 'c99', 'v1', 'Titan Prime', '', 'p1'))
      .toThrow('not found in round.combatants')
  })

  it('throws when winnerId is missing', () => {
    expect(() => buildEvolutionRound(makeRound(), '', 'v1', 'Titan Prime', '', 'p1'))
      .toThrow('winnerId is required')
  })

  it('throws when newId is missing', () => {
    expect(() => buildEvolutionRound(makeRound(), 'c1', '', 'Titan Prime', '', 'p1'))
      .toThrow('newId is required')
  })

  it('throws when newName is blank', () => {
    expect(() => buildEvolutionRound(makeRound(), 'c1', 'v1', '   ', '', 'p1'))
      .toThrow('newName is required')
  })
})

describe('isNameTaken', () => {
  const room = { code: 'GAME', rounds: [{ evolution: { toId: 'kept' } }, { merge: { toId: 'merged' } }, {}] }
  const undone = { id: 'undone', name: 'Moth King', status: 'stashed', lineage: { bornFrom: { gameCode: 'GAME' } } }

  it('is free when nobody has it, or only an undone form from this game does', () => {
    expect(isNameTaken('Moth King', [], room)).toBe(false)
    expect(isNameTaken(' moth king ', [undone, { ...undone, id: 'undone-again' }], room)).toBe(false)
  })

  it.each([
    ['a published combatant', { status: 'published' }],
    ['an evolution this game still uses', { id: 'kept' }],
    ['a merge this game still uses', { id: 'merged' }],
    ['an unpublished form from another game', { lineage: { bornFrom: { gameCode: 'ELSE' } } }],
    ['a stashed original', { lineage: null }],
  ])('is taken by %s', (_, change) => {
    expect(isNameTaken('MOTH KING', [undone, { ...undone, ...change }], room)).toBe(true)
  })

  it('ignores names that only match a wildcard in the search', () => {
    expect(isNameTaken('M%', [{ ...undone, status: 'published' }], room)).toBe(false)
  })
})

describe('getEphemeralBadges', () => {
  function makeBattles(results) {
    return results.map((result, i) => ({ roundId: `r${i}`, opponent: 'Someone', result }))
  }

  it('returns empty array for a combatant with no battles', () => {
    expect(getEphemeralBadges({ battles: [] })).toEqual([])
  })

  it('returns empty array when no battles field exists', () => {
    expect(getEphemeralBadges({})).toEqual([])
  })

  it('returns no badge for 2 consecutive wins', () => {
    const c = { battles: makeBattles(['win', 'win']) }
    expect(getEphemeralBadges(c)).toEqual([])
  })

  it('returns on_fire with count 3 for exactly 3 consecutive wins', () => {
    const c = { battles: makeBattles(['win', 'win', 'win']) }
    expect(getEphemeralBadges(c)).toEqual([{ type: 'on_fire', count: 3 }])
  })

  it('returns on_fire with count 5 for 5 consecutive wins', () => {
    const c = { battles: makeBattles(['win', 'win', 'win', 'win', 'win']) }
    expect(getEphemeralBadges(c)).toEqual([{ type: 'on_fire', count: 5 }])
  })

  it('streak is broken by a non-win - 2 wins after a loss gives no badge', () => {
    const c = { battles: makeBattles(['win', 'loss', 'win', 'win']) }
    expect(getEphemeralBadges(c)).toEqual([])
  })

  it('streak counts only tail run - 1 loss then 3 wins gives on_fire 3', () => {
    const c = { battles: makeBattles(['win', 'win', 'loss', 'win', 'win', 'win']) }
    expect(getEphemeralBadges(c)).toEqual([{ type: 'on_fire', count: 3 }])
  })

  it('returns no badge for 2 consecutive losses', () => {
    const c = { battles: makeBattles(['loss', 'loss']) }
    expect(getEphemeralBadges(c)).toEqual([])
  })

  it('returns cold_streak with count 3 for exactly 3 consecutive losses', () => {
    const c = { battles: makeBattles(['loss', 'loss', 'loss']) }
    expect(getEphemeralBadges(c)).toEqual([{ type: 'cold_streak', count: 3 }])
  })

  it('returns cold_streak with count 4 for 4 consecutive losses', () => {
    const c = { battles: makeBattles(['win', 'loss', 'loss', 'loss', 'loss']) }
    expect(getEphemeralBadges(c)).toEqual([{ type: 'cold_streak', count: 4 }])
  })

  it('draws break a win streak', () => {
    const c = { battles: makeBattles(['win', 'win', 'win', 'draw', 'win', 'win']) }
    expect(getEphemeralBadges(c)).toEqual([])
  })

  it('draws do not themselves trigger on_fire or cold_streak', () => {
    const c = { battles: makeBattles(['draw', 'draw', 'draw']) }
    expect(getEphemeralBadges(c)).toEqual([])
  })

  it('returns trapper badge when trapTriggered is true', () => {
    const c = { battles: [], trapTriggered: true }
    expect(getEphemeralBadges(c)).toEqual([{ type: 'trapper' }])
  })

  it('does not return trapper badge when trapTriggered is false', () => {
    const c = { battles: [], trapTriggered: false }
    expect(getEphemeralBadges(c)).toEqual([])
  })

  it('can return both on_fire and trapper', () => {
    const c = { battles: makeBattles(['win', 'win', 'win']), trapTriggered: true }
    expect(getEphemeralBadges(c)).toEqual([{ type: 'on_fire', count: 3 }, { type: 'trapper' }])
  })
})

// --- resolveVotingPhase -------------------------------------------------------

describe('resolveVotingPhase', () => {
  function votes(...nomineeIds) {
    return nomineeIds.map(id => ({ nomineeId: id }))
  }

  it('returns pending when not all voters have locked in and host has not closed', () => {
    expect(resolveVotingPhase({
      votes:          votes('c1'),
      voterCount:     3,
      lockedVoterIds: ['p1'],
      phase:          'nomination',
      hostClose:      false,
    }).outcome).toBe('pending')
  })

  it('returns pending with zero votes if nobody has acted', () => {
    expect(resolveVotingPhase({
      votes:          [],
      voterCount:     3,
      lockedVoterIds: [],
      phase:          'nomination',
      hostClose:      false,
    }).outcome).toBe('pending')
  })

  it('returns winner when there is a clear majority after all lock in', () => {
    const result = resolveVotingPhase({
      votes:          votes('c1', 'c1', 'c2'),
      voterCount:     3,
      lockedVoterIds: ['p1', 'p2', 'p3'],
      phase:          'nomination',
      hostClose:      false,
    })
    expect(result.outcome).toBe('winner')
    expect(result.winnerIds).toEqual(['c1'])
  })

  it('returns runoff on a nomination-phase tie when all have locked in', () => {
    const result = resolveVotingPhase({
      votes:          votes('c1', 'c2'),
      voterCount:     2,
      lockedVoterIds: ['p1', 'p2'],
      phase:          'nomination',
      hostClose:      false,
    })
    expect(result.outcome).toBe('runoff')
    expect(result.winnerIds).toHaveLength(2)
    expect(result.winnerIds).toContain('c1')
    expect(result.winnerIds).toContain('c2')
  })

  it('returns co_award on a runoff-phase tie after all lock in (deadlock)', () => {
    const result = resolveVotingPhase({
      votes:          votes('c1', 'c2'),
      voterCount:     2,
      lockedVoterIds: ['p1', 'p2'],
      phase:          'runoff',
      hostClose:      false,
    })
    expect(result.outcome).toBe('co_award')
    expect(result.winnerIds).toContain('c1')
    expect(result.winnerIds).toContain('c2')
  })

  it('resolves early with winner on host close (nomination phase, clear leader)', () => {
    const result = resolveVotingPhase({
      votes:          votes('c1', 'c1'),
      voterCount:     4,
      lockedVoterIds: ['p1', 'p2'],
      phase:          'nomination',
      hostClose:      true,
    })
    expect(result.outcome).toBe('winner')
    expect(result.winnerIds).toEqual(['c1'])
  })

  it('returns co_award on tied host close during nomination', () => {
    const result = resolveVotingPhase({
      votes:          votes('c1', 'c2'),
      voterCount:     4,
      lockedVoterIds: ['p1', 'p2'],
      phase:          'nomination',
      hostClose:      true,
    })
    expect(result.outcome).toBe('co_award')
    expect(result.winnerIds).toContain('c1')
    expect(result.winnerIds).toContain('c2')
  })

  it('returns co_award on host close during runoff with all runoff nominees', () => {
    // c1 is "leading" with one vote but host closes - both runoff nominees co-award
    const result = resolveVotingPhase({
      votes:          votes('c1'),
      voterCount:     3,
      lockedVoterIds: ['p1'],
      phase:          'runoff',
      hostClose:      true,
      runoffPool:     ['c1', 'c2'],
    })
    expect(result.outcome).toBe('co_award')
    expect(result.winnerIds).toContain('c1')
    expect(result.winnerIds).toContain('c2')
  })

  it('returns no_votes when host closes with no nominations at all', () => {
    expect(resolveVotingPhase({
      votes:          [],
      voterCount:     2,
      lockedVoterIds: ['p1', 'p2'],
      phase:          'nomination',
      hostClose:      true,
    }).outcome).toBe('no_votes')
  })

  it('abstainers count toward allLockedIn without contributing a vote', () => {
    // p1 voted c1, p2 and p3 abstained - c1 is the winner
    const result = resolveVotingPhase({
      votes:          votes('c1'),
      voterCount:     3,
      lockedVoterIds: ['p1', 'p2', 'p3'],
      phase:          'nomination',
      hostClose:      false,
    })
    expect(result.outcome).toBe('winner')
    expect(result.winnerIds).toEqual(['c1'])
  })

  it('returns three-way co_award when three nominees are tied', () => {
    const result = resolveVotingPhase({
      votes:          votes('c1', 'c2', 'c3'),
      voterCount:     3,
      lockedVoterIds: ['p1', 'p2', 'p3'],
      phase:          'runoff',
      hostClose:      false,
    })
    expect(result.outcome).toBe('co_award')
    expect(result.winnerIds).toHaveLength(3)
  })

  it('winnerIds is empty for pending and no_votes outcomes', () => {
    const pending = resolveVotingPhase({ votes: [], voterCount: 2, lockedVoterIds: [], phase: 'nomination', hostClose: false })
    expect(pending.winnerIds).toEqual([])
    const noVotes = resolveVotingPhase({ votes: [], voterCount: 2, lockedVoterIds: ['p1', 'p2'], phase: 'nomination', hostClose: false })
    expect(noVotes.winnerIds).toEqual([])
  })
})

// --- resolveTone --------------------------------------------------------------

describe('resolveTone', () => {
  const TONE = { tags: ['absurdist', 'horror'], premise: 'Everyone is a food item.' }
  const SEASON_TONE = { tags: ['wholesome'], premise: '' }

  it('returns game-level tone when explicitly set', () => {
    const game = { settings: { tone: TONE } }
    expect(resolveTone(game, { tone: SEASON_TONE })).toEqual(TONE)
  })

  it('falls back to season tone when game tone is null', () => {
    const game = { settings: { tone: null } }
    expect(resolveTone(game, { tone: SEASON_TONE })).toEqual(SEASON_TONE)
  })

  it('falls back to season tone when game has no settings.tone key', () => {
    const game = { settings: {} }
    expect(resolveTone(game, { tone: SEASON_TONE })).toEqual(SEASON_TONE)
  })

  it('returns null when neither game nor season has a tone', () => {
    const game = { settings: { tone: null } }
    expect(resolveTone(game, { tone: null })).toBeNull()
  })

  it('returns null when season is null', () => {
    const game = { settings: { tone: null } }
    expect(resolveTone(game, null)).toBeNull()
  })

  it('returns null when game is null', () => {
    expect(resolveTone(null, null)).toBeNull()
  })

  it('returns game tone even when season has a different tone', () => {
    const game = { settings: { tone: TONE } }
    expect(resolveTone(game, { tone: SEASON_TONE })).toEqual(TONE)
  })

  it('returns season tone when game has no settings at all', () => {
    const game = {}
    expect(resolveTone(game, { tone: SEASON_TONE })).toEqual(SEASON_TONE)
  })
})

// --- computeSeasonToneDisplay -------------------------------------------------

describe('computeSeasonToneDisplay', () => {
  const tone = (tags, premise = '') => ({ tone: { tags, premise } })

  it('returns null when no rooms have tone', () => {
    expect(computeSeasonToneDisplay([{ tone: null }, {}])).toBeNull()
  })

  it('returns null for empty array', () => {
    expect(computeSeasonToneDisplay([])).toBeNull()
  })

  it('returns null when called with no argument', () => {
    expect(computeSeasonToneDisplay()).toBeNull()
  })

  it('returns consistent when single room has tone', () => {
    const result = computeSeasonToneDisplay([tone(['dark', 'comedic'])])
    expect(result).toEqual({ type: 'consistent', tags: ['dark', 'comedic'], premise: null })
  })

  it('returns consistent when all rooms share identical tags', () => {
    const rooms = [tone(['absurdist', 'horror']), tone(['absurdist', 'horror'])]
    expect(computeSeasonToneDisplay(rooms)).toEqual({ type: 'consistent', tags: ['absurdist', 'horror'], premise: null })
  })

  it('is tag-order insensitive when comparing', () => {
    const rooms = [tone(['b', 'a']), tone(['a', 'b'])]
    const result = computeSeasonToneDisplay(rooms)
    expect(result.type).toBe('consistent')
  })

  it('returns varied when tags differ across rooms', () => {
    const rooms = [tone(['dark']), tone(['wholesome'])]
    expect(computeSeasonToneDisplay(rooms)).toEqual({ type: 'varied' })
  })

  it('ignores rooms with no tone when checking consistency', () => {
    const rooms = [tone(['dark', 'comedic']), { tone: null }, tone(['dark', 'comedic'])]
    const result = computeSeasonToneDisplay(rooms)
    expect(result).toEqual({ type: 'consistent', tags: ['dark', 'comedic'], premise: null })
  })

  it('includes premise from the most recently created room', () => {
    const rooms = [
      { tone: { tags: ['dark'], premise: 'older' }, createdAt: 1000 },
      { tone: { tags: ['dark'], premise: 'newer' }, createdAt: 2000 },
    ]
    const result = computeSeasonToneDisplay(rooms)
    expect(result.premise).toBe('newer')
  })

  it('premise is null when no rooms have a premise', () => {
    const rooms = [tone(['dark']), tone(['dark'])]
    expect(computeSeasonToneDisplay(rooms).premise).toBeNull()
  })

  it('premise falls back to room with premise even if not most recent', () => {
    const rooms = [
      { tone: { tags: ['dark'], premise: 'has one' }, createdAt: 1000 },
      { tone: { tags: ['dark'], premise: '' }, createdAt: 2000 },
    ]
    const result = computeSeasonToneDisplay(rooms)
    expect(result.premise).toBe('has one')
  })
})

// --- resolveAllAdvanceSelection -----------------------------------------------

describe('resolveAllAdvanceSelection', () => {
  it('routes to the merge prompt when merges are enabled', () => {
    expect(resolveAllAdvanceSelection(['c1', 'c2'], true)).toEqual({
      type: 'prompt_merge',
      drawFlow: { step: 3, selectedIds: ['c1', 'c2'] },
    })
  })

  it('skips the merge prompt when merges are disabled', () => {
    expect(resolveAllAdvanceSelection(['c1', 'c2'], false)).toEqual({
      type: 'confirm_draw',
      combatantIds: ['c1', 'c2'],
      drawOutcome: 'all_advance',
    })
  })

  it('skips the merge prompt when fewer than two distinct IDs are selected', () => {
    expect(resolveAllAdvanceSelection(['c1'], true)).toEqual({
      type: 'confirm_draw',
      combatantIds: ['c1'],
      drawOutcome: 'all_advance',
    })
    expect(resolveAllAdvanceSelection(['c1', 'c1'], true)).toEqual({
      type: 'confirm_draw',
      combatantIds: ['c1'],
      drawOutcome: 'all_advance',
    })
  })
})

describe('retrying a draft lock', () => {
  const form = { names: ['Fox', 'Moon'], bios: ['', ''], globalIds: [null, 'borrowed'], traps: [null, null] }
  it('reuses generated IDs on retry while preserving edits and selections', () => {
    const first = prepareDraftLock(form, 'a', 'Alex', [], () => 'first')
    const retry = prepareDraftLock({ ...form, bios: ['Edited', ''] }, 'a', 'Alex', first.retrySlots)
    expect(retry.combatants[0]).toMatchObject({ id: 'first', name: 'Fox', bio: 'Edited' })
    expect(retry.combatants[1].id).toBe('borrowed')
  })
  it('never recycles a renamed slot or a cleared borrowed selection', () => {
    const first = prepareDraftLock(form, 'a', 'Alex', [], () => 'first')
    const retry = prepareDraftLock({ ...form, names: ['Owl', 'Moon'], globalIds: [] }, 'a', 'Alex', first.retrySlots)
    expect(retry.combatants.map(c => c.id)).not.toContain('first')
    expect(retry.combatants.map(c => c.id)).not.toContain('borrowed')
  })
})

describe('alternate round outcomes', () => {
  it('keeps a resolved draw intact when simulating the remaining rounds', () => {
    const room = makeRoom({ currentRound: 1 })
    const round = { id: 'tie', number: 1, combatants: matchupForRound(room, 1), draw: true }
    room.rounds = [round]
    room.combatants = applyDraw(room, round)
    const completed = simulateGameToEnd(room)
    expect(completed.rounds[0]).toEqual(round)
    expect(completed.rounds).toHaveLength(8)
    expect(completed.combatants.p1[0].battles).toHaveLength(1)
  })

  it('restores the pre-round trap state on undo', () => {
    const room = makeRoom()
    const [a, b] = matchupForRound(room, 1)
    a.trapTarget = { targetId: b.id }
    b.trapTriggered = true
    const round = { id: 'snap', winner: b, combatants: [a, b] }
    const combatants = applyWinner(room, round, b.id)
    expect(combatants.p1[0].trapTriggered).toBe(true)
    expect(undoRound({ combatants }, round)).toEqual(room.combatants)
  })

  it('counts the submitted rosters after force start and keeps the missing seat', () => {
    const room = makeRoom()
    room.players.push({ id: 'waiting' })
    expect(totalRoundsFor({ ...room, phase: 'draft' })).toBe(0)
    expect(totalRoundsFor(room)).toBe(8)
    expect(matchupForRound(room, 8)).toHaveLength(2)
    expect(isFinalRound({ ...room, phase: 'voting', currentRound: 8 })).toBe(true)
    expect(room.players).toHaveLength(3)
  })
})

it('keeps series and season standings consistent with partial draw and merge scoring', () => {
  const players = ['a', 'b', 'c'].map(id => ({ id, name: id }))
  const combatants = players.map(p => ({ id: p.id, ownerId: p.id }))
  const tie = { combatants, draw: { combatantIds: ['a', 'b'] } }
  const advance = { ...tie, drawOutcome: 'all_advance' }
  const merge = { ...advance, merge: { fromIds: ['a', 'b'] } }
  const rows = computeSeriesStandings([{ players, rounds: [tie, advance, merge] }])
  expect(rows).toMatchObject([
    { playerId: 'a', wins: 2, draws: 1, losses: 0 },
    { playerId: 'b', wins: 2, draws: 1, losses: 0 },
    { playerId: 'c', wins: 0, draws: 0, losses: 2 },
  ])
})

describe('classicPlayerCareer', () => {
  const seat = (id, extra) => ({ id, name: id, ...extra })
  const played = { id: 'A', players: [seat('ana'), seat('bot', { isBot: true })], rounds: [{ winner: { id: 'f1' } }],
    combatants: { ana: [{ id: 'f1', wins: 1, losses: 0, trapTarget: 'x', trapTriggered: true }, { id: 'f2', losses: 1, draws: 1 }] } }
  const drawn = { id: 'B', players: [seat('ana')], rounds: [{ draw: { combatantIds: ['f3'] } }], combatants: { ana: [{ id: 'f3', draws: 1, trapTarget: 'y' }] } }
  const cancelledLobby = { id: 'C', phase: 'ended', cancelledAt: 1, players: [seat('ana')], rounds: [], combatants: {} }
  const undecidedDraft = { id: 'D', phase: 'ended', players: [seat('ana')], rounds: [{ combatants: [{ id: 'f4' }] }], combatants: { ana: [{ id: 'f4' }] } }
  const others = [
    { id: 'E', players: [seat('zoe')], rounds: [{ winner: { id: 'z' } }], combatants: { zoe: [{ id: 'z', wins: 1 }] } },
    { id: 'F', devMode: true, players: [seat('ana')], rounds: [{ winner: { id: 'f1' } }], combatants: { ana: [{ id: 'f1', wins: 5 }] } },
    { id: 'G', mode: 'brackets', players: [seat('ana')], rounds: [{ winner: { id: 'f1' } }], combatants: {} },
    null,
  ]

  it('counts only games with a decided round, and every result and trap the player drafted', () => {
    expect(classicPlayerCareer([played, drawn, cancelledLobby, undecidedDraft, ...others], 'ana'))
      .toEqual({ games: 2, wins: 1, losses: 1, draws: 2, trapsSet: 2, trapsTriggered: 1 })
  })

  it('gives a player who only sat in cancelled or undecided games no games', () => {
    expect(classicPlayerCareer([cancelledLobby, undecidedDraft], 'ana')).toMatchObject({ games: 0, wins: 0 })
    expect(classicPlayerCareer([played], 'bot')).toMatchObject({ games: 0 })
    expect(classicPlayerCareer(undefined, 'ana')).toMatchObject({ games: 0 })
  })
})

describe('arenaText', () => {
  it('reads either round snapshot or Workshop row fields', () => {
    expect(arenaText({ description: 'Foggy dock', houseRules: 'No fire' })).toEqual({ description: 'Foggy dock', houseRules: 'No fire' })
    expect(arenaText({ bio: 'Sunny roof', rules: 'Wind blows' })).toEqual({ description: 'Sunny roof', houseRules: 'Wind blows' })
    expect(arenaText({ description: 'Only desc' })).toEqual({ description: 'Only desc', houseRules: '' })
    expect(arenaText(null)).toEqual({ description: '', houseRules: '' })
    expect(arenaText(undefined)).toEqual({ description: '', houseRules: '' })
  })
})

describe('computeCombatantRivalries', () => {
  const f = (id, name = id.toUpperCase()) => ({ id, name })

  it('records 2-player wins and losses', () => {
    const rooms = [{ rounds: [{ combatants: [f('a', 'Alpha'), f('b', 'Beta')], winner: f('a', 'Alpha') }] }]
    expect(computeCombatantRivalries(rooms, 'a')).toEqual([{ opponentName: 'Beta', wins: 1, losses: 0, draws: 0 }])
    expect(computeCombatantRivalries(rooms, 'b')).toEqual([{ opponentName: 'Alpha', wins: 0, losses: 1, draws: 0 }])
  })

  it('does not record losses between two non-winners in 3+ player rounds', () => {
    const round = { combatants: [f('a'), f('b'), f('c')], winner: f('a') }
    const rooms = [{ rounds: [round] }]
    expect(computeCombatantRivalries(rooms, 'a')).toEqual([
      { opponentName: 'B', wins: 1, losses: 0, draws: 0 },
      { opponentName: 'C', wins: 1, losses: 0, draws: 0 },
    ])
    expect(computeCombatantRivalries(rooms, 'b')).toEqual([{ opponentName: 'A', wins: 0, losses: 1, draws: 0 }])
  })

  it('handles full draws, legacy draw:true, and full all_advance draws', () => {
    const rooms = [{
      rounds: [
        { combatants: [f('a'), f('b')], draw: { combatantIds: ['a', 'b'] } },
        { combatants: [f('a'), f('b')], draw: true },
        { combatants: [f('a'), f('b')], draw: { combatantIds: ['a', 'b'] }, drawOutcome: 'all_advance' },
      ],
    }]
    expect(computeCombatantRivalries(rooms, 'a')).toEqual([{ opponentName: 'B', wins: 0, losses: 0, draws: 3 }])
  })

  it('handles partial draws (no_advance and all_advance) and excludes loser-vs-loser', () => {
    const partialDraw = { combatants: [f('a'), f('b'), f('c'), f('d')], draw: { combatantIds: ['a', 'b'] } }
    const partialAdvance = { combatants: [f('a'), f('b'), f('c'), f('d')], draw: { combatantIds: ['a', 'b'] }, drawOutcome: 'all_advance' }
    const rooms = [{ rounds: [partialDraw, partialAdvance] }]
    expect(computeCombatantRivalries(rooms, 'a')).toEqual([
      { opponentName: 'B', wins: 0, losses: 0, draws: 2 },
      { opponentName: 'C', wins: 2, losses: 0, draws: 0 },
      { opponentName: 'D', wins: 2, losses: 0, draws: 0 },
    ])
    expect(computeCombatantRivalries(rooms, 'c')).toEqual([
      { opponentName: 'A', wins: 0, losses: 2, draws: 0 },
      { opponentName: 'B', wins: 0, losses: 2, draws: 0 },
    ])
  })

  it('handles merge rounds by drawing parents together and omitting left-out combatants', () => {
    const merge = {
      combatants: [f('a'), f('b'), f('c')],
      draw: { combatantIds: ['a', 'b'] },
      drawOutcome: 'all_advance',
      merge: { fromIds: ['a', 'b'] },
    }
    const rooms = [{ rounds: [merge] }]
    expect(computeCombatantRivalries(rooms, 'a')).toEqual([{ opponentName: 'B', wins: 0, losses: 0, draws: 1 }])
    expect(computeCombatantRivalries(rooms, 'c')).toEqual([])
  })

  it('ignores devMode, unpublished brackets, and unresolved rounds, includes published brackets, and sorts descending', () => {
    const rooms = [
      { devMode: true, rounds: [{ combatants: [f('a'), f('z')], winner: f('a') }] },
      { mode: 'brackets', phase: 'review', rounds: [{ combatants: [f('a'), f('z')], winner: f('a') }] },
      { mode: 'brackets', phase: 'ended', endedReason: 'published', rounds: [{ combatants: [f('a'), f('c')], winner: f('c') }] },
      { rounds: [
        { combatants: [f('a'), f('b')], winner: null },
        { combatants: [f('a'), f('c')], winner: f('a') },
        { combatants: [f('a'), f('b')], winner: f('a') },
      ] },
      null,
    ]
    expect(computeCombatantRivalries(rooms, 'a')).toEqual([
      { opponentName: 'C', wins: 1, losses: 1, draws: 0 },
      { opponentName: 'B', wins: 1, losses: 0, draws: 0 },
    ])
  })
})

describe('joinNames', () => {
  it('reads as a sentence at any length', () => {
    expect([undefined, [], ['A'], ['A', 'B'], ['A', 'B', 'C']].map(joinNames))
      .toEqual(['unknown', 'unknown', 'A', 'A and B', 'A, B, and C'])
  })
})

describe('computeCombatantStory', () => {
  const f = (id, name = id.toUpperCase()) => ({ id, name })
  const fight = (number, resolvedAt, winner, others = ['b']) =>
    ({ number, resolvedAt, combatants: [f('a'), ...others.map(id => f(id))], ...(winner && { winner: f(winner) }) })
  const drawn = (number, resolvedAt, ids, extra) => ({ ...fight(number, resolvedAt, null, ['b', 'c']), draw: { combatantIds: ids }, ...extra })
  const game = (code, ...rounds) => ({ code, createdAt: 1, rounds })
  const where = moment => moment && moment.room.code + moment.round.number
  const story = (...rooms) => computeCombatantStory(rooms, 'a')

  it('joins wins across games and names who ended the run', () => {
    const { debut, best, current } = story(game('Z', fight(1, 30, 'c', ['c'])), game('X', fight(1, 10, 'a')), game('Y', fight(1, 20, 'a')))
    expect(where(debut)).toBe('X1')
    expect(debut).toMatchObject({ result: 'win', opponents: ['B'], at: 10 })
    expect(best.length).toBe(2)
    expect([best.first, best.last, best.end].map(where)).toEqual(['X1', 'Y1', 'Z1'])
    expect(best.end).toMatchObject({ result: 'loss', winners: ['C'] })
    expect(current).toBeNull()
  })

  it('ends a run on a draw and credits nobody', () => {
    const { best } = story(game('X', fight(1, 1, 'a'), fight(2, 2, 'a'), drawn(3, 3, ['a', 'c'])))
    expect(best.end).toMatchObject({ result: 'draw', winners: [], tied: ['C'] })
  })

  it('credits nobody when others drew and nobody won', () => {
    const { best } = story(game('X', fight(1, 1, 'a'), fight(2, 2, 'a'), drawn(3, 3, ['b', 'c'])))
    expect(best.end).toMatchObject({ result: 'loss', winners: [], tied: ['B', 'C'] })
  })

  it('names every joint winner, and only the winner of a round with other losers', () => {
    const joint = story(game('X', fight(1, 1, 'a'), fight(2, 2, 'a'), drawn(3, 3, ['b', 'c'], { drawOutcome: 'all_advance' })))
    expect(joint.best.end.winners).toEqual(['B', 'C'])
    const crowd = story(game('X', fight(1, 1, 'a'), fight(2, 2, 'a'), fight(3, 3, 'c', ['b', 'c', 'd'])))
    expect(crowd.best.end.winners).toEqual(['C'])
  })

  it('counts shared wins and merges, and passes over a round that left it out', () => {
    const advance = { drawOutcome: 'all_advance' }
    const { debut, best } = story(game('X', drawn(1, 1, ['a', 'b'], advance), drawn(2, 2, ['b', 'c'], { ...advance, merge: { fromIds: ['b', 'c'] } }),
      drawn(3, 3, ['a', 'c'], { ...advance, merge: { fromIds: ['a', 'c'] } })))
    expect(best).toMatchObject({ length: 2, end: null })
    expect([best.first, best.last].map(where)).toEqual(['X1', 'X3'])
    expect([debut, best.last].map(m => m.winners)).toEqual([['B'], ['C']])
  })

  it('keeps the earlier of two equal runs and shows the later one while it lasts', () => {
    const rounds = ['a', 'a', 'b', 'a', 'a'].map((winner, i) => fight(i + 1, i, winner))
    const { best, current } = story(game('X', ...rounds))
    expect(where(best.first)).toBe('X1')
    expect(current).toMatchObject({ length: 2, end: null })
    expect(where(current.first)).toBe('X4')
    expect(story(game('X', ...rounds, fight(6, 6, 'a'))).current).toBeNull()
    expect(story(game('X', ...rounds.slice(0, 4))).current).toBeNull()
  })

  it('shortens when the last win is undone', () => {
    const rounds = [1, 2, 3].map(n => fight(n, n, 'a'))
    expect(story(game('X', ...rounds)).best.length).toBe(3)
    expect(story(game('X', ...rounds.slice(0, 2), fight(3))).best.length).toBe(2)
  })

  it('trusts the server over a device with the wrong time', () => {
    const lost = { ...fight(1, 99, 'b'), serverResolvedAt: 2 }
    expect(story(game('X', fight(1, 1, 'a')), game('Y', lost), game('Z', fight(1, 3, 'a'))).best).toBeNull()
  })

  it('keeps a repaired last round before later rounds it was not in', () => {
    const others = { number: 2, resolvedAt: 20, combatants: [f('b'), f('c')], winner: f('b') }
    const cup = { ...game('CUP', fight(1, 90, 'b'), others), mode: 'brackets', phase: 'ended', endedReason: 'published' }
    expect(story(cup, game('X', fight(1, 10, 'a'), fight(2, 50, 'a'))).best).toBeNull()
  })

  it('keeps a repaired round before the rounds that followed it', () => {
    const cup = { ...game('CUP', fight(1, 90, 'a'), fight(2, 20, 'a'), fight(3, 30, 'b')), mode: 'brackets', phase: 'ended', endedReason: 'published' }
    const { debut, best } = story(cup, game('X', fight(1, 40, 'a')))
    // Each round still shows its own time.
    expect([debut, best.last].map(m => m.at)).toEqual([90, 20])
    expect([debut, best.first, best.last, best.end].map(where)).toEqual(['CUP1', 'CUP1', 'CUP2', 'CUP3'])
  })

  it('interleaves games played side by side', () => {
    const { best } = story(game('X', fight(1, 1, 'a'), fight(2, 4, 'b')), game('Y', fight(1, 2, 'a'), fight(2, 3, 'a')))
    expect(best.length).toBe(3)
    expect(where(best.end)).toBe('X2')
  })

  it('falls back to when a round, then its game, began', () => {
    const untimed = { ...game('X', fight(1, undefined, 'a')), createdAt: 5 }
    const started = game('Y', { ...fight(1, undefined, 'a'), createdAt: 3 })
    expect(where(story(untimed, started).debut)).toBe('Y1')
    expect(story(untimed).debut.at).toBe(5)
    expect(story({ code: 'Z', rounds: [fight(1, undefined, 'a')] }).debut.at).toBeNull()
  })

  it('keeps a known date when a later round of the game has none', () => {
    const legacy = { code: 'OLD', rounds: [fight(1, 50, 'a'), fight(2, undefined, 'a'), fight(3, undefined, 'b')] }
    const { debut, best } = story(game('X', fight(1, 10, 'b')), legacy)
    expect([where(debut), where(best.first), where(best.last), where(best.end)]).toEqual(['X1', 'OLD1', 'OLD2', 'OLD3'])
    expect([best.first.at, best.last.at, best.end.at]).toEqual([50, null, null])
    expect(best.first).not.toHaveProperty('order')
  })

  it('places an undated round before the dated rounds that followed it', () => {
    const mixed = { code: 'MIX', createdAt: 1, rounds: [fight(1, undefined, 'a'), fight(2, 30, 'a')] }
    const { best } = story(mixed, game('X', fight(1, 20, 'b')), game('Y', fight(1, 40, 'a')))
    expect([best.first, best.last].map(where)).toEqual(['MIX1', 'Y1'])
    expect(best.first.at).toBe(1)
  })

  it('ignores dev games and unpublished brackets', () => {
    const real = game('X', fight(1, 5, 'b'))
    const dev = { ...game('D', fight(1, 1, 'a')), devMode: true }
    const open = { ...game('O', fight(1, 1, 'a')), mode: 'brackets', phase: 'review' }
    const early = { ...open, phase: 'ended', endedReason: 'early' }
    expect(story(dev, open, early, null, real)).toEqual(story(real))
  })

  it('has nothing to tell without a scored round', () => {
    expect(story()).toBeNull()
    expect(computeCombatantStory(null, 'a')).toBeNull()
    expect(story(game('X', fight(1)), { code: 'Y' }, game('Z', { number: 1, winner: f('b') }))).toBeNull()
    expect(story(game('X', fight(1, 1, 'a')))).toMatchObject({ best: null, current: null })
  })
})

describe('findConflictingDraftSlots', () => {
  it('returns indices matching combatant IDs locked by other players', () => {
    const mine = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: null }, null]
    const roomCombatants = {
      p1: [{ id: 'a' }, { id: 'd' }],
      p2: [{ id: 'b' }, { id: 'e' }],
      p3: [{ id: 'c' }],
    }
    expect(findConflictingDraftSlots(mine, roomCombatants, 'p1')).toEqual([1, 2])
    expect(findConflictingDraftSlots([{ id: 'x' }, { id: 'y' }], roomCombatants, 'p1')).toEqual([])
    expect(findConflictingDraftSlots(mine, null, 'p1')).toEqual([])
  })

  it('reserves active non-bot returning champions, releases kicked players, and avoids mutual legacy deadlock', () => {
    const mine = [{ id: 'champB' }, { id: 'champKicked' }, { id: 'sharedChamp' }, { id: 'ok' }]
    const prevWinners = {
      p1: [{ id: 'sharedChamp' }],
      p2: [{ id: 'champB' }, { id: 'sharedChamp' }],
      p3: [{ id: 'champKicked' }],
    }
    const players = [{ id: 'p1', name: 'P1' }, { id: 'p2', name: 'P2' }]
    expect(findConflictingDraftSlots(mine, {}, 'p1', { prevWinners, players })).toEqual([0])
    expect(findConflictingDraftSlots(mine, {}, 'p1', { prevWinners, players: [...players, { id: 'p3', name: 'P3' }] })).toEqual([0, 1])
    expect(findConflictingDraftSlots([{ id: 'sharedChamp' }], {}, 'p2', { prevWinners, players })).toEqual([])
  })
})

describe('duplicate combatant ID backstop', () => {
  const dupRoom = () => ({
    players: [{ id: 'p1', name: 'P1' }, { id: 'p2', name: 'P2' }],
    combatants: {
      p1: [
        { id: 'dup', name: 'Clone', ownerId: 'p1', wins: 0, losses: 0, draws: 0, battles: [] },
        { id: 'bench', name: 'Bench', ownerId: 'p1', wins: 0, losses: 0, draws: 0, battles: [] },
      ],
      p2: [
        { id: 'dup', name: 'Clone', ownerId: 'p2', wins: 0, losses: 0, draws: 0, battles: [] },
        { id: 'other', name: 'Other', ownerId: 'p2', wins: 0, losses: 0, draws: 0, battles: [] },
      ],
    },
  })

  it('scores duplicate winner or loser at most once and undoes symmetrically', () => {
    const room = dupRoom()
    const round = { id: 'r1', combatants: [room.combatants.p1[0], room.combatants.p2[0]] }
    const won = applyWinner(room, round, 'dup')
    expect(won.p1[0].wins + won.p2[0].wins).toBe(1)
    expect(won.p1[0].losses + won.p2[0].losses).toBe(0)
    expect(won.p1[0].battles.length + won.p2[0].battles.length).toBe(1)
    const undoneWin = undoRound({ ...room, combatants: won }, { ...round, winner: room.combatants.p1[0] })
    expect(undoneWin.p1[0].wins + undoneWin.p2[0].wins).toBe(0)
    expect(undoneWin.p1[0].battles.length + undoneWin.p2[0].battles.length).toBe(0)

    const lostRound = { id: 'r2', combatants: [room.combatants.p1[0], room.combatants.p2[0], room.combatants.p2[1]] }
    const lost = applyWinner(room, lostRound, 'other')
    expect(lost.p1[0].losses + lost.p2[0].losses).toBe(1)
    expect(lost.p2[1].wins).toBe(1)
    expect(lost.p2[1].battles[0].opponent).toBe('Clone')
    const undoneLoss = undoRound({ ...room, combatants: lost }, { ...lostRound, winner: room.combatants.p2[1] })
    expect(undoneLoss.p1[0].losses + undoneLoss.p2[0].losses).toBe(0)
    expect(undoneLoss.p2[1].wins).toBe(0)
  })

  it('leaves another player copy untouched when only one owner fought', () => {
    const room = dupRoom()
    const round = { id: 'r1', combatants: [room.combatants.p1[0], room.combatants.p2[1]] }
    const won = applyWinner(room, round, 'dup')
    expect(won.p1[0]).toMatchObject({ wins: 1, losses: 0 })
    expect(won.p2[0]).toMatchObject({ wins: 0, losses: 0, battles: [] })
  })

  it('scores duplicate IDs once in applyDraw (full, partial, all_advance) and applyMerge', () => {
    const room = dupRoom()
    const pair = [room.combatants.p1[0], room.combatants.p2[0]]

    const fullDrawRound = { id: 'd1', combatants: pair, draw: true }
    const fullDraw = applyDraw(room, fullDrawRound)
    expect(fullDraw.p1[0].draws + fullDraw.p2[0].draws).toBe(1)
    const undoneFull = undoRound({ ...room, combatants: fullDraw }, fullDrawRound)
    expect(undoneFull.p1[0].draws + undoneFull.p2[0].draws).toBe(0)

    const partialRound = { id: 'd2', combatants: [...pair, room.combatants.p2[1]], draw: { combatantIds: ['dup'] } }
    const partial = applyDraw(room, partialRound)
    expect(partial.p1[0].draws + partial.p2[0].draws).toBe(1)
    expect(partial.p2[1].losses).toBe(1)
    expect(partial.p2[1].battles[0].opponent).toBe('Clone')

    const advanceRound = { id: 'd3', combatants: pair, draw: { combatantIds: ['dup'] }, drawOutcome: 'all_advance' }
    const advanced = applyDraw(room, advanceRound)
    expect(advanced.p1[0].wins + advanced.p2[0].wins).toBe(1)
    const undoneAdv = undoRound({ ...room, combatants: advanced }, advanceRound)
    expect(undoneAdv.p1[0].wins + undoneAdv.p2[0].wins).toBe(0)

    const mergeRound = { id: 'm1', combatants: [...pair, room.combatants.p2[1]], merge: { fromIds: ['dup', 'other'], toId: 'merged' } }
    const merged = applyMerge(room, mergeRound)
    expect(merged.p1[0].wins + merged.p2[0].wins).toBe(1)
    expect(merged.p2[1].battles[0].opponent).toBe('Clone')
    const undoneMerge = undoRound({ ...room, combatants: merged }, mergeRound)
    expect(undoneMerge.p1[0].wins + undoneMerge.p2[0].wins).toBe(0)
  })

  it('reverses every copy recorded for a pre-PR round (including benched copies)', () => {
    const room = dupRoom()
    room.combatants.p1[0] = { ...room.combatants.p1[0], wins: 1, battles: [{ roundId: 'old1', opponent: 'Clone', result: 'win' }] }
    room.combatants.p2[0] = { ...room.combatants.p2[0], wins: 1, battles: [{ roundId: 'old1', opponent: 'Clone', result: 'win' }] }
    room.combatants.p3 = [{ id: 'dup', name: 'Clone', ownerId: 'p3', wins: 1, losses: 0, draws: 0, battles: [{ roundId: 'old1', opponent: 'Clone', result: 'win' }] }]
    const round = { id: 'old1', combatants: [room.combatants.p1[0], room.combatants.p2[0]], winner: room.combatants.p1[0] }
    const undone = undoRound(room, round)
    expect(undone.p1[0]).toMatchObject({ wins: 0, losses: 0, battles: [] })
    expect(undone.p2[0]).toMatchObject({ wins: 0, losses: 0, battles: [] })
    expect(undone.p3[0]).toMatchObject({ wins: 0, losses: 0, battles: [] })
  })
})

describe('describeDuration', () => {
  it.each([
    [0, ''], [NaN, ''], [-5 * 60000, ''], [20 * 1000, ''],
    [12 * 60000, '12m'], [60 * 60000, '1h'], [65 * 60000, '1h 5m'],
    [24 * 60 * 60000, '1 day'], [55447 * 60000, '39 days'],
  ])('describes %s ms as "%s"', (ms, text) => expect(describeDuration(ms)).toBe(text))
})
