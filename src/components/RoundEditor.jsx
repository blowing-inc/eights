import { useEffect, useState } from 'react'
import EditPortrait from './EditPortrait.jsx'
import Modal from './Modal.jsx'
import { btn, inp } from '../styles.js'
import { useUnsavedWork } from '../navigation.js'
import { roundWriters, sget, sset } from '../supabase.js'

// isCovered: the portrait editor is open above. Leaving that one must not ask about this text.
export default function RoundEditor({ room, sheet, isCovered, playerId, setRoom, onDraw, onClose }) {
  const round = room.rounds.at(-1)
  const fighter = round?.combatants.find(c => c.id === sheet.id)
  const current = fighter && round.id === sheet.roundId
  const [original] = useState(current ? fighter : null)
  const [name, setName] = useState(original?.name || '')
  const [bio, setBio] = useState(original?.bio || '')
  const [held, setHeld] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const changed = original && (name !== original.name || bio !== (original.bio || ''))
  useUnsavedWork(!saved && changed, isCovered ? 'covered' : 'sheet')

  useEffect(() => {
    if (!current || saved) return
    const editor = crypto.randomUUID()
    let active = true
    let sent = Promise.resolve()
    async function renew() {
      try {
        const request = roundWriters(room.id, sheet.roundId, editor, sheet.id)
        sent = Promise.allSettled([sent, request])
        await request
        if (active) setHeld(true)
      } catch {
        if (active) setHeld(false)
      }
    }
    renew()
    const timer = setInterval(renew, 10000)
    return () => {
      active = false
      clearInterval(timer)
      // A release that overtakes a renewal would leave the hold behind.
      // If the browser disappears, the hold expires without a release.
      sent.then(() => roundWriters(room.id, sheet.roundId, editor)).catch(() => {})
    }
  }, [room.id, sheet.id, sheet.roundId, current, saved])

  useEffect(() => {
    if (saved) window.history.back()
  }, [saved])

  async function save() {
    setSaving(true)
    setError('')
    try {
      const game = await sget('room:' + room.id)
      const rd = game?.rounds.at(-1)
      const latest = rd?.combatants.find(c => c.id === sheet.id)
      if (!latest || rd.id !== sheet.roundId || latest.name !== original.name || latest.bio !== original.bio) {
        setError('The round or fighter changed. Copy your edits before closing.')
        return
      }
      const update = c => c.id === sheet.id ? { ...c, name: name.trim(), bio: bio.trim() } : c
      const combatants = Object.fromEntries(Object.entries(game.combatants).map(([id, list]) => [id, list.map(update)]))
      const updated = { ...rd, combatants: rd.combatants.map(update) }
      if (rd.winner?.id === sheet.id) updated.winner = { ...rd.winner, name: name.trim() }
      const next = { ...game, combatants, rounds: [...game.rounds.slice(0, -1), updated] }
      await sset('room:' + game.id, next)
      setRoom(active => active?.id === game.id ? next : active)
      setSaved(true)
    } catch {
      setError('Could not confirm the edit. Check the connection and retry.')
    } finally {
      setSaving(false)
    }
  }

  return <Modal label="Edit combatant" onDismiss={onClose}>
    <div className="sheet-backdrop">
      <section className="review-panel">
        <header><h2>Edit combatant</h2><button style={btn('ghost')} onClick={onClose}>Cancel</button></header>
        {!current ? <p role="alert">The round changed. Copy any unsaved text before closing.</p>
          : !held && <p role="status">Waiting for an editing hold. The host may still reveal the next round.</p>}
        {fighter && <EditPortrait combatant={fighter} playerId={playerId} onDraw={onDraw} />}
        <label>Name<input style={inp()} value={name} readOnly={saving || !current} onChange={e => setName(e.target.value)} /></label>
        <label>Bio<textarea style={{ ...inp(), height: 120 }} value={bio} readOnly={saving || !current} onChange={e => setBio(e.target.value)} /></label>
        {error && <p role="alert">{error}</p>}
        <button style={btn('primary')} onClick={save} disabled={!current || !changed || saving || !name.trim()}>Save changes</button>
      </section>
    </div>
  </Modal>
}
