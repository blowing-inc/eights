import Portrait from './Portrait.jsx'
import { usePortrait } from '../portraitStore.js'

// A combatant's current portrait for places that are not a CombatantCard.
export default function LivePortrait({ combatantId, ...portrait }) {
  return <Portrait {...portrait} image={usePortrait(combatantId)} />
}
