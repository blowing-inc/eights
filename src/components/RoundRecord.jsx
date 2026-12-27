import { useState } from 'react'
import './RoundRecord.css'
import ArenaPanel from './ArenaPanel.jsx'
import MatchupGrid from './MatchupGrid.jsx'
import Modal from './Modal.jsx'
import { ChatCard } from './RoundLayout.jsx'
import { normalizeRoomSettings } from '../gameLogic.js'
import { combatantResult, mergedCombatant, votingStatus } from '../matchup.js'
import { roundOutcome } from '../narrative.js'

// One round as it ended, for live results, Review and the history of a game.
//   open       'result' opens whoever won or tied, 'all' opens every card, 'none' opens nothing.
//              A merger's new form is always open, and is all that 'result' opens after one.
//   isHistory  shows owners and picks once a round is resolved. At the table the
//              room's anonymous and blind voting settings still apply.
//   The announcement of a live result is made in App.jsx, which outlives this.
//   titled     false where the title is already on screen
//   showSheet  omitted where records cannot be opened
//   voting     given by a mode that counts its votes differently
export function RoundResult({ room, round: source, showSheet, open = 'result', isHistory = false, titled = true, voting }) {
  const round = { ...source, combatants: source.combatants || [] } // the oldest records can lack them
  const { anonymousCombatants, blindVoting } = normalizeRoomSettings(room.settings)
  const isResolved = Boolean(round.winner || round.draw)
  const isPrivate = !(isHistory && isResolved)
  const { title, story, quotes } = roundOutcome(round, room.phase === 'ended')
  const featured = round.combatants.filter(c => combatantResult(round, c.id))
  const merged = mergedCombatant(round)
  const openIds = [merged, ...{ all: round.combatants, result: merged ? [] : featured, none: [] }[open]].filter(Boolean).map(c => c.id)

  return <>
    {(titled || story) && <div className="round-outcome" data-arrives data-tone={featured[0] && combatantResult(round, featured[0].id).tone}>
      {titled && <h3>{title}</h3>}
      {story && <p>{story}</p>}
      {/* The new form's own card below carries its bio. */}
      {quotes.filter(quote => !merged || quote !== merged.bio).map(quote => <blockquote key={quote}>{quote}</blockquote>)}
    </div>}
    {/* A corrected result starts over, or the old winner would still stand in front. */}
    <MatchupGrid key={[round.id, merged?.id, ...featured.map(c => c.id)].join()} round={round} combatants={round.combatants} players={room.players} openIds={openIds} isListed={open === 'all'}
      anonymous={anonymousCombatants && isPrivate} voting={voting || votingStatus(round, room.players, { blindVoting: blindVoting && isPrivate })}
      reactions={round.playerReactions} onRecord={showSheet} />
    <ArenaPanel arena={round.arena} evolution={round.arenaEvolution} />
  </>
}

export function RoundReview({ room, showSheet, onClose }) {
  // Use only snapshots the host has revealed. Never enumerate draft slots.
  const rounds = room.rounds.slice(0, room.currentRound).reverse()
  const [selected, setSelected] = useState(rounds[0]?.id)
  return <Modal label="Game review" onDismiss={onClose}>
    <div className="sheet-backdrop" onClick={onClose}>
      <section className="review-panel battle-review" onClick={event => event.stopPropagation()}>
        <header><h2>Game review</h2><button className="round-button" onClick={onClose}>Close</button></header>
        <div className="review-list">
        {!rounds.length && <p>No rounds revealed yet.</p>}
        {rounds.map(r => <div key={r.id} className="review-round">
          <button className="review-heading" aria-expanded={selected === r.id}
            onClick={() => setSelected(selected === r.id ? null : r.id)}>
            <span>Round {r.number}{r.arena && ' · ' + r.arena.name}<small>{roundOutcome(r).title}</small></span>
            <span aria-hidden="true">{selected === r.id ? '−' : '+'}</span>
          </button>
          {selected === r.id && <div className="round-main">
            <RoundResult room={room} round={r} showSheet={showSheet} open="none" titled={false} />
            <ChatCard round={r} open={false} />
          </div>}
        </div>)}
        </div>
      </section>
    </div>
  </Modal>
}
