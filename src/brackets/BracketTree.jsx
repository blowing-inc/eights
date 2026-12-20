import Portrait from '../components/Portrait.jsx'
import { usePortraits } from '../portraitStore.js'
import { advancingForm, isResolved, roundCell, roundName, stagesOf } from './bracketLayout.js'
import { combatantResult } from '../matchup.js'
import './Brackets.css'

const WAITING = { hidden: 'Hidden until they meet', pending: 'To be decided' }

function Entrant({ entrant, round, image }) {
  const combatant = entrant.combatantId && round.combatants?.find(c => c.id === entrant.combatantId)
  if (!combatant) return <span className="tree-entrant" data-state={entrant.state}>
    <span className="tree-name">{entrant.state === 'hidden' && <span aria-hidden="true">? </span>}{WAITING[entrant.state] || WAITING.pending}</span>
  </span>
  const result = combatantResult(round, combatant.id)
  const isOut = isResolved(round) && !result
  return <span className="tree-entrant" data-state={isOut ? 'out' : result?.tone || 'known'}>
    {image && <Portrait name={combatant.name} image={{ src: image.src }} size={24} />}
    <span className="tree-name">{combatant.name}</span>
    {result && <span className="tree-mark">{result.tone === 'win' ? '✓' : '='}<span className="sr-only">{result.label}</span></span>}
  </span>
}

function RoundCell({ round, fieldSize, images, isCurrent, isAffected, onOpen }) {
  const { side, column, row, span } = roundCell(round, fieldSize)
  const form = advancingForm(round)
  const change = round.evolution || round.merge
  const name = roundName(round, fieldSize)
  const body = <>
    <span className="tree-round">
      {name}
      {isCurrent && <strong>Now playing</strong>}
      {isAffected && <strong data-tone="warning">Needs repair</strong>}
      {round.isRevision && <em>Host revision</em>}
    </span>
    {round.entrants.map((entrant, i) => <Entrant key={i} entrant={entrant} round={round} image={images[entrant.combatantId]} />)}
    {change && form && <span className="tree-change">↳ {form.name}</span>}
  </>
  const canOpen = onOpen && round.combatants?.length > 0 && round.status !== 'waiting'
  return <li className="tree-cell" data-side={side} data-first={round.stage === 0}
    style={{ '--column': column, '--row': row, '--span': span }}>
    {canOpen
      ? <button type="button" className="tree-card" data-current={isCurrent} data-affected={isAffected} aria-label={'Open ' + name} onClick={() => onOpen(round)}>{body}</button>
      : <div className="tree-card" data-current={isCurrent} data-affected={isAffected}>{body}</div>}
  </li>
}

// The whole bracket. Document order is play order at every width. Wide enough, the
// same list is placed as two sides that converge on the final.
//   onOpen       (round) => void, for rounds the table has seen
//   affectedIds  rounds a correction still has to repair
export default function BracketTree({ rounds, fieldSize, currentRoundId, affectedIds = [], onOpen, label = 'Bracket' }) {
  const stages = stagesOf(rounds, fieldSize)
  const known = [...new Set(rounds.flatMap(round => round.entrants.map(e => e.combatantId)).filter(Boolean))]
  const found = usePortraits(known)
  const images = Object.fromEntries(known.map((id, i) => [id, found[i]]))

  return <div className="tree-frame" data-size={fieldSize}>
    <section className="tree" aria-label={label} style={{ '--columns': 2 * stages.length - 1, '--rows': fieldSize / 4 }}>
      {stages.map(stage => {
        const isFinal = stage.index === stages.length - 1
        return <div className="tree-stage" key={stage.index}>
          <h3 style={{ '--column': stage.index + 1 }}>{stage.name}</h3>
          {!isFinal && <span className="tree-mirror" aria-hidden="true" style={{ '--column': 2 * stages.length - 1 - stage.index }}>{stage.name}</span>}
          <ol>{stage.rounds.map(round => <RoundCell key={round.id} round={round} fieldSize={fieldSize} images={images}
            isCurrent={round.id === currentRoundId} isAffected={affectedIds.includes(round.id)} onOpen={onOpen} />)}</ol>
        </div>
      })}
    </section>
  </div>
}
