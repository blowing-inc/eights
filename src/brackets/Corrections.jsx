import { useState } from 'react'
import { useUnsavedWork } from '../navigation.js'
import { arenaText } from './Assignment.jsx'
import { Button, Problem, count } from './Bits.jsx'
import { Choices } from './BracketsSettings.jsx'
import { advancingForm, isFinal, isResolved, roundName } from './bracketLayout.js'
import { Sheet } from './Sheets.jsx'
import { useActions } from './useActions.js'
import { roundOutcome } from '../narrative.js'

const AWARDS = { memorable_combatant: 'Most memorable combatant', memorable_round: 'Most memorable round', favorite_arena: 'Favorite arena' }
const REASONS = { entrants: 'different opponents', arena: 'its arena changed', result: 'this result changes' }

// What can be put right in one finished round.
function optionsFor(round, settings) {
  const { allowMerges, allowEvolutions, fieldSize } = settings
  return [
    ...round.combatants.filter(c => c.id !== round.winner?.id).map(c => ['win:' + c.id, c.name + ' won', 'Advances unchanged.']),
    round.winner && round.evolution && ['win:' + round.winner.id, round.winner.name + ' won without changing', 'Removes ' + round.evolution.toName + ' from the bracket.'],
    round.winner && allowEvolutions && ['evolution', round.evolution ? 'Reword ' + round.evolution.toName : round.winner.name + ' evolved', 'Same winner, with the new form as you write it.'],
    allowMerges && ['merge', round.merge ? 'Reword ' + round.merge.toName : 'They merged', 'Both go through as one new form.'],
    isFinal(round, fieldSize) && (!round.draw || round.merge) && ['draw', 'It was a draw', 'Both finalists share the championship.'],
    ...round.combatants.map(c => ['rename:' + c.id, 'Fix the name or bio of ' + c.name, 'A spelling correction. The matchup stands.']),
    round.arena && ['arena', 'Fix the text of ' + round.arena.name, 'A spelling correction. The matchup stands.'],
  ].filter(Boolean)
}

function startingText(round, kind, id) {
  if (kind === 'rename') { const { name, bio = '' } = round.combatants.find(c => c.id === id); return { name, bio } }
  if (kind === 'arena') { const text = arenaText(round.arena); return { name: round.arena.name, bio: text.description, houseRules: text.houseRules } }
  if (kind === 'evolution') return { name: round.evolution?.toName || round.winner.name, bio: round.evolution?.toBio || round.winner.bio || '' }
  if (kind === 'merge') return { name: round.merge?.toName || '', bio: round.merge?.toBio || '', primaryId: round.combatants[0].id }
  return null
}

function changeFrom(choice, text) {
  const [kind, id] = choice.split(':')
  if (kind === 'win') return { winnerId: id }
  if (kind === 'draw') return { draw: true }
  if (kind === 'rename') return { rename: { combatantId: id, ...text } }
  return { [kind]: text }
}

const nameList = (view, ids) => ids.map(id => roundName(view.rounds.find(r => r.id === id), view.settings.fieldSize)).join(', ')

function Preview({ view, preview, busy, onApply, onBack, problem }) {
  const [path, setPath] = useState('revise')
  const { affected, kept = [], awards = [], spelling } = preview
  const later = affected.filter(a => a.reason !== 'result')
  return <div className="bk-stack">
    <h3>Before you confirm</h3>
    {later.length ? <section className="bk-panel" data-tone="warning" aria-label="Rounds to repair">
      <p><strong>{count(later.length, 'later round')} {later.length === 1 ? 'depends' : 'depend'} on this</strong></p>
      <ul className="bk-list">{later.map(({ roundId, reason }) => <li key={roundId}>{nameList(view, [roundId])} <span className="bk-note">({REASONS[reason] || reason})</span></li>)}</ul>
      <p className="bk-note">Their old results, votes and discussion are kept separately and stop counting.</p>
    </section> : <p>{spelling ? 'Only the wording changes. Every result stands.' : 'No later round depends on this.'}</p>}
    {kept.length > 0 && <p className="bk-note">Untouched: {nameList(view, kept)}.</p>}
    {awards.length > 0 && <p className="bk-note">Check again before publishing: {awards.map(type => AWARDS[type] || type).join(', ')}.</p>}
    {later.length > 0 && <Choices label="How do you want to repair them?" name="repair-path" value={path} onChange={setPath} options={[
      ['revise', 'Revise results', 'You record who won and what they became, without gathering the table again.'],
      ['replay', 'Replay rounds', 'Each matchup opens again in order, for fresh discussion and votes.'],
    ]} />}
    <Problem problem={problem} />
    <div className="bk-row">
      <Button kind="primary" disabled={Boolean(busy)} onClick={() => onApply(path)}>{busy ? 'Saving…' : later.length ? path === 'revise' ? 'Correct and revise' : 'Correct and replay' : 'Make the correction'}</Button>
      <Button kind="quiet" disabled={Boolean(busy)} onClick={onBack}>Back</Button>
    </div>
  </div>
}

