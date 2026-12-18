import { it } from 'vitest'
import assert from 'node:assert/strict'
import {
  applyDraw, applyMerge, applyWinner, areAllPrevWinnersPlaced, buildEvolutionRound,
  canForceStart, canUndoLastRound, computeSeriesStandings, getCombatantsToPublish,
  groupRoomsForHistory, isDraftComplete, isFinalRound, matchupForRound, normalizeRoomSettings,
  prepareDraftLock, prepareNextGame, resolveAllAdvanceSelection, totalRoundsFor, undoRound,
} from './gameLogic.js'

// Each seed has its own stream. Replaying one case never depends on test order.
function randomIndex(seed) {
  let state = Math.imul(seed, 0x9e3779b1)
  return limit => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor(state / 2 ** 32 * limit)
  }
}

function draft(game, random) {
  const { players, settings: { rosterSize } } = game
  const combatants = {}
  const sitOut = players.length > 2 && random(4) === 0
  const active = sitOut ? players.slice(0, -1) : players
  for (const p of active) {
    const required = game.prevWinners?.[p.id] || []
    const slots = Array.from({ length: rosterSize }, (_, i) => required[i] || { name: game.id + p.id + '-' + i })
    // Champions can be placed in any slot. Shuffle before assigning traps.
    for (let i = slots.length - 1; i > 0; i--) {
      const j = random(i + 1)
      ;[slots[i], slots[j]] = [slots[j], slots[i]]
    }
    const names = slots.map(c => c.name)
    const globalIds = slots.map(c => c.id)
    const bios = slots.map(c => c.bio || '')
    const traps = []
    const target = Object.entries(game.prevWinners || {}).find(([id]) => id !== p.id)?.[1][0]
    const free = slots.findIndex(c => !c.id)
    if (target && free >= 0) traps[free] = { targetId: target.id }
    assert.ok(areAllPrevWinnersPlaced(required, names, globalIds))
    let sequence = 0
    const id = () => game.id + '-' + p.id + '-' + sequence++
    const fields = { names, bios, globalIds, traps }
    const lock = prepareDraftLock(fields, p.id, p.name, [], id)
    combatants[p.id] = prepareDraftLock(fields, p.id, p.name, lock.retrySlots, id).combatants
    assert.deepEqual(combatants[p.id], lock.combatants)
  }
  assert.equal(isDraftComplete(players, combatants, rosterSize), !sitOut)
  if (sitOut) assert.ok(canForceStart(true, active.length, players.length))
  return { ...game, combatants, phase: 'battle' }
}

// Generate only outcomes offered by the real controls. A two-way draw resolves
// immediately. Larger matchups may tie partially, advance or produce a merge.
function decide(room, number, random, replay) {
  const combatants = matchupForRound(room, number)
  const { allowDraws, allowEvolutions, allowMerges } = room.settings
  const id = room.id + '-' + number + (replay ? 'r' : '')
  const round = { number, id, combatants, winner: null, picks: {} }
  const winner = combatants[random(combatants.length)]
  if (!allowDraws || random(2)) {
    if (allowEvolutions && random(2)) {
      const evolved = buildEvolutionRound(round, winner.id, id + 'e', 'Form ' + id, '', winner.ownerId, room.host)
      return { ...evolved, resolvedAt: number }
    }
    return { ...round, winner }
  }
  const pool = [...combatants]
  const count = 2 + random(pool.length - 1)
  while (pool.length > count) pool.splice(random(pool.length), 1)
  const ids = pool.map(c => c.id)
  round.draw = { combatantIds: ids }
  if (combatants.length > 2 && random(2)) {
    const action = resolveAllAdvanceSelection(ids, allowMerges)
    assert.equal(action.type, allowMerges ? 'prompt_merge' : 'confirm_draw')
    round.drawOutcome = 'all_advance'
    if (allowMerges && random(2)) {
      round.merge = { fromIds: ids, toId: id + 'm', primaryOwnerId: pool[0].ownerId }
    }
  }
  return round
}

function resolve(room, round) {
  const combatants = round.winner ? applyWinner(room, round, round.winner.id)
    : round.merge ? applyMerge(room, round) : applyDraw(room, round)
  return { ...room, combatants, rounds: [...room.rounds, round], currentRound: round.number }
}

