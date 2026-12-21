import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import DrawPortrait from '../components/DrawPortrait.jsx'
import FighterAutocomplete from '../components/FighterAutocomplete.jsx'
import LiveCombatantCard from '../components/LiveCombatantCard.jsx'
import PortraitEditor from '../components/PortraitSheet.jsx'
import { draftSlot, heldPortraits, useHeldPortraits } from '../heldPortraits.js'
import { useUnsavedWork } from '../navigation.js'
import { Button, Confirm, Problem } from './Bits.jsx'
import { useActions, useAutosave } from './useActions.js'

const BLANK = { name: '', bio: '', houseRules: '', sourceId: null }
const NO_RECENT = []
const STATUS = {
  submitted: ['Submitted', 'The host is looking it over. Nobody else can see it.'],
  approved: ['Approved', 'It is in the field. Keep it to yourself.'],
}

// An arena in either shape: a Workshop row or a saved entry.
export const arenaText = arena => ({ description: arena.description ?? arena.bio ?? '', houseRules: arena.houseRules ?? arena.rules ?? '' })

export function EntryCard({ kind, entry, children }) {
  if (kind === 'combatant') return <LiveCombatantCard combatant={entry}>{children}</LiveCombatantCard>
  const { description, houseRules } = arenaText(entry)
  return <div className="bk-arena">
    <strong>{entry.name}</strong>
    {description && <p>{description}</p>}
    {houseRules && <p><span>House rules.</span> {houseRules}</p>}
    {children}
  </div>
}

function SlotForm({ slot, title, view, act, api, playerId, holding, stash, register }) {
  const { run, busy, problem, dismiss } = useActions(act)
  const [work, setWork] = useState(() => ({ ...BLANK, ...slot.work }))
  const [source, setSource] = useState(() => slot.work?.sourceId ? { id: slot.work.sourceId, name: slot.work.name, bio: slot.work.bio, rules: slot.work.houseRules } : null)
  const isArena = slot.kind === 'arena'
  const { isDirty, status } = useAutosave(work, next => act('save_work', { slotId: slot.slotId, work: next, requestId: crypto.randomUUID() }), { enabled: !busy })
  const holdId = draftSlot(view.id, slot.slotId)
  const drawing = useHeldPortraits(playerId).find(holdId)
  useUnsavedWork(isDirty || drawing?.isStored === false)

  const needsBio = !isArena && view.settings.biosRequired && !work.bio?.trim()
  const ready = work.name.trim() && !needsBio
  const write = change => { dismiss(); setWork({ ...work, ...change }) }

  function choose(item) {
    if (drawing && !window.confirm('Use ' + item.name + ' here? The drawing in this slot will be discarded.')) return
    if (drawing) heldPortraits.release(playerId, holdId)
    const text = arenaText(item)
    dismiss()
    setSource(item)
    setWork({ name: item.name, bio: text.description, houseRules: text.houseRules, sourceId: item.id })
  }
  function startFresh() { dismiss(); setSource(null); setWork(BLANK) }
  async function passOff() {
    if (await run('pass_off', { slotId: slot.slotId })) heldPortraits.release(playerId, holdId)
  }
  const submit = useCallback(() => run('submit_slot', { slotId: slot.slotId, work: { ...work, name: work.name.trim(), bio: work.bio?.trim() || '', houseRules: work.houseRules?.trim() || '' } }), [run, slot.slotId, work])
  // Bulk and individual submission share validation, unsaved text and retry IDs.
  useLayoutEffect(() => {
    if (ready && !busy) return register(slot.slotId, submit)
  }, [register, slot.slotId, ready, busy, submit])
  const describe = useCallback(arena => [arena.owner_name, arenaText(arena).description.slice(0, 60)].filter(Boolean).join(' · ') || 'No description', [])

  return <>
    {slot.status === 'vetoed' && <div className="round-notice" data-tone="warning" role="status">
      <p>The host asked for something else here.{slot.vetoNote && <> “{slot.vetoNote}”</>} Your last one is safe in your Stash.</p>
    </div>}
    {source ? <>
      <EntryCard kind={slot.kind} entry={source} />
      <p className="bk-note">An old favorite keeps its name, history and owner.</p>
      <div className="bk-row"><button type="button" className="round-button" onClick={startFresh}>Choose something else</button></div>
    </> : <>
      <div className="bk-pick">
        <FighterAutocomplete label={title + ' name'} placeholder={isArena ? 'Name a place, or search old favorites' : 'Name someone, or search old favorites'}
          value={work.name} onChange={name => write({ name, sourceId: null })} onSelect={choose} playerId={playerId} stashedItems={stash}
          {...(isArena && { search: api.searchArenas, recent: NO_RECENT, describe })} />
      </div>
      {isArena ? <>
        <label className="bk-field">What is it like?<textarea rows={3} value={work.bio} onChange={event => write({ bio: event.target.value })} placeholder="Set the scene" /></label>
        <label className="bk-field">House rules (optional)<textarea rows={2} value={work.houseRules} onChange={event => write({ houseRules: event.target.value })} placeholder="No touching the floor" /></label>
      </> : <DrawPortrait held={drawing} name={work.name} size={72} label={'Draw portrait for ' + title.toLowerCase()}
        onDraw={() => holding.onHold(holdId)} onRemove={() => heldPortraits.release(playerId, holdId)} note="Only on this device until you submit.">
        <label className="bk-field bk-grow">{view.settings.biosRequired ? 'Bio' : 'Bio (optional)'}
          <textarea rows={3} value={work.bio} onChange={event => write({ bio: event.target.value })} placeholder="Why should anyone fear them?" /></label>
      </DrawPortrait>}
    </>}
    {!isArena && holding.heldSheet === holdId && <PortraitEditor name={work.name.trim()} playerId={playerId} onClose={holding.onCloseHeld}
      hold={{ id: holdId, base: null, drawing, onHold: next => heldPortraits.hold(playerId, holdId, { ...next, base: null }) }} />}

    {problem?.code === 'duplicate' ? <div className="round-notice" data-tone="warning" role="alert">
      <p><strong>{work.name}</strong> is already in this field. Choose someone else or write something new.</p>
    </div> : <Problem problem={problem} onDismiss={dismiss} />}
    {needsBio && work.name.trim() && <p className="bk-note">This table asks for a bio.</p>}
    <div className="bk-row">
      <Button kind="primary" disabled={!ready || Boolean(busy)} onClick={submit}>{busy === 'submit_slot' ? 'Submitting…' : 'Submit'}</Button>
      <Confirm kind="quiet" label="Pass off" question="Offer this assignment to the table?" yes="Put it on the Block" disabled={Boolean(busy)} onConfirm={passOff}>
        <p className="bk-note">Others see only that it is {isArena ? 'an arena' : 'a combatant'}. Your words stay with you and whoever takes it on starts fresh.</p>
      </Confirm>
      <span className="bk-note" role="status">{status === 'failed' ? 'Not saved yet. Keep this screen open.' : status === 'saving' ? 'Saving…' : status === 'saved' && !isDirty ? 'Saved privately ✓' : ''}</span>
    </div>
  </>
}

