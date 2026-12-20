import { PageBack } from '../components/PageHeader.jsx'
import { lazy, useLayoutEffect, useState } from 'react'
import { ChatCard, RoundLayout } from '../components/RoundLayout.jsx'
import RoundHistory from '../components/RoundHistory.jsx'
import { isBracket } from '../bracketStory.js'
import { revealedHistory } from '../revealedHistory.js'

const BracketHistory = lazy(() => import('../brackets/BracketHistory.jsx'))

// Read-only summary of a completed or in-progress game, for a shared link or over
// the page that opened it.
// Props:
//   room         — full room data object (from sget)
//   initialRound — 1-based round number to open to (e.g. the round where an evolution happened)
//   showSheet    — opens a combatant record. Omitted where the page cannot show one.
//   returnTo     — scroll position of the page it replaces, restored on close
//   onClose      — called when the user dismisses the screen
export default function GameSummaryScreen({ room: source, initialRound: startsAt, showSheet, sheet, onCloseSheet, returnTo, onClose }) {
  const room = revealedHistory(source)
  const rounds = room.rounds || []
  const players = (room.players || []).filter(p => !p.isBot)
  // The round may not be recorded yet.
  const [index, setIndex] = useState(Math.max(0, Math.min(startsAt ?? 1, rounds.length) - 1))
  const date = room.createdAt &&
    new Date(room.createdAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })

  const covers = returnTo !== undefined
  useLayoutEffect(() => { if (covers) window.scrollTo(0, 0) }, [covers])
  function close() {
    onClose()
    if (covers) requestAnimationFrame(() => window.scrollTo(0, returnTo))
  }

  if (isBracket(room)) return <>
    <PageBack onClick={close} />
    <BracketHistory view={room} initialRound={startsAt} showSheet={showSheet} sheet={sheet} onCloseSheet={onCloseSheet} />
  </>

  const sidebar = <>
    {players.length > 0 && <section className="round-card">
      <h3>The table</h3>
      <ul className="round-seats">{players.map(p => <li key={p.id}>{p.name}</li>)}</ul>
    </section>}
    {rounds[index] && <ChatCard round={rounds[index]} />}
  </>

  return <RoundLayout sidebar={sidebar}>
    <PageBack onClick={close} />
    <header className="round-heading">
      <h2>{room.code}</h2>
      <div className="round-progress">{date && <span>{date}</span>}<span>{room.phase === 'ended' ? 'Ended' : 'In progress'}</span></div>
    </header>
    {rounds.length ? <RoundHistory room={room} index={index} onIndex={setIndex} showSheet={showSheet} />
      : <p className="round-hint">No rounds recorded yet.</p>}
  </RoundLayout>
}
