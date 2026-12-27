import EditPortrait from '../components/EditPortrait.jsx'
import { useEffect, useState } from 'react'
import { useUnsavedWork } from '../navigation.js'
import { Button, Confirm, Problem } from './Bits.jsx'
import { Sheet } from './Sheets.jsx'
import { useActions } from './useActions.js'

// Change a bio while its round is being played. If the table moves on, the words stay
// here to copy, and the server refuses to save them over anything newer.
export default function EditBio({ view, act, combatantId, roundId, isCovered, playerId, onDraw, onClose }) {
  const { run, busy, problem } = useActions(act)
  const round = view.rounds.find(r => r.id === roundId)
  const combatant = round?.combatants.find(c => c.id === combatantId)
  // What this player may change, and for the owner, the original as it stands now.
  const own = round?.status === 'live' && round.number === view.currentRound && view.you.bios?.[combatantId]
  const reach = own?.reach
  const [start] = useState(combatant?.bio || '')
  const [startVersion] = useState(own?.version)
  const [bio, setBio] = useState(start)
  const [isSaved, setIsSaved] = useState(false)
  useUnsavedWork(!isSaved && bio !== start, isCovered ? 'covered' : 'sheet')
  useEffect(() => { if (isSaved) onClose() }, [isSaved]) // eslint-disable-line react-hooks/exhaustive-deps

  const isChanged = !isSaved && !busy && (combatant?.bio || '') !== start
  const isOriginalChanged = !isSaved && !busy && Boolean(own) && own.version !== startVersion
  const isMissing = view.settings.biosRequired && !bio.trim()
  const isBlocked = Boolean(busy) || !reach || isChanged || isOriginalChanged || isMissing || bio.trim() === start
  async function save(confirmed) {
    if (await run('edit_bio', { roundId, combatantId, bio: bio.trim(), from: start, ...(reach === 'original' && { originalVersion: startVersion }), ...(confirmed && { confirmed }) })) setIsSaved(true)
  }

  return <Sheet label={combatant ? 'Edit the bio of ' + combatant.name : 'Edit a bio'} onClose={onClose}>
    {combatant && <EditPortrait combatant={combatant} playerId={playerId} onDraw={onDraw} />}
    <label className="bk-field">Bio<textarea rows={5} maxLength={5000} value={bio} readOnly={Boolean(busy)} onChange={event => setBio(event.target.value)} /></label>
    {!isSaved && !busy && !reach ? <p className="round-notice" data-tone="warning" role="status">This round is over, so the bio stands. Copy anything you want to keep.</p>
      : isChanged ? <p className="round-notice" data-tone="warning" role="status">Someone changed this bio while you were writing. Copy your words, then open it again.</p>
        : isOriginalChanged ? <p className="round-notice" data-tone="warning" role="status">Your original changed while you were writing. Copy your words, then open it again.</p>
        : <p className="bk-note">{reach === 'original' ? 'This updates your original and this bracket from here on.' : 'This changes the bio in this bracket only, from here on.'} Earlier rounds keep the words they were fought with.</p>}
    {reach === 'original' && !isOriginalChanged && own.bio !== start && <p className="bk-note">Your original now says something else, and saving replaces it: {own.bio ? '“' + own.bio + '”' : 'no bio.'}</p>}
    {isMissing && <p className="bk-note" role="status">This bracket needs a bio for every combatant.</p>}
    <Problem problem={problem} />
    <div className="bk-row">
      {own?.isPublished
        ? <Confirm kind="primary" label="Save bio" question="This combatant is published, so your edit will be public. Continue?" yes="Yes, save" no="Keep editing" disabled={isBlocked} onConfirm={() => save(true)} />
        : <Button kind="primary" disabled={isBlocked} onClick={() => save()}>{busy ? 'Saving…' : 'Save bio'}</Button>}
      <Button kind="quiet" disabled={Boolean(busy)} onClick={onClose}>Cancel</Button>
    </div>
  </Sheet>
}
