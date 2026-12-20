import { useState } from 'react'
import { tab } from '../styles.js'
import { EntryCard } from './Assignment.jsx'
import { Button, Problem, count, nameOf } from './Bits.jsx'
import { useActions } from './useActions.js'

function ReviewCard({ item, view, run, busy }) {
  const [isVetoing, setIsVetoing] = useState(false)
  const [note, setNote] = useState('')
  const { entry, kind, slotId } = item
  const by = nameOf(view, item.submittedBy)
  async function veto(action) {
    if (await run(action, { slotId, note: note.trim() })) { setIsVetoing(false); setNote('') }
  }
  return <li className="bk-panel" data-tone={item.approved ? 'success' : undefined} aria-label={entry.name}>
    <EntryCard kind={kind} entry={entry}>
      <p className="bk-note">Submitted by {by}{entry.ownerId && entry.ownerId !== item.submittedBy && ' · made by ' + entry.ownerName}{entry.isExisting && ' · old favorite'}</p>
    </EntryCard>
    {isVetoing ? <div className="bk-stack" style={{ gap: 8 }}>
      <label className="bk-field">Reason (optional)<input value={note} onChange={event => setNote(event.target.value)} placeholder="Too close to another one" autoFocus /></label>
      <p className="bk-note">Only {by} sees this. The creation goes back to its maker’s Stash.</p>
      <div className="bk-row">
        <Button kind="danger" disabled={busy} onClick={() => veto('veto_slot')}>Ask {by} for another</Button>
        <Button disabled={busy} onClick={() => veto('block_slot')}>Put the slot on the Block</Button>
        <Button kind="quiet" onClick={() => setIsVetoing(false)}>Keep it</Button>
      </div>
    </div> : <div className="bk-row">
      {item.approved ? <span className="bk-status" data-tone="success">✓ Approved</span>
        : <button type="button" className="round-button" aria-label={'Approve ' + entry.name} disabled={busy} onClick={() => run('approve_slot', { slotId })}>Approve</button>}
      <button type="button" className="round-button" aria-label={'Veto ' + entry.name} disabled={busy} onClick={() => setIsVetoing(true)}>Veto…</button>
    </div>}
  </li>
}

// The host's private look at the whole field, side by side for comparison.
export default function HostReview({ view, act }) {
  const { run, busy, problem, dismiss } = useActions(act)
  const [shown, setShown] = useState('combatant')
  const items = view.draft.review.filter(item => item.entry)
  const ofKind = kind => items.filter(item => item.kind === kind)
  const waiting = items.filter(item => !item.approved)
  return <section className="bk-stack" aria-label="Review the field">
    <p className="bk-note">Only you can see this. Open it where nobody is looking over your shoulder. Your veto is final and affects this bracket only.</p>
    <div className="bk-head">
      <div className="bk-row">
        {[['combatant', 'Combatants'], ['arena', 'Arenas']].map(([kind, label]) => ofKind(kind).length + (kind === 'combatant' ? 1 : 0) > 0 &&
          <button key={kind} type="button" style={tab(shown === kind)} aria-pressed={shown === kind} onClick={() => setShown(kind)}>{label} ({ofKind(kind).length})</button>)}
      </div>
      {waiting.length > 0 && <Button disabled={Boolean(busy)} onClick={() => run('approve_all')}>Approve all {waiting.length}</Button>}
    </div>
    <Problem problem={problem} onDismiss={dismiss} />
    {ofKind(shown).length === 0 ? <p className="round-hint">Nothing submitted yet.</p>
      : <ul className="bk-field-grid">{ofKind(shown).map(item => <ReviewCard key={item.slotId + item.entry.id} item={item} view={view} run={run} busy={Boolean(busy)} />)}</ul>}
    <p className="bk-note" role="status">{count(items.length, 'submission')} of {view.draft.total} in, {items.length - waiting.length} approved.</p>
  </section>
}
