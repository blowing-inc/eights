import { useState } from 'react'
import Modal from '../components/Modal.jsx'
import { ChatCard } from '../components/RoundLayout.jsx'
import BracketTree from './BracketTree.jsx'
import { RoundRecord } from './BracketsPlay.jsx'
import { isResolved, roundName } from './bracketLayout.js'

export function Sheet({ label, isWide, onClose, tools, children }) {
  return <Modal label={label} onDismiss={onClose}>
    <div className="sheet-backdrop" onClick={onClose}>
      <section className="review-panel bk-sheet" data-wide={isWide} onClick={event => event.stopPropagation()}>
        <header><h2>{label}</h2><div className="bk-row">{tools}<button type="button" className="round-button" onClick={onClose}>Close</button></div></header>
        <div className="bk-sheet-body bk-stack">{children}</div>
      </section>
    </div>
  </Modal>
}

// The bracket over whatever is being played. The round stays mounted underneath, so a
// pick or a half-written bio is still there on the way back.
export function BracketSheet({ view, onOpen, onReplay, onClose }) {
  const hasOpening = view.opening?.combatants?.length > 0 || view.opening?.arenas?.length > 0
  return <Sheet label="Bracket" isWide onClose={onClose}
    tools={hasOpening && onReplay && <button type="button" className="round-button" onClick={onReplay}>Replay opening</button>}>
    <BracketTree rounds={view.rounds} fieldSize={view.settings.fieldSize} onOpen={onOpen} affectedIds={affected(view)}
      currentRoundId={view.phase === 'play' ? view.rounds.find(r => r.number === view.currentRound)?.id : undefined} />
  </Sheet>
}
export const affected = view => view.rounds.filter(r => r.status === 'affected').map(r => r.id)

// One round as it stands, with any version a correction replaced.
export function RoundSheet({ view, roundId, showSheet, onCorrect, onClose }) {
  const round = view.rounds.find(r => r.id === roundId)
  const [isOlderShown, setIsOlderShown] = useState(false)
  if (!round) return <Sheet label="Round" onClose={onClose}><p>This round is no longer in the bracket.</p></Sheet>
  const older = round.superseded || []
  return <Sheet label={roundName(round, view.settings.fieldSize)} onClose={onClose}
    tools={onCorrect && isResolved(round) && round.status !== 'affected' && <button type="button" className="round-button" onClick={() => onCorrect(round.id)}>Correct</button>}>
    {round.isRevision && <p className="round-hint">The host recorded this result after a correction. The table did not vote on it.</p>}
    {round.status === 'affected' && <p className="round-notice" data-tone="warning">A correction changed what led here. This round is waiting to be repaired.</p>}
    <RoundRecord view={view} round={round} showSheet={showSheet} open="none" titled={isResolved(round)} />
    <ChatCard round={round} open={false} />
    {older.length > 0 && <details className="bk-panel" open={isOlderShown} onToggle={event => setIsOlderShown(event.currentTarget.open)}>
      <summary>Before the correction ({older.length})</summary>
      {isOlderShown && older.map((old, i) => <div key={i} className="bk-stack">
        <RoundRecord view={view} round={{ ...old, id: old.id + ':' + i }} open="none" />
        <ChatCard round={old} open={false} />
      </div>)}
    </details>}
  </Sheet>
}