// Nothing changes until the host has seen what depends on it. Closing at any step
// leaves the bracket exactly as it was.
export default function Corrections({ view, act, roundId, onClose }) {
  const { run, busy, problem, dismiss } = useActions(act)
  const rounds = view.rounds.filter(r => isResolved(r) && r.status !== 'affected')
  const [picked, setPicked] = useState(roundId && rounds.some(r => r.id === roundId) ? roundId : null)
  const [choice, setChoice] = useState(null)
  const [text, setText] = useState(null)
  const [preview, setPreview] = useState(null)
  useUnsavedWork(Boolean(text) && !preview?.isApplied, 'sheet')
  const round = rounds.find(r => r.id === picked)
  const { fieldSize } = view.settings

  function choose(next) {
    const [kind, id] = next.split(':')
    dismiss()
    setChoice(next)
    setText(startingText(round, kind, id))
  }
  const change = choice && changeFrom(choice, text)
  async function look() {
    const found = await run('preview_correction', { roundId: round.id, change })
    if (found) setPreview(found)
  }
  async function apply(path) {
    const saved = await run('apply_correction', { roundId: round.id, change, previewToken: preview.previewToken, path })
    if (saved) { setPreview({ ...preview, isApplied: true }); setText(null); onClose() }
    else setPreview(current => current)
  }
  const isStale = problem?.code === 'stale'
  const set = values => setText({ ...text, ...values })

  return <Sheet label="Correct an earlier round" onClose={onClose}>
    {!round ? <>
      <p className="bk-note">Choose the round that needs putting right. You will see everything that depends on it first.</p>
      <ul className="bk-people">{[...rounds].reverse().map(r => <li key={r.id}>
        <span className="bk-person"><strong>{roundName(r, fieldSize)}</strong><br /><small>{roundOutcome(r).title}</small></span>
        <button type="button" className="round-button" aria-label={'Correct ' + roundName(r, fieldSize)} onClick={() => setPicked(r.id)}>Correct</button>
      </li>)}</ul>
    </> : preview && !isStale ? <Preview {...{ view, preview, busy, problem }} onApply={apply} onBack={() => { dismiss(); setPreview(null) }} /> : <div className="bk-stack">
      <div><h3>{roundName(round, fieldSize)}</h3><p className="bk-note">On record: {roundOutcome(round).title}{advancingForm(round) && !round.evolution && !round.merge ? '.' : ''}</p></div>
      {isStale && <p role="alert" className="bk-error">The bracket moved on while you were looking. Check the consequences again.</p>}
      <Choices label="What should it say?" name="correction" value={choice} onChange={choose} options={optionsFor(round, view.settings)} />
      {text && <div className="bk-panel">
        {text.primaryId && <label className="bk-field">Who keeps the merged form?<select value={text.primaryId} onChange={event => set({ primaryId: event.target.value })}>
          {round.combatants.map(c => <option key={c.id} value={c.id}>{c.ownerName ? c.ownerName + ' (' + c.name + ')' : 'The maker of ' + c.name}</option>)}</select></label>}
        <label className="bk-field">Name<input value={text.name} onChange={event => set({ name: event.target.value })} /></label>
        <label className="bk-field">{choice === 'arena' ? 'Description' : 'Bio'}<textarea rows={3} value={text.bio} onChange={event => set({ bio: event.target.value })} /></label>
        {'houseRules' in text && <label className="bk-field">House rules<textarea rows={2} value={text.houseRules} onChange={event => set({ houseRules: event.target.value })} /></label>}
      </div>}
      {!isStale && <Problem problem={problem} onDismiss={dismiss} />}
      <div className="bk-row">
        <Button kind="primary" disabled={!choice || Boolean(busy) || (text && !text.name.trim())} onClick={look}>{busy ? 'Checking…' : 'See what changes'}</Button>
        <Button kind="quiet" onClick={() => { setPicked(null); setChoice(null); setText(null); dismiss() }}>Another round</Button>
      </div>
    </div>}
  </Sheet>
}
