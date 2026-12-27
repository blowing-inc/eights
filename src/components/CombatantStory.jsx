import { ArrowRight } from 'lucide-react'
import { joinNames } from '../gameLogic.js'
import './Career.css'

const day = at => at ? new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''
const RESULTS = { win: 'won', loss: 'lost', draw: 'drew' }

function debutLine({ opponents, result, winners, round }) {
  // Merging and advancing together both count as wins, but nobody beat anybody.
  if (result === 'win' && winners.length) {
    const others = joinNames(winners)
    if (!round.merge) return 'Shared a win with ' + others
    return 'Merged with ' + others + (round.merge.toName ? ' into ' + round.merge.toName : '')
  }
  return (opponents.length ? 'Fought ' + joinNames(opponents) : 'Fought alone') + ', and ' + RESULTS[result]
}

function endLine({ result, winners, tied }) {
  if (result === 'draw') return tied.length ? 'Ended in a draw with ' + joinNames(tied) : 'Ended in a draw'
  return winners.length ? 'Beaten by ' + joinNames(winners) : 'Lost a round nobody won'
}

const place = ({ room, round }) => `${room.code || room.id} round ${round.number}`

// A run opens where it began. Its end has a row of its own.
function runRow(label, { length, first, last }) {
  // Either end can lack a date, and both can fall on one day.
  const days = [...new Set([day(first.at), day(last.at)])].filter(Boolean)
  return { label, line: `Won ${length} in a row`, moment: first, detail: [days.join(' to '), 'from ' + place(first)] }
}

// The first round, the best run and how it ended, and any run still being built.
//   story       from computeCombatantStory. null shows nothing.
//   onViewRoom  (room, roundNumber) => void
export default function CombatantStory({ story, onViewRoom }) {
  if (!story) return null
  const { debut, best, current } = story
  const at = moment => ({ moment, detail: [day(moment.at), place(moment)] })
  const rows = [{ label: 'Debut', line: debutLine(debut), ...at(debut) }]
  if (best) {
    rows.push(runRow('Best run', best))
    rows.push({ label: 'How it ended', ...(best.end ? { line: endLine(best.end), ...at(best.end) } : { line: 'Still going' }) })
  }
  if (current) rows.push(runRow('Current run', current))

  return <section className="career" aria-label="Story">
    <h3>Story</h3>
    <ul>
      {rows.map(({ label, line, detail, moment }) => {
        const body = <span>
          <small>{label}</small>
          <strong>{line}</strong>
          {detail && <small>{detail.filter(Boolean).join(' · ')}</small>}
        </span>
        return <li key={label}>
          {moment
            ? <button type="button" onClick={() => onViewRoom(moment.room, moment.round.number)}>{body}<ArrowRight aria-hidden="true" /></button>
            : <div>{body}</div>}
        </li>
      })}
    </ul>
  </section>
}
