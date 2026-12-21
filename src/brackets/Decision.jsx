import { useState } from 'react'
import { confirmLeave } from '../navigation.js'
import { Button, Problem, nameOf } from './Bits.jsx'
import { bracketVoting, isFinal, leaders } from './bracketLayout.js'
import Writing, { forgetWriting } from './Writing.jsx'

// People who could write a new form. A maker the table may not know yet is offered as
// the maker, without a name.
function writers(view, combatants) {
  const makers = combatants.map(c => c.ownerId)
  const hidden = combatants.filter(c => !c.ownerId)
  const people = view.players.filter(p => !p.isBot && !p.left && p.id !== view.you.id)
  return [
    ...hidden.map(c => ({ key: 'of:' + c.id, label: 'Whoever made ' + c.name, payload: { writerOf: c.id } })),
    ...people.sort((a, b) => makers.includes(b.id) - makers.includes(a.id))
      .map(p => ({ key: p.id, label: p.name + (makers.includes(p.id) ? ' (made ' + combatants.find(c => c.ownerId === p.id).name + ')' : ''), payload: { writerId: p.id } })),
  ]
}

// Who should write it: the host now, or someone else in their own time.
export function ChooseWriter({ view, combatants = [], question, busy, onSelf, onAsk, onBack }) {
  const options = writers(view, combatants)
  const [picked, setPicked] = useState(options[0]?.key || '')
  return <section className="bk-panel" aria-label={question}>
    <h3>{question}</h3>
    <Button kind="primary" onClick={onSelf}>I’ll write it</Button>
    {options.length > 0 && <div className="bk-row bk-ask">
      <label className="bk-field">Or ask<select value={picked} onChange={event => setPicked(event.target.value)}>{options.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}</select></label>
      <Button disabled={busy} onClick={() => onAsk(options.find(o => o.key === picked).payload)}>Ask them</Button>
    </div>}
    <div className="bk-row"><Button kind="quiet" onClick={onBack}>Back</Button></div>
  </section>
}

/**
 * How one round ends. The table has voted, the host decides.
 *   send    (action, payload) => Promise, truthy once saved
 *   mode    'play' ends a live round. 'revise' records a corrected one, without asking anyone else
 */
