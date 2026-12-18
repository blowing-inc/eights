import CombatantCard from './CombatantCard.jsx'
import { usePortrait } from '../portraitStore.js'

// Looks up the combatant's submitted portrait. With a resolved round, shows how
// they looked at the time.
export default function LiveCombatantCard({ round, ...card }) {
  return <CombatantCard {...card} image={usePortrait(card.combatant.id, round)} />
}
