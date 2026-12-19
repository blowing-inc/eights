import './Round.css'
import SpectatorList from './SpectatorList.jsx'

// The frame of a live round. One document order serves every width. The sidebar
// follows the main column on a phone and sits beside it from 1100px, so drafts in
// a form or the chat survive a resize.
export function RoundLayout({ sidebar, children }) {
  return <div className="round-layout">
    <div className="round-main">{children}</div>
    <aside className="round-sidebar" aria-label="Around the table">{sidebar}</aside>
  </div>
}

export function RoundHeading({ number, total, voting, spectators, onReview }) {
  return <header className="round-heading">
    <h2>Round {number}{total >= number && <span> of {total}</span>}</h2>
    <div className="round-heading-tools">
      <SpectatorList spectators={spectators} />
      <button type="button" className="round-button" onClick={onReview}>Review</button>
    </div>
    <div className="round-progress">
      <span className="round-pips" aria-hidden="true">
        {Array.from({ length: voting.total }, (_, i) => <i key={i} data-picked={i < voting.picked} />)}
      </span>
      <span role="status">{voting.picked} of {voting.total} picked</span>
      {voting.hidden && <span>Votes hidden until everyone picks</span>}
    </div>
  </header>
}

// What makes this matchup an event. Owner names stay out of an anonymous round.
export function RoundEvents({ trap, anonymous, wars = [] }) {
  return <>
    {trap && <div className="round-event" data-tone="danger">
      <span aria-hidden="true">🪤</span>
      <div>
        <div className="round-eyebrow">Trap sprung</div>
        <div>{!anonymous && trap.trapperPlayer + '’s '}<strong>{trap.trapperCombatant}</strong> has {anonymous ? 'set a trap for' : 'trapped'} {!anonymous && trap.targetPlayer + '’s '}<strong>{trap.targetCombatant}</strong></div>
      </div>
    </div>}
    {wars.length > 0 && <div className="round-event" data-tone="warning">
      <span aria-hidden="true">⚔️</span>
      <div>Civil war — {wars.join(', ')}</div>
    </div>}
  </>
}
