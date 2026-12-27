import { ChevronDown } from 'lucide-react'
import { btn } from '../styles.js'

// The parts a combatant's page, its sheet and an arena's page have in common.

export function RecordStats({ record }) {
  const { wins = 0, losses = 0, draws = 0 } = record
  const stats = [['Wins', wins, 'success'], ['Losses', losses, 'danger'], ['Draws', draws, 'secondary'], ['Rounds', (wins || 0) + (losses || 0) + (draws || 0), 'secondary']]
  return (
    <dl className="record-stats">
      {stats.map(([label, value, tone]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd style={{ color: `var(--color-text-${tone})` }}>{value || 0}</dd>
        </div>
      ))}
    </dl>
  )
}

export function Disclosure({ label, open, onToggle, children }) {
  return (
    <div className="disclosure">
      <button type="button" aria-expanded={open} onClick={onToggle}>
        <span>{label}</span><ChevronDown />
      </button>
      {open && <div>{children}</div>}
    </div>
  )
}

export function EditButton({ children = 'Edit', ...props }) {
  return <button type="button" {...props} style={{ ...btn(), width: 'auto', padding: '7px 14px', fontSize: 'var(--text-sm)' }}>{children}</button>
}

// rows is null until the record has loaded.
export function HeadToHead({ rows }) {
  if (!rows?.length) return <p>{rows ? 'No recorded matchups.' : 'Loading…'}</p>
  return (
    <table className="head-to-head">
      <thead><tr><th>Opponent</th><th>Wins</th><th>Losses</th></tr></thead>
      <tbody>
        {rows.map((row, i) => <tr key={row.opponentName + i}><td>{row.opponentName}</td><td>{row.wins}</td><td>{row.losses}</td></tr>)}
      </tbody>
    </table>
  )
}

export function BioHistory({ history }) {
  return (
    <ol className="bio-history">
      {[...history].reverse().map((entry, i) => (
        <li key={i}>
          <strong>{entry.name}</strong>
          {entry.bio && <p>{entry.bio}</p>}
          <small>{new Date(entry.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} by {entry.updatedBy}</small>
        </li>
      ))}
    </ol>
  )
}
