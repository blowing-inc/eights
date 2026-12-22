import { useEffect, useRef, useState } from 'react'
import { deleteArenaReaction, getArenaReaction, getGroupsForCombatants, upsertArenaReaction } from '../supabase.js'

// Tracks the current player's reaction on an arena.
// Optional onUpdated receives the saved row (e.g. updated like/dislike counts).
export function useArenaReaction(arenaId, playerId, onUpdated) {
  const [reaction, setReaction] = useState(null)
  const [busy, setBusy] = useState(false)
  const updatedRef = useRef(onUpdated)
  updatedRef.current = onUpdated

  useEffect(() => {
    if (!arenaId || !playerId) { setReaction(null); return }
    let active = true
    getArenaReaction(arenaId, playerId).then(found => { if (active) setReaction(found) })
    return () => { active = false }
  }, [arenaId, playerId])

  async function onReact(value) {
    if (!arenaId || !playerId || busy) return
    setBusy(true)
    try {
      let updated
      if (reaction === value) {
        updated = await deleteArenaReaction(arenaId, playerId)
        setReaction(null)
      } else {
        updated = await upsertArenaReaction(arenaId, playerId, value)
        setReaction(value)
      }
      if (updated && updatedRef.current) updatedRef.current(updated)
    } finally {
      setBusy(false)
    }
  }

  return { reaction, busy, onReact }
}

// Loads group memberships for the combatants in the active round.
export function useCombatantGroups(combatants) {
  const [groups, setGroups] = useState({})
  const ids = (combatants || []).map(c => c.id).join(',')

  useEffect(() => {
    if (!ids) { setGroups({}); return }
    let active = true
    getGroupsForCombatants(ids.split(',')).then(found => { if (active) setGroups(found) })
    return () => { active = false }
  }, [ids])

  return groups
}
