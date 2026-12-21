import { useEffect, useState } from 'react'
import { confirmLeave, useUnsavedWork } from '../navigation.js'
import { arenaText } from './Assignment.jsx'
import { Button, Problem } from './Bits.jsx'

// Words in progress survive a reload or an evening away. They stay on this device.
const keyOf = id => 'eights_bracket_writing:' + id
function readKept(id) {
  try { return JSON.parse(localStorage.getItem(keyOf(id))) } catch { return null }
}
export const forgetWriting = id => localStorage.removeItem(keyOf(id))

const COPY = {
  evolution: { title: c => 'How did ' + c.name + ' change?', name: 'New name', bio: 'Bio for the new form', hint: 'What happened to them? What did they become?', submit: 'Confirm evolution' },
  merge: { title: () => 'Name the merged combatant', name: 'Name', bio: 'Bio', hint: 'What did the combination produce?', submit: 'Confirm merge' },
  arena: { title: a => 'How did ' + a.name + ' change?', name: 'New name', bio: 'What is it like now?', hint: 'What did the fight leave behind?', submit: 'Confirm arena evolution' },
}

/**
 * One writing surface for every new form, for the host or whoever was asked.
 *   kind      'evolution' | 'merge' | 'arena'
 *   id        keeps the words of this round and kind together
 *   from      what is changing. For a merge, every parent
 *   onSubmit  (text) => Promise of something truthy once it is saved
 *   onCancel  hands it back or closes it
 */
export default function Writing({ kind, id, from, problem, busy, submitLabel, cancelLabel = 'Cancel', onSubmit, onCancel }) {
  const copy = COPY[kind]
  const source = Array.isArray(from) ? from[0] : from
  const blank = kind === 'merge' ? { name: '', bio: '' }
    : kind === 'arena' ? { name: source.name, bio: arenaText(source).description, houseRules: arenaText(source).houseRules }
      : { name: source.name, bio: source.bio || '' }
  const [start] = useState(() => readKept(id) || blank)
  const [text, setText] = useState(start)
  const isDirty = JSON.stringify(text) !== JSON.stringify(blank)
  useUnsavedWork(isDirty)
  useEffect(() => {
    if (isDirty) localStorage.setItem(keyOf(id), JSON.stringify(text))
    else forgetWriting(id)
  }, [id, isDirty, text])
  const set = change => setText({ ...text, ...change })

  async function submit() {
    const trimmed = Object.fromEntries(Object.entries(text).map(([key, value]) => [key, value.trim()]))
    if (await onSubmit(trimmed)) forgetWriting(id)
  }
  async function cancel() {
    if (isDirty && !confirmLeave()) return
    forgetWriting(id)
    await onCancel()
  }

  return <section className="bk-panel bk-writing" aria-label={copy.title(source)}>
    <h3>{copy.title(source)}</h3>
    {kind === 'merge' && from.map(parent => <details key={parent.id}><summary>{parent.name}</summary><p className="bk-note">{parent.bio || 'No bio.'}</p></details>)}
    <label className="bk-field">{copy.name}<input value={text.name} onChange={event => set({ name: event.target.value })} placeholder={kind === 'merge' ? 'What are they called now?' : source.name} /></label>
    <label className="bk-field">{copy.bio}<textarea rows={4} value={text.bio} onChange={event => set({ bio: event.target.value })} placeholder={copy.hint} /></label>
    {kind === 'arena' && <label className="bk-field">House rules (optional)<textarea rows={2} value={text.houseRules} onChange={event => set({ houseRules: event.target.value })} /></label>}
    <Problem problem={problem} />
    <div className="bk-row">
      <Button kind="primary" disabled={!text.name.trim() || Boolean(busy)} onClick={submit}>{busy ? 'Saving…' : submitLabel || copy.submit}</Button>
      <Button kind="quiet" disabled={Boolean(busy)} onClick={cancel}>{cancelLabel}</Button>
    </div>
  </section>
}
