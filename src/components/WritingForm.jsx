import { useEffect, useState } from 'react'
import { arenaText } from '../gameLogic.js'
import { confirmLeave, useUnsavedWork } from '../navigation.js'
import { ActionButton } from './ConfirmPrompt.jsx'
import './ActionUI.css'

// Words in progress survive a reload or an evening away when draftKey is supplied.
const keyOf = id => 'eights_bracket_writing:' + id
function readKept(id) {
  if (!id) return null
  try { return JSON.parse(localStorage.getItem(keyOf(id))) } catch { return null }
}
export function forgetWriting(id) {
  if (!id) return
  try { localStorage.removeItem(keyOf(id)) } catch { /* ignore storage errors */ }
}

const COPY = {
  evolution: { title: c => 'How did ' + c.name + ' change?', name: 'New name', bio: 'Bio for the new form', hint: 'What happened to them? What did they become?', submit: 'Confirm evolution' },
  merge: { title: () => 'Name the merged combatant', name: 'Name', bio: 'Bio', hint: 'What did the combination produce?', submit: 'Confirm merge' },
  arena: { title: a => 'How did ' + a.name + ' change?', name: 'New name', bio: 'What is it like now?', hint: 'What did the fight leave behind?', submit: 'Confirm arena evolution' },
}

/**
 * Shared writing surface for evolutions, merges, and arena evolutions across
 * Classic and Brackets, for the host or whoever was asked.
 *   kind           'evolution' | 'merge' | 'arena'
 *   draftKey       optional localStorage key to preserve in-progress text
 *   from           what is changing. For a merge, every parent
 *   showTableNote  include optional Table note field (Classic merge)
 *   onSubmit       (text) => Promise/boolean; clears draftKey when truthy
 *   onCancel       hands it back or closes it
 */
export default function WritingForm({
  kind,
  draftKey,
  from,
  problem,
  error,
  errorField = 'form',
  busy,
  submitLabel,
  cancelLabel = 'Never mind',
  showTableNote = false,
  extraAction = null,
  onBack = null,
  autoFocus = false,
  panelClassName = 'ui-panel',
  fieldClassName = 'ui-field',
  rowClassName = 'ui-row',
  noteClassName = 'ui-note',
  buttonClassName = 'ui-button',
  onSubmit,
  onCancel,
}) {
  const copy = COPY[kind]
  const source = Array.isArray(from) ? from[0] : from
  const blank = kind === 'merge' ? { name: '', bio: '', ...(showTableNote ? { note: '' } : {}) }
    : kind === 'arena' ? { name: source.name, bio: arenaText(source).description, houseRules: arenaText(source).houseRules }
      : { name: source.name, bio: source.bio || '' }
  const [start] = useState(() => readKept(draftKey) || blank)
  const [text, setText] = useState(start)
  const normalize = obj => Object.fromEntries(Object.entries(obj).map(([key, value]) => [key, value.trim()]))
  const isDirty = JSON.stringify(normalize(text)) !== JSON.stringify(normalize(blank))
  useUnsavedWork(isDirty)
  useEffect(() => {
    if (!draftKey) return
    if (isDirty) {
      try { localStorage.setItem(keyOf(draftKey), JSON.stringify(text)) } catch { /* ignore storage errors */ }
    } else forgetWriting(draftKey)
  }, [draftKey, isDirty, text])
  const set = change => setText({ ...text, ...change })

  async function submit() {
    const trimmed = Object.fromEntries(Object.entries(text).map(([key, value]) => [key, value.trim()]))
    if (await onSubmit(trimmed)) forgetWriting(draftKey)
  }
  async function back() {
    if (isDirty && !confirmLeave()) return
    forgetWriting(draftKey)
    await onBack()
  }
  async function cancel() {
    if (isDirty && !confirmLeave()) return
    forgetWriting(draftKey)
    await onCancel()
  }

  return <section className={panelClassName} aria-label={copy.title(source)}>
    <h3>{copy.title(source)}</h3>
    {kind === 'merge' && from.map(parent => <details key={parent.id}><summary>{parent.name}</summary><p className={noteClassName}>{parent.bio || 'No bio.'}</p></details>)}
    <label className={fieldClassName}>{copy.name}<input value={text.name} onChange={event => set({ name: event.target.value })} placeholder={kind === 'merge' ? 'What are they called now?' : source.name} autoFocus={autoFocus} aria-invalid={Boolean(error && errorField === 'name') || undefined} /></label>
    {error && <p className="ui-error" role="alert">{error}</p>}
    <label className={fieldClassName}>{copy.bio}<textarea rows={4} value={text.bio} onChange={event => set({ bio: event.target.value })} placeholder={copy.hint} /></label>
    {kind === 'arena' && <label className={fieldClassName}>House rules (optional)<textarea rows={2} value={text.houseRules} onChange={event => set({ houseRules: event.target.value })} placeholder="Any rule changes for this form?" /></label>}
    {kind === 'merge' && showTableNote && <label className={fieldClassName}>Table note (optional)<textarea rows={2} value={text.note} onChange={event => set({ note: event.target.value })} placeholder="What was the table's reaction?" /></label>}
    {problem && <div className="round-notice" data-tone="danger" role="alert"><p>{problem.text}</p></div>}
    {extraAction}
    <div className={rowClassName}>
      <ActionButton className={buttonClassName} kind="primary" disabled={!text.name.trim() || (kind === 'arena' && !isDirty) || Boolean(busy)} onClick={submit}>{busy ? 'Saving…' : submitLabel || copy.submit}</ActionButton>
      {onBack && <ActionButton className={buttonClassName} kind="quiet" disabled={Boolean(busy)} onClick={back}>Back</ActionButton>}
      <ActionButton className={buttonClassName} kind="quiet" disabled={Boolean(busy)} onClick={cancel}>{cancelLabel}</ActionButton>
    </div>
  </section>
}
