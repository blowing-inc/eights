import { useEffect, useState } from 'react'
import { useUnsavedWork } from '../navigation.js'
import { Button, Problem } from './Bits.jsx'
import { Sheet } from './Sheets.jsx'
import { useActions } from './useActions.js'

// Change a bio while its round is being played. If the table moves on, the words stay
// here to copy, and the server refuses to save them over anything newer.
export default function EditBio({ view, act, combatantId, roundId, onClose }) {
  const { run, busy, problem } = useActions(act)
  const round = view.rounds.find(r => r.id === roundId)
  const combatant = round?.combatants.find(c => c.id === combatantId)
  const reach = round?.status === 'live' && round.number === view.currentRound && view.you.bios?.[combatantId]
  const [start] = useState(combatant?.bio || '')
  const [bio, setBio] = useState(start)
  const [isSaved, setIsSaved] = useState(false)
  useUnsavedWork(!isSaved && bio !== start, 'sheet')
  useEffect(() => { if (isSaved) onClose() }, [isSaved]) // eslint-disable-line react-hooks/exhaustive-deps

  const isChanged = !isSaved && !busy && (combatant?.bio || '') !== start
  const isMissing = view.settings.biosRequired && !bio.trim()
  async function save() {
    if (await run('edit_bio', { roundId, combatantId, bio: bio.trim(), from: start })) setIsSaved(true)
  }

  return <Sheet label={combatant ? 'Edit the bio of ' + combatant.name : 'Edit a bio'} onClose={onClose}>
    <label className="bk-field">Bio<textarea rows={5} maxLength={5000} value={bio} readOnly={Boolean(busy)} onChange={event => setBio(event.target.value)} /></label>
    {!isSaved && !busy && !reach ? <p className="round-notice" data-tone="warning" role="status">This round is over, so the bio stands. Copy anything you want to keep.</p>
      : isChanged ? <p className="round-notice" data-tone="warning" role="status">Someone changed this bio while you were writing. Copy your words, then open it again.</p>
        : <p className="bk-note">{reach === 'original' ? 'This updates your original and this bracket from here on.' : 'This changes the bio in this bracket only, from here on.'} Earlier rounds keep the words they were fought with.</p>}
    {isMissing && <p className="bk-note" role="status">This bracket needs a bio for every combatant.</p>}
    <Problem problem={problem} />
    <div className="bk-row">
      <Button kind="primary" disabled={Boolean(busy) || !reach || isChanged || isMissing || bio.trim() === start} onClick={save}>{busy ? 'Saving…' : 'Save bio'}</Button>
      <Button kind="quiet" disabled={Boolean(busy)} onClick={onClose}>Cancel</Button>
    </div>
  </Sheet>
}