// Score every original slot directly from the recorded outcomes, independently
// of the combatant reducers and the standings implementation.
function verify(room, scores) {
  const fighters = Object.values(room.combatants).flat()
  assert.equal(fighters.length, Object.keys(room.combatants).length * room.settings.rosterSize)
  assert.equal(new Set(room.rounds.map(r => r.id)).size, room.rounds.length)
  const published = new Set(fighters.map(c => c.id))
  assert.equal(published.size, fighters.length)
  const champions = {}
  for (const [index, round] of room.rounds.entries()) {
    assert.equal(round.number, index + 1)
    assert.equal(Boolean(round.winner), !round.draw)
    const ids = round.combatants.map(c => c.id)
    assert.equal(ids.length, Object.keys(room.combatants).length)
    assert.equal(new Set(ids).size, ids.length)
    if (round.winner) {
      const c = round.winner
      assert.ok(ids.includes(c.id))
      if (round.evolution) assert.equal(round.evolution.fromId, c.id)
      const next = round.evolution?.toId || c.id
      ;(champions[c.ownerId] ??= []).push(next)
    }
    if (round.merge) {
      assert.ok(round.merge.fromIds.length >= 2)
      assert.ok(round.merge.fromIds.every(id => ids.includes(id)))
    }
    const variant = round.merge || round.evolution
    if (variant) {
      assert.ok(!published.has(variant.toId))
      published.add(variant.toId)
    }
    for (const snapshot of round.combatants) {
      const c = room.combatants[snapshot.ownerId][index]
      assert.equal(c.id, snapshot.id)
      assert.deepEqual(snapshot.battles, [])
      if (round.winner && c.trapTarget) {
        assert.equal(Boolean(c.trapTriggered), ids.includes(c.trapTarget.targetId))
      }
      const selected = round.draw?.combatantIds.includes(c.id)
      let result = 'loss'
      if (round.winner?.id === c.id || (selected && round.drawOutcome === 'all_advance')) result = 'win'
      else if (selected) result = 'draw'
      else if (round.merge) result = null
      assert.equal(c.battles.length, result ? 1 : 0)
      if (result) {
        assert.equal(c.battles[0].result, result)
        assert.equal(c.battles[0].roundId, round.id)
      }
      for (const [outcome, field] of [['win', 'wins'], ['loss', 'losses'], ['draw', 'draws']]) {
        assert.equal(c[field], Number(result === outcome))
        scores[c.ownerId][field] += c[field]
      }
    }
  }
  const ids = getCombatantsToPublish(room.combatants, room.rounds, room.settings.rosterSize)
  assert.equal(ids.length, published.size)
  assert.deepEqual(new Set(ids), published)
  return champions
}

function play(game, random, scores) {
  let room = draft(game, random)
  const size = game.settings.rosterSize
  assert.equal(totalRoundsFor(room), size)
  for (let number = 1; number <= size; number++) {
    const before = room
    const round = decide(before, number, random, false)
    const snapshot = structuredClone(before.combatants)
    room = resolve(before, round)
    if (random(4) === 0) {
      assert.ok(canUndoLastRound(true, number, round))
      assert.deepEqual(undoRound(room, round), snapshot)
      room = resolve(before, decide(before, number, random, true))
    }
    assert.deepEqual(before.combatants, snapshot)
    assert.equal(isFinalRound(room), number === size)
  }
  assert.equal(room.rounds.length, size)
  assert.equal(matchupForRound(room, size + 1).length, 0)
  const champions = verify(room, scores)
  return { room, champions }
}

function simulate(seed) {
  const random = randomIndex(seed)
  const players = Array.from({ length: 2 + random(7) }, (_, i) => ({ id: 'p' + i, name: 'Player ' + i }))
  const settings = normalizeRoomSettings({
    rosterSize: 3 + random(10), allowDraws: Boolean(random(2)),
    allowEvolutions: Boolean(random(2)), allowMerges: Boolean(random(2)),
  })
  const scores = Object.fromEntries(players.map(p => [p.id, { wins: 0, losses: 0, draws: 0 }]))
  const game = { id: 'first', host: players[0].id, players, settings, rounds: [], currentRound: 0, seasonId: 'winter' }
  const { room, champions } = play(game, random, scores)
  const { newRoom, updatedCompletedRoom } = prepareNextGame(room, { newRoomCode: 'second', hostId: game.host, now: 1 })
  assert.equal(newRoom.seasonId, game.seasonId)
  assert.equal(newRoom.seriesIndex, 2)
  assert.deepEqual(Object.fromEntries(Object.entries(newRoom.prevWinners).map(([p, list]) => [p, list.map(c => c.id)])), champions)
  const history = structuredClone(updatedCompletedRoom)
  const second = play(newRoom, random, scores).room
  assert.deepEqual(updatedCompletedRoom, history)
  const games = [second, updatedCompletedRoom]
  const groups = groupRoomsForHistory(games)
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0].rooms.map(g => g.id), ['first', 'second'])
  const rows = computeSeriesStandings(games)
  assert.equal(rows.length, players.length)
  for (const { playerId, wins, losses, draws } of rows) {
    assert.deepEqual({ wins, losses, draws }, scores[playerId])
  }
}

it.each(Array.from({ length: 500 }, (_, i) => i + 1))('two-game series seed %i', seed => simulate(seed))