export default function Decision({ view, round, send, busy, problem, mode = 'play' }) {
  const [step, setStep] = useState(null) // null | { kind: 'win' | 'evolve' | 'write' | 'merge' | 'mergeWriter' | 'mergeWrite', ... }
  const { allowEvolutions, allowMerges, fieldSize, } = view.settings
  const { combatants } = round
  const isRevision = mode === 'revise'
  const { votes } = bracketVoting(round, view.players)
  const ahead = leaders(votes)
  const isTied = ahead.length > 1
  const canDraw = isFinal(round, fieldSize)
  const ending = payload => send(isRevision ? 'revise_round' : 'resolve', { roundId: round.id, ...payload })
  const ordered = [...combatants].sort((a, b) => (votes[b.id] || 0) - (votes[a.id] || 0))
  const id = kind => [view.id, round.id, round.voteNumber, mode, kind].join(':')
  const back = to => () => setStep(to)

  if (step?.kind === 'win') return <section className="bk-panel" aria-label="Confirm the winner">
    <h3>{step.winner.name} wins</h3>
    <div className="bk-row">
      <Button kind="primary" disabled={Boolean(busy)} onClick={() => ending({ winnerId: step.winner.id })}>{busy ? 'Saving…' : canDraw ? 'Keep them as they are' : 'Advance unchanged'}</Button>
      {allowEvolutions && <Button disabled={Boolean(busy)} onClick={back({ ...step, kind: isRevision ? 'write' : 'evolve' })}>Evolve {step.winner.name}…</Button>}
      <Button kind="quiet" onClick={back(null)}>Back</Button>
    </div>
    <Problem problem={problem} />
  </section>

  if (step?.kind === 'evolve') return <><ChooseWriter view={view} combatants={[step.winner]} question={'Who writes what ' + step.winner.name + ' became?'} busy={Boolean(busy)}
    onSelf={back({ ...step, kind: 'write' })} onBack={back({ ...step, kind: 'win' })}
    onAsk={writer => send('request_evolution', { roundId: round.id, winnerId: step.winner.id, ...writer })} /><Problem problem={problem} /></>

  if (step?.kind === 'write') return <Writing key={step.winner.id} kind="evolution" id={id('evolution' + step.winner.id)} from={step.winner} problem={problem} busy={busy} cancelLabel="Back"
    onSubmit={evolution => ending({ winnerId: step.winner.id, evolution })} onCancel={back({ ...step, kind: 'win' })} />

  if (step?.kind === 'merge') return <section className="bk-panel" aria-label="Merge them">
    <h3>Who keeps the merged form?</h3>
    <p className="bk-note">Both go down as its parents and both get the round. The new form belongs to one of their makers.</p>
    <div className="bk-row">{combatants.map(c => <Button key={c.id} onClick={back({ kind: isRevision ? 'mergeWrite' : 'mergeWriter', primary: c })}>{c.ownerName || 'The maker of ' + c.name}{c.ownerName && <small> · {c.name}</small>}</Button>)}
      <Button kind="quiet" onClick={back(null)}>Back</Button></div>
  </section>

  const primary = step?.primary
  if (step?.kind === 'mergeWriter') return <><ChooseWriter view={view} combatants={[primary, ...combatants.filter(c => c !== primary)]} question="Who writes the merged form?" busy={Boolean(busy)}
    onSelf={back({ kind: 'mergeWrite', primary })} onBack={back({ kind: 'merge' })}
    onAsk={writer => send('request_merge', { roundId: round.id, primaryId: primary.id, ...writer })} /><Problem problem={problem} /></>

  if (step?.kind === 'mergeWrite') return <Writing kind="merge" id={id('merge')} from={combatants} problem={problem} busy={busy} cancelLabel="Back"
    onSubmit={text => ending({ merge: { primaryId: primary.id, ...text } })} onCancel={back({ kind: 'merge' })} />

  return <section className="bk-stack" aria-label={isRevision ? 'Record the corrected result' : 'Decide the round'} style={{ gap: 12 }}>
    {!isRevision && isTied && <p role="status">The vote is tied. Call another vote, choose a winner{allowMerges && ' or merge them'}{canDraw && ', or let them share it'}.</p>}
    <div className="round-decide">
      {ordered.map(c => <button type="button" key={c.id} disabled={Boolean(busy)} onClick={back({ kind: 'win', winner: c })}>{c.name} wins{votes[c.id] > 0 && ' · ' + votes[c.id] + (votes[c.id] === 1 ? ' vote' : ' votes')}</button>)}
    </div>
    <div className="bk-row bk-center">
      {allowMerges && <Button disabled={Boolean(busy)} onClick={back({ kind: 'merge' })}>Draw and merge…</Button>}
      {canDraw && <Button disabled={Boolean(busy)} onClick={back({ kind: 'draw' })}>Draw…</Button>}
      {!isRevision && <Button disabled={Boolean(busy)} onClick={() => send('call_vote', { roundId: round.id })}>Call another vote</Button>}
    </div>
    {step?.kind === 'draw' && <div className="bk-panel" role="group" aria-label="Confirm the draw"><p><strong>End the bracket as a draw?</strong></p><p className="bk-note">Both finalists become co-champions. Nobody is runner-up.</p>
      <div className="bk-row"><Button kind="primary" disabled={Boolean(busy)} onClick={() => ending({ draw: true })}>Call it a draw</Button><Button kind="quiet" onClick={back(null)}>Back</Button></div></div>}
    <Problem problem={problem} />
  </section>
}

const KINDS = {
  evolution: { key: 'evolutionPending', write: 'write_evolution', what: (round, pending) => 'what ' + (round.combatants.find(c => c.id === pending.winnerId)?.name || 'the winner') + ' became' },
  merge: { key: 'mergePending', write: 'write_merge', what: () => 'the merged form' },
  arena: { key: 'arenaEvolutionPending', write: 'write_arena_evolution', what: round => 'what ' + (round.arena?.name || 'the arena') + ' became' },
}

// A request someone else is writing. The host can always take it back and the writer
// can always pass it back, and either leaves the round as it was.
export function Pending({ view, round, send, busy, problem }) {
  return Object.entries(KINDS).map(([kind, { key, write, what }]) => {
    const pending = round[key]
    if (!pending) return null
    const isMine = view.you.writing?.some(w => w.kind === kind && w.roundId === round.id)
    const from = { evolution: round.combatants.find(c => c.id === pending.winnerId), merge: round.combatants, arena: round.arena }[kind]
    const id = [view.id, round.id, kind].join(':')
    if (isMine && from) return <Writing key={kind} kind={kind} id={id} from={from} problem={problem} busy={busy} cancelLabel="Pass it back"
      onSubmit={text => send(write, { roundId: round.id, ...text })} onCancel={() => send('decline_writing', { roundId: round.id, kind })} />
    const writer = pending.writerId && nameOf(view, pending.writerId)
    return <div key={kind} className="bk-panel" role="status">
      <p>{writer || 'Its maker'} is writing {what(round, pending)}.</p>
      {view.you.canHost && <div className="bk-row"><Button disabled={Boolean(busy)} onClick={() => { if (confirmLeave()) { forgetWriting(id); send('take_back', { roundId: round.id, kind }) } }}>Take it back</Button></div>}
      <Problem problem={problem} />
    </div>
  })
}
export const hasPendingResult = round => Boolean(round.evolutionPending || round.mergePending)
