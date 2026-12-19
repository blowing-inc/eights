import './Round.css'

// Where this round is fought, always read from the snapshot in round.arena so a
// later edit to the arena cannot change the story. Nothing renders without one.
//   reaction   'like' | 'dislike' | null, the viewer's own
//   onReact    omitted for anyone who is not playing
export default function ArenaPanel({ arena, reaction, busy, onReact }) {
  if (!arena) return null
  return <section className="arena-panel" aria-label="Arena">
    <div className="arena-panel-text">
      <p className="round-eyebrow">Arena</p>
      {arena.name && <h3>{arena.name}</h3>}
      {arena.description && <p>{arena.description}</p>}
      {arena.houseRules && <><h4>House rules</h4><p>{arena.houseRules}</p></>}
    </div>
    {onReact && <div className="arena-panel-reactions" role="group" aria-label="Rate this arena">
      {[['like', '👍', 'Like this arena'], ['dislike', '👎', 'Dislike this arena']].map(([value, icon, label]) =>
        <button type="button" key={value} aria-label={label} aria-pressed={reaction === value} disabled={busy} onClick={() => onReact(value)}>{icon}</button>)}
    </div>}
  </section>
}
