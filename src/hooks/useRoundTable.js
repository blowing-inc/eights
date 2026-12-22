import { useEffect, useState } from 'react'
import { deleteArenaReaction, getArenaReaction, getGroupsForCombatants, upsertArenaReaction } from '../supabase.js'

// Tracks the current player's reaction on the active round's arena.
export function useArenaReaction(arenaId, playerId) {
  const [reaction, setReaction] = useState(null)
  const [busy, setBusy] = useState(false)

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
      if (reaction === value) {
        await deleteArenaReaction(arenaId, playerId)
        setReaction(null)
      } else {
        await upsertArenaReaction(arenaId, playerId, value)
        setReaction(value)
      }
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
