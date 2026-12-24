import { Pencil } from 'lucide-react'
import { useEffect, useState } from 'react'
import LiveCombatantCard from './LiveCombatantCard.jsx'
import { btn } from '../styles.js'
import { getCombatantsByIds } from '../supabase.js'

// Lets a player draw the combatants on their locked roster. A roster can include
// someone else's combatant, so this follows the owner on its own record.
export default function OwnCombatants({ room, playerId, onDraw, open = false }) {
  const roster = room.combatants[playerId] || []
  const ids = roster.map(c => c.id).join()
  const [owned, setOwned] = useState(null)
  const [shown, setShown] = useState(open)
  useEffect(() => {
    if (!shown) return
    let active = true
    getCombatantsByIds(ids ? ids.split(',') : []).then(found => {
      if (active) setOwned(found.filter(c => c.owner_id === playerId).map(c => c.id))
    })
    return () => { active = false }
  }, [ids, playerId, shown])
  const drawable = roster.filter(c => owned?.includes(c.id))
  if (!onDraw || !roster.length) return null
  return <details className="own-combatants" open={shown} onToggle={e => setShown(e.currentTarget.open)}>
    <summary>Draw your combatants</summary>
    {shown && owned && !drawable.length && <p>No combatants of yours were found here. Close and reopen this list to check again.</p>}
    {shown && drawable.map(c => <LiveCombatantCard key={c.id} combatant={c} size={72} showBio={false}>
      <button type="button" aria-label={'Draw ' + c.name} onClick={() => onDraw(c)} style={{ ...btn('ghost'), marginTop: 6, padding: '8px 14px', fontSize: 13 }}><Pencil /> Draw</button>
    </LiveCombatantCard>)}
  </details>
}
