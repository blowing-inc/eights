import { useEffect } from 'react'
import './Portrait.css'
import { btn } from '../styles.js'
import { sget } from '../supabase.js'
import { heldPortraits, useHeldPortraits } from '../heldPortraits.js'

const REASONS = {
  not_owner: 'Only the owner of this combatant can change its portrait.',
  session: 'Your session has ended. Reload Eights, then try again.',
  rate_limit: 'You have saved many times in a short while. Wait a few minutes, then try again.',
  bad_file: 'The drawing could not be accepted.',
}

// Saves drawings made before their combatants existed, from any screen, and says so
// when one could not be saved.
export default function PortraitQueue({ playerId, room }) {
  const { queued } = useHeldPortraits(playerId)

  useEffect(() => {
    heldPortraits.ready(playerId).then(async () => {
      // A roster may have been locked or a draft closed while this device was away.
      for (const id of heldPortraits.draftRooms(playerId)) {
        const found = await sget('room:' + id)
        if (found) heldPortraits.settleDraft(playerId, found)
      }
    })
  }, [playerId])

  useEffect(() => {
    if (room) heldPortraits.ready(playerId).then(() => heldPortraits.settleDraft(playerId, room))
  }, [playerId, room])

  // Finished saves and drawings kept on the device survive closing the tab.
  const isAtRisk = queued.some(entry => entry.state === 'saving' || !entry.isStored)
  useEffect(() => {
    if (!isAtRisk) return
    const warn = event => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [isAtRisk])

  if (!queued.length) return null
  const action = (label, onClick, variant = 'ghost') => <button type="button" onClick={onClick}
    style={{ ...btn(variant), width: 'auto', padding: '8px 12px', fontSize: 13, marginRight: 6 }}>{label}</button>
  const discard = (entry, question) => () => {
    if (window.confirm(question)) heldPortraits.dropQueued(playerId, entry.combatantId)
  }
  return <section className="portrait-queue" aria-label="Portraits being saved">
    {queued.map(entry => <div key={entry.id}>
      {entry.state === 'saving' && <span role="status">Saving the portrait of {entry.name}...</span>}
      {entry.state === 'failed' && <>
        <p role="alert">{entry.name} is saved, but the portrait is not. {REASONS[entry.error] || 'Check your connection.'} Your drawing is still on this device.</p>
        {entry.error !== 'not_owner' && action('Try again', () => heldPortraits.retry(entry), 'primary')}
        {action('Discard drawing', discard(entry, 'Discard your drawing of ' + entry.name + '?'))}
      </>}
      {entry.state === 'conflict' && <>
        <p role="alert">A newer drawing of {entry.name} was saved on another device or tab. Yours has not been saved.</p>
        {action('Replace it with mine', () => heldPortraits.retry(entry), 'primary')}
        {action('Keep the saved one', discard(entry, 'Discard your drawing of ' + entry.name + '?'))}
      </>}
    </div>)}
  </section>
}
