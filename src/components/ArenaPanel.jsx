import './Round.css'

// Where this round is fought, always read from the snapshot in round.arena so a
// later edit to the arena cannot change the story. Nothing renders without one.
//   reaction   'like' | 'dislike' | null, the viewer's own
//   onReact    omitted for anyone who is not playing
//   evolution  round.arenaEvolution, what the arena turned into after this round
export default function ArenaPanel({ arena, evolution, reaction, busy, onReact }) {
  if (!arena) return null
  return <section className="arena-panel" aria-label="Arena">
    <div className="arena-panel-text">
      <p className="round-eyebrow">Arena</p>
      {arena.name && <h3>{arena.name}</h3>}
      {arena.description && <p>{arena.description}</p>}
      {arena.houseRules && <><h4>House rules</h4><p>{arena.houseRules}</p></>}
    </div>
    {evolution && <div className="arena-panel-text arena-panel-change">
      <p className="round-eyebrow">After this round it became</p>
      <h3>{evolution.variantName}</h3>
      {evolution.snapshot?.description && <p>{evolution.snapshot.description}</p>}
      {evolution.snapshot?.houseRules && <><h4>House rules</h4><p>{evolution.snapshot.houseRules}</p></>}
    </div>}
    {onReact && <div className="arena-panel-reactions" role="group" aria-label="Rate this arena">
      {[['like', '👍', 'Like this arena'], ['dislike', '👎', 'Dislike this arena']].map(([value, icon, label]) =>
        <button type="button" key={value} aria-label={label} aria-pressed={reaction === value} disabled={busy} onClick={() => onReact(value)}>{icon}</button>)}
    </div>}
  </section>
}
