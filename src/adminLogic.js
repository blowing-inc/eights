/**
 * adminLogic.js — pure functions for admin operations.
 * No supabase imports, no side effects — fully unit-testable.
 */

import { isBracket, isPublished } from './bracketStory.js'
import { roundResultFor } from './gameLogic.js'

// ─── Stats recalculation ──────────────────────────────────────────────────────

// Mirror eights_private.apply_round_stats. A merge only credits its parents.
const emptyStats = () => ({ wins: 0, losses: 0, draws: 0, heart: 0, angry: 0, cry: 0 })
const STAT_KEY = { win: 'wins', loss: 'losses', draw: 'draws' }

export function recalcStatsFromRooms(rooms) {
  const stats = Object.create(null)
  for (const room of rooms) {
    // A bracket earns nothing until its championship is published.
    if (!room || room.devMode || (isBracket(room) && !isPublished(room))) continue
    for (const round of room.rounds || []) {
      const seen = new Set()
      for (const { id } of round.combatants || []) {
        if (!id || seen.has(id)) continue
        seen.add(id)
        const outcome = roundResultFor(round, id)
        if (!outcome) continue
        const totals = stats[id] ??= emptyStats()
        totals[STAT_KEY[outcome]]++
        for (const reactions of Object.values(round.playerReactions || {})) {
          const reaction = reactions[id]
          if (['heart', 'angry', 'cry'].includes(reaction)) totals[reaction]++
        }
      }
    }
  }
  return stats
}

export function diffStats(recalculated, currentCombatants) {
  return currentCombatants.flatMap(c => {
    const totals = recalculated[c.id] || emptyStats()
    const diffs = {}
    for (const key of Object.keys(emptyStats())) {
      const column = ['heart', 'angry', 'cry'].includes(key) ? 'reactions_' + key : key
      const was = c[column] ?? 0
      const now = totals[key] ?? 0
      if (was !== now) diffs[key] = { was, now }
    }
    return Object.keys(diffs).length ? [{ id: c.id, name: c.name, diffs }] : []
  })
}

// ─── Account merge ────────────────────────────────────────────────────────────

/**
 * Preview what a merge will touch without performing it.
 *
 * @param {string}   keepId       Player ID to keep
 * @param {string}   dropId       Player ID to remove
 * @param {object[]} rooms        All room data objects
 * @param {{ owner_id }[]} combatants  All combatant rows from DB
 * @returns {{ affectedRooms: number, affectedCombatants: number }}
 */
export function planMerge(keepId, dropId, rooms, combatants) {
  if (keepId === dropId) return { affectedRooms: 0, affectedCombatants: 0 }
  const affectedRooms      = rooms.filter(r => (r.players || []).some(p => p.id === dropId)).length
  const affectedCombatants = combatants.filter(c => c.owner_id === dropId).length
  return { affectedRooms, affectedCombatants }
}

/**
 * Return a new room object with all references to `fromId` replaced by `toId`.
 * Touches: players array, combatants map key, combatant ownerId fields, host field.
 * Pure — does not mutate the original.
 *
 * @param {object} room
 * @param {string} fromId
 * @param {string} toId
 * @returns {object}
 */
export function applyMergeToRoom(room, fromId, toId) {
  if (fromId !== toId && (room.players || []).some(p => p.id === fromId) && (room.players || []).some(p => p.id === toId)) {
    throw new Error('Cannot merge accounts that both participated in the same game; their records need separate review.')
  }
  const updated = { ...room }

  // players array
  updated.players = (room.players || []).map(p =>
    p.id === fromId ? { ...p, id: toId } : p
  )

  // host
  if (room.host === fromId) updated.host = toId

  // combatants map: re-key and update ownerId inside each combatant
  const oldCombatants = room.combatants || {}
  const newCombatants = {}
  for (const [pid, list] of Object.entries(oldCombatants)) {
    const newKey = pid === fromId ? toId : pid
    newCombatants[newKey] = list.map(c =>
      c.ownerId === fromId ? { ...c, ownerId: toId } : c
    )
  }
  updated.combatants = newCombatants

  // prevWinners map
  if (room.prevWinners) {
    const pw = {}
    for (const [pid, winners] of Object.entries(room.prevWinners)) {
      pw[pid === fromId ? toId : pid] = winners
    }
    updated.prevWinners = pw
  }

  // drafts map
  if (room.drafts) {
    const drafts = {}
    for (const [pid, draft] of Object.entries(room.drafts)) {
      drafts[pid === fromId ? toId : pid] = draft
    }
    updated.drafts = drafts
  }

  return updated
}
