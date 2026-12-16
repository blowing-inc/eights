import { useEffect, useState } from 'react'
import { sget, supabase } from '../supabase.js'

export default function RoomAuthority({ room, playerId, setRoom }) {
  const [open, setOpen] = useState(false)
  const [target, setTarget] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const isPlayer = (room.players || []).some(player => player.id === playerId && !player.isBot)
  const isHost = room.host === playerId

  useEffect(() => {
    if (!isPlayer || room.phase === 'ended') return
    const heartbeat = async () => {
      try { await supabase.rpc('eights_room_heartbeat', { p_room_id: room.id }) }
      catch { /* A later heartbeat will retry after a connection interruption. */ }
    }
    heartbeat()
    const timer = setInterval(heartbeat, 10000)
    return () => clearInterval(timer)
  }, [room.id, room.phase, isPlayer, playerId])

  if (!isHost || room.phase === 'ended') return null
  const candidates = (room.players || []).filter(player => player.id !== playerId && !player.isBot)
  if (!candidates.length) return null

  async function transfer() {
    const player = candidates.find(candidate => candidate.id === target)
    if (!player || !window.confirm(`Transfer host for this game to ${player.name}?`)) return
    setBusy(true); setError('')
    try {
      const { data, error: requestError } = await supabase.rpc('eights_transfer_game_host', {
        p_room_id: room.id, p_new_host: target, p_expected_revision: room._revision,
      })
      if (requestError || data?.error) throw new Error(requestError?.message || data.error)
      const updated = await sget('room:' + room.id)
      if (updated) setRoom(updated)
      setOpen(false)
    } catch (reason) { setError(reason.message || 'Could not transfer host.') }
    finally { setBusy(false) }
  }

  return (
    <div style={{ position: 'fixed', bottom: 12, right: 12, zIndex: 900, padding: 10, borderRadius: 8, background: 'var(--color-background-secondary)', border: '1px solid var(--color-border-tertiary)' }}>
      {!open ? <button onClick={() => setOpen(true)}>Transfer game host</button> : <>
        <label>New game host <select value={target} onChange={event => setTarget(event.target.value)}><option value="">Choose a player</option>{candidates.map(player => <option key={player.id} value={player.id}>{player.name}</option>)}</select></label>
        <button disabled={!target || busy} onClick={transfer}>Transfer</button>
        <button disabled={busy} onClick={() => { setOpen(false); setError('') }}>Cancel</button>
        {error && <p role="alert">{error}</p>}
      </>}
    </div>
  )
}
