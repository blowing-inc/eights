import Portrait from './Portrait.jsx'

// The shared presentation of a combatant: portrait, name and bio. Pass only what
// the current rules allow to be seen. It needs no editor, database or animation,
// so a fixture can render it.
//   name     text, or a control that contains the name
//   image    { src, label?, otherSrc? } or null
//   children anything that follows the bio
export default function CombatantCard({ combatant, name = combatant.name, image, size, showBio = true, children }) {
  return <div className="combatant-card">
    <Portrait name={combatant.name} image={image} size={size} />
    <div className="combatant-card-text">
      <div className="combatant-card-name">{name}</div>
      {showBio && combatant.bio && <div className="combatant-card-bio">{combatant.bio}</div>}
      {children}
    </div>
  </div>
}
