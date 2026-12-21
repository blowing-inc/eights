import { useEffect, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { bracketCareer, finishLabel } from '../bracketRules.js'
import { getPublishedBrackets } from '../supabase.js'
import './Career.css'

const day = at => at && new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
const count = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's')

// Overall, Classic and Brackets side by side, then every bracket with how far it went.
//   overall, classic  { wins, losses, draws, games? }
//   brackets          from bracketCareer or playerBracketCareer
//   onViewRoom        (roomId) => void. Omitted where a record cannot be opened.
export function Career({ overall, classic, brackets, onViewRoom }) {
  const { appearances, contributions = [] } = brackets
  const hasGames = overall.games !== undefined
  const rows = [['Overall', overall], ['Classic', classic], ['Brackets', { ...brackets, games: brackets.entered }]]
  return <section className="career" aria-label="Career">
    <h3>Career</h3>
    <table>
      <thead><tr><th scope="col">Mode</th>{hasGames && <th scope="col">Games</th>}<th scope="col">Wins</th><th scope="col">Losses</th><th scope="col">Draws</th></tr></thead>
      <tbody>{rows.map(([label, stats]) => <tr key={label}>
        <th scope="row">{label}</th>{hasGames && <td>{stats.games}</td>}<td>{stats.wins}</td><td>{stats.losses}</td><td>{stats.draws}</td>
      </tr>)}</tbody>
    </table>
    <dl>
      <div><dt>Brackets entered</dt><dd>{brackets.entered}</dd></div>
      <div><dt>Finals reached</dt><dd>{brackets.finals}</dd></div>
      <div><dt>Championships</dt><dd>{brackets.championships}</dd></div>
      {brackets.bestFinish && <div><dt>Best finish</dt><dd>{brackets.bestFinish}</dd></div>}
    </dl>
    {appearances.length > 0 && <ul aria-label="Bracket appearances">
      {appearances.map(a => {
        const body = <>
          <span>
            <strong>{a.name && a.name + ': '}{finishLabel(a)}</strong>
            <small>{[a.code, 'field of ' + a.fieldSize, count(a.wins, 'round win'), day(a.createdAt)].filter(Boolean).join(' · ')}</small>
            {a.became && <small>{a.became.merged ? 'Merged into ' : 'Became '}{a.became.name}</small>}
            {a.isLineage && <small data-tone="gold">Part of the champion’s lineage</small>}
          </span>
          {onViewRoom && <ArrowRight aria-hidden="true" />}
        </>
        return <li key={a.roomId + (a.id || '')}>
          {onViewRoom ? <button type="button" onClick={() => onViewRoom(a.roomId)}>{body}</button> : <div>{body}</div>}
        </li>
      })}
    </ul>}
    {contributions.length > 0 && <p>Also wrote {contributions.map(c => c.name).join(', ')} for someone else’s story.</p>}
  </section>
}

// The Cast keeps one running total per combatant. Brackets are read back from their
// published records, and whatever is left was earned in Classic.
export function CombatantCareer({ combatant: c, onViewRoom }) {
  const [rooms, setRooms] = useState([])
  useEffect(() => {
    let active = true
    getPublishedBrackets().then(found => { if (active) setRooms(found) })
    return () => { active = false }
  }, [c.id])
  const brackets = bracketCareer(rooms, c.id)
  if (!brackets.entered) return null
  const overall = { wins: c.wins || 0, losses: c.losses || 0, draws: c.draws || 0 }
  const rest = key => Math.max(0, overall[key] - brackets[key])
  return <Career overall={overall} classic={{ wins: rest('wins'), losses: rest('losses'), draws: rest('draws') }} brackets={brackets} onViewRoom={onViewRoom} />
}
