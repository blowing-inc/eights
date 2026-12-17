import { useEffect, useState } from 'react'
import { sget, supabase } from '../supabase.js'

export default function RoomAuthority({ room, playerId, setRoom, isSuperHost, onAuthorityChange }) {
  const [open, setOpen] = useState(false)
  const [target, setTarget] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState(null)
  const [sessionEnded, setSessionEnded] = useState(false)
  const isPlayer = (room.players || []).some(player => player.id === playerId && !player.isBot)
  const isHost = room.host === playerId

  useEffect(() => {
    if (!isPlayer || room.phase === 'ended') return
    let active = true
    const heartbeat = async () => {
      try {
        const { data, error: requestError } = await supabase.rpc('eights_room_heartbeat', { p_room_id: room.id })
        if (active) setSessionEnded(data?.error === 'Invalid session')
        if (requestError || data?.error) throw requestError || new Error(data.error)
        if (active) { setStatus(data); onAuthorityChange({ roomId: room.id, actingHostId: data.acting_host_id }) }
      } catch {
        if (active) { setStatus(null); onAuthorityChange({ roomId: room.id, actingHostId: null }) }
      }
    }
    heartbeat()
    const timer = setInterval(heartbeat, 10000)
    return () => { active = false; clearInterval(timer) }
  }, [room.id, room.phase, isPlayer, playerId, onAuthorityChange])

  const candidates = (room.players || []).filter(player => player.id !== playerId && !player.isBot)

  async function claim() {
    setBusy(true); setError('')
    try {
      const { data, error: requestError } = await supabase.rpc('eights_claim_host_assistance', { p_room_id: room.id })
      if (requestError || data?.error) throw new Error(requestError?.message || data.error)
      setStatus(previous => ({ ...previous, acting_host_id: data.acting_host_id }))
      onAuthorityChange({ roomId: room.id, actingHostId: data.acting_host_id })
    } catch (reason) { setError(reason.message || 'Could not assist the host.') }
    finally { setBusy(false) }
  }

  if (!isPlayer || room.phase === 'ended') return null
  if (sessionEnded) return <div role="alert" style={{ padding: 12 }}>
    This session ended. Reload to sign in or ask the host for a new guest link. <button onClick={() => window.location.reload()}>Reload</button>
  </div>
  const actingHost = (room.players || []).find(player => player.id === status?.acting_host_id)
  const canClaim = !isHost && isSuperHost && status?.host_offline && !status.acting_host_id
  if (!actingHost && !canClaim && !(isHost && candidates.length)) return null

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
      {actingHost && <p role="status">{actingHost.name} is temporarily assisting the absent host.</p>}
      {canClaim && <button disabled={busy} onClick={claim}>Assist absent host</button>}
      {isHost && candidates.length > 0 && (!open ? <button onClick={() => setOpen(true)}>Transfer game host</button> : <>
        <label>New game host <select value={target} onChange={event => setTarget(event.target.value)}><option value="">Choose a player</option>{candidates.map(player => <option key={player.id} value={player.id}>{player.name}</option>)}</select></label>
        <button disabled={!target || busy} onClick={transfer}>Transfer</button>
        <button disabled={busy} onClick={() => { setOpen(false); setError('') }}>Cancel</button>
      </>)}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
