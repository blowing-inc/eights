import CombatantCard from './CombatantCard.jsx'
import { usePortrait } from '../portraitStore.js'

// Looks up the combatant's current portrait.
export default function LiveCombatantCard(card) {
  return <CombatantCard {...card} image={usePortrait(card.combatant.id)} />
}
