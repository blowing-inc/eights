import { useEffect, useState } from 'react'
import { roundWriters } from '../supabase.js'
import { btn } from '../styles.js'

export default function RevealButton({ room, startRound, isHost }) {
  const round = room.rounds.at(-1)
  const [writers, setWriters] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    let timer
    async function check() {
      try {
        const ids = await roundWriters(room.id, round.id)
        if (active) setWriters(ids)
      } catch {
        if (active) setWriters(null)
      } finally {
        if (active) timer = setTimeout(check, 2500)
      }
    }
    check()
    return () => { active = false; clearTimeout(timer) }
  }, [room.id, round.id])

  const names = writers?.map(id => room.players.find(p => p.id === id)?.name || 'A player')
  const pending = round.evolutionPending || round.mergePending
  async function reveal(override) {
    if (override && !window.confirm('Reveal the next round while someone is editing? They will have to copy any unfinished changes.')) return
    setBusy(true)
    setError('')
    try {
      await startRound(override)
    } catch {
      setError('The next round could not be confirmed. Check for active editors and retry.')
    } finally {
      setBusy(false)
    }
  }

  return <div style={{ marginBottom: 16 }}>
    {pending ? <p role="status">Finish or skip the pending result first.</p>
      : names?.length > 0 && <p role="status">{names.join(', ')} {names.length === 1 ? 'is' : 'are'} editing a combatant…</p>}
    {error && <p role="alert">{error}</p>}
    <button style={btn('primary')} onClick={() => reveal(false)} disabled={busy || !!pending || !!names?.length}>
      {busy ? 'Revealing…' : 'Reveal Round ' + (room.currentRound + 1)}
    </button>
    {isHost && !pending && names?.length > 0 &&
      <button style={{ ...btn('ghost'), marginTop: 8 }} disabled={busy} onClick={() => reveal(true)}>Reveal anyway…</button>}
  </div>
}
