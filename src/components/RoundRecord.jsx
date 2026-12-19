import { useState } from 'react'
import './RoundRecord.css'
import LiveCombatantCard from './LiveCombatantCard.jsx'
import Modal from './Modal.jsx'
import RoundChat from './RoundChat.jsx'
import { btn } from '../styles.js'

function outcome(round) {
  if (round.merge) return 'Merged into ' + round.merge.toName
  if (round.evolution) return round.winner.name + ' evolved into ' + round.evolution.toName
  if (round.winner) return round.winner.name + ' wins'
  if (round.draw) return round.drawOutcome === 'all_advance' ? 'Draw · All tied combatants advance' : 'Draw · No one advances'
  return 'Deliberating'
}

function Transformation({ event, merged, showSheet }) {
  const label = <>{merged ? 'Merged into' : 'Evolved into'} <strong>{event.toName}</strong></>
  if (!event.toId) return <span className="record-change">{label}</span>
  return <button className="record-change" onClick={() => showSheet({ id: event.toId })}>
    <span>{label}</span><span aria-hidden="true">↗</span>
  </button>
}

export function RoundRecord({ round, showSheet, compact = false }) {
  return <div className="round-record">
    {!compact && <h3 role="status">{outcome(round)}</h3>}
    {round.arena && (!compact || round.arena.description || round.arena.houseRules || round.arenaEvolution) && <div className="round-arena">
      {!compact && <strong>{round.arena.name}</strong>}
      {round.arena.description && <p>{round.arena.description}</p>}
      {round.arena.houseRules && <p>House rules · {round.arena.houseRules}</p>}
      {round.arenaEvolution && <p>Changed to {round.arenaEvolution.variantName}</p>}
    </div>}
    {round.combatants.map(c => {
      const winner = round.winner?.id === c.id
      const tied = round.draw === true || round.draw?.combatantIds?.includes(c.id)
      const merged = round.merge?.fromIds?.includes(c.id) ?? (tied && !!round.merge)
      const change = merged ? round.merge : winner ? round.evolution : null
      const result = winner ? '🏆 Winner' : merged ? 'Merged' : tied ? (round.drawOutcome === 'all_advance' ? 'Advances' : 'Draw') : ''
      const fighter = !compact ? <div key={c.id} className="record-card" data-result={Boolean(result)} onClick={() => showSheet(c)}>
        {result && <small>{result}</small>}
        <LiveCombatantCard combatant={c} round={round}>
          <button className="record-stats" aria-label={'Stats for ' + c.name}>📊 Stats</button>
        </LiveCombatantCard>
      </div> : <button key={c.id} className="record-fighter" data-result={Boolean(result)}
        onClick={() => showSheet(c)}>
        <span>
          {result && <small>{result}</small>}
          <strong>{c.name}</strong>
        </span>
        <span className="record-stats">📊 Stats</span>
      </button>
      if (!change?.toName) return fighter
      return <div key={c.id} className="record-transformed">
        {fighter}
        <Transformation event={change} merged={merged} showSheet={showSheet} />
      </div>
    })}
    {round.merge?.mergeNote && <p>{round.merge.mergeNote}</p>}
    {round.chat?.length > 0 && <details>
      <summary>Round chat ({round.chat.length})</summary>
      <RoundChat messages={round.chat} />
    </details>}
  </div>
}

export function RoundReview({ room, showSheet, onClose }) {
  // Use only snapshots the host has revealed. Never enumerate draft slots.
  const rounds = room.rounds.slice(0, room.currentRound).reverse()
  const [selected, setSelected] = useState(rounds[0]?.id)
  return <Modal label="Battle review" onDismiss={onClose}>
    <div className="review-backdrop" onClick={onClose}>
      <section className="review-panel battle-review" onClick={event => event.stopPropagation()}>
        <header><h2>Battle review</h2><button style={btn('ghost')} onClick={onClose}>Close</button></header>
        <div className="review-list">
        {!rounds.length && <p>No rounds revealed yet.</p>}
        {rounds.map(r => <div key={r.id}>
          <button className="review-heading" aria-expanded={selected === r.id}
            onClick={() => setSelected(selected === r.id ? null : r.id)}>
            <span>Round {r.number}{r.arena && ' · ' + r.arena.name}<small>{outcome(r)}</small></span>
            <span aria-hidden="true">{selected === r.id ? '−' : '+'}</span>
          </button>
          {selected === r.id && <RoundRecord compact round={r} showSheet={showSheet} />}
        </div>)}
        </div>
      </section>
    </div>
  </Modal>
}