// One slot dealt to this player. Nothing here is visible to other players.
export default function Assignment({ slot, view, act, api, playerId, holding, stash, onDraw, register }) {
  const { run, busy, problem, dismiss } = useActions(act)
  const { entry } = slot
  const title = (slot.kind === 'arena' ? 'Arena ' : 'Combatant ') + slot.number
  const holdId = draftSlot(view.id, slot.slotId)
  const isOwn = entry?.ownerId === playerId

  // Follows the saved slot, so a drawing also arrives when the reply to a submit was lost.
  useEffect(() => {
    if (!entry || slot.kind !== 'combatant') return
    heldPortraits.ready(playerId).then(() => isOwn ? heldPortraits.attach(playerId, holdId, { id: entry.id, name: entry.name }) : heldPortraits.release(playerId, holdId))
  }, [entry?.id, isOwn, holdId, playerId]) // eslint-disable-line react-hooks/exhaustive-deps

  const isDone = slot.status === 'submitted' || slot.status === 'approved'
  const [label, hint] = STATUS[slot.status] || []
  return <section className="bk-panel bk-slot" aria-label={title} data-status={slot.status}>
    <header className="bk-head"><h3>{title}</h3>{label && <span className="bk-status" data-tone={slot.status === 'approved' ? 'success' : undefined}>{label}</span>}</header>
    {isDone && entry ? <>
      <EntryCard kind={slot.kind} entry={entry} />
      <p className="bk-note">{hint}</p>
      <Problem problem={problem} onDismiss={dismiss} />
      <div className="bk-row">
        {slot.kind === 'combatant' && isOwn && <button type="button" className="round-button" aria-label={'Draw ' + entry.name} onClick={() => onDraw(entry)}>✏️ Draw</button>}
        {slot.status === 'submitted' && <button type="button" className="round-button" disabled={Boolean(busy)} onClick={() => run('reopen_slot', { slotId: slot.slotId })}>Change it</button>}
      </div>
    </> : <SlotForm key={slot.slotId + slot.status} {...{ slot, title, view, act, api, playerId, holding, stash, register }} />}
  </section>
}
