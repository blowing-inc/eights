import { useEffect, useState } from 'react'
import DrawPortrait from './DrawPortrait.jsx'
import { getCombatantsByIds } from '../supabase.js'

// The portrait inside an editor. Playing or hosting a combatant is not owning it, so
// this follows the owner on its own record. A drawing saves by itself.
export default function EditPortrait({ combatant, playerId, onDraw }) {
  const [checked, setChecked] = useState(null)
  useEffect(() => {
    let active = true
    getCombatantsByIds([combatant.id]).then(([record]) => {
      if (active && record) setChecked({ id: combatant.id, playerId, isOwner: record.owner_id === playerId })
    })
    return () => { active = false }
  }, [combatant.id, playerId])
  const isOwner = checked?.id === combatant.id && checked?.playerId === playerId ? checked.isOwner : null
  return <DrawPortrait combatantId={combatant.id} name={combatant.name} size={96} label={'Draw portrait of ' + combatant.name}
    onDraw={isOwner ? () => onDraw(combatant) : undefined}>
    {isOwner !== null && <p>{isOwner ? 'The portrait saves separately. Your text here is kept while you draw.' : 'Only the owner can draw this portrait.'}</p>}
  </DrawPortrait>
}
