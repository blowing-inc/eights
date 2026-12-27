import { ArrowLeft, ArrowRight } from 'lucide-react'
import { describeDuration } from '../gameLogic.js'
import { RoundResult } from './RoundRecord.jsx'

// One round of a recorded game, with steps to the ones around it. Shared by The
// Chronicles and the game summary. Every card is open, so the record reads without a tap.
export default function RoundHistory({ room, index, onIndex, showSheet }) {
  const round = room.rounds[index]
  const lasted = round.resolvedAt && describeDuration(round.resolvedAt - round.createdAt)
  const time = round.createdAt && new Date(round.createdAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  return <section className="round-main" aria-label="Rounds">
    <div className="round-pager">
      <button type="button" className="round-button" aria-label="Previous round" disabled={index === 0} onClick={() => onIndex(index - 1)}><ArrowLeft /></button>
      <p><strong>Round {round.number ?? index + 1}</strong> of {room.rounds.length}
        {time && <small>{time}{lasted && ` · ${lasted}`}</small>}</p>
      <button type="button" className="round-button" aria-label="Next round" disabled={index === room.rounds.length - 1} onClick={() => onIndex(index + 1)}><ArrowRight /></button>
    </div>
    <RoundResult key={round.id ?? index} room={room} round={round} showSheet={showSheet} open="all" isHistory />
  </section>
}
