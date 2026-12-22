import { roomScreen } from '../roomNavigation.js'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { sget, supabase } from '../supabase.js'

// inRound places it in the page above a round. manageSlot is that round's
// sidebar element for controls the host rarely needs. Assistance stays up top.
export default function RoomAuthority({ room, playerId, setRoom, spectating, onNavigate, onLeave, onAuthorityChange, inRound, manageSlot }) {
  const [open, setOpen] = useState(false)
  const [target, setTarget] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState(null)
  const [sessionEnded, setSessionEnded] = useState(false)
  const isPlayer = (room.players || []).some(player => player.id === playerId && !player.isBot && !player.left)
  const ended = room.phase === 'ended'
  const isHost = room.host === playerId

  const leave = useEffectEvent(onLeave)
  const request = useRef(0)
  const [offline, setOffline] = useState(false)
  const revision = useRef(room._revision)
  useEffect(() => { revision.current = room._revision }, [room._revision])

  useEffect(() => {
    if ((!isPlayer && !spectating) || ended) return
    let active = true
    const heartbeat = async () => {
      const check = ++request.current
      const current = () => active && check === request.current
      try {
        const { data, error: requestError } = await supabase.rpc(
          spectating ? 'eights_spectator_host_status' : 'eights_room_heartbeat', { p_room_id: room.id })
        if (!current()) return
        if (requestError || !data) throw new Error('Host status unavailable')
        setSessionEnded(data.error === 'Invalid session')
        if (data.error === 'Invalid session') throw new Error(data.error)

        // If the socket missed a handoff or phase change, recover from the
        // committed room without remounting an in-progress draft.
        if (!spectating && (data.error || data.revision > revision.current)) {
          const latest = await sget('room:' + room.id)
          if (!current()) return
          if (!latest) throw new Error('Game unavailable')
          if (!latest.players.some(p => p.id === playerId && !p.left) || !roomScreen(latest.phase)) {
            leave()
            return
          }
          if (latest._revision > revision.current) {
            setRoom(latest)
            onNavigate(roomScreen(latest.phase))
          }
        }
        if (data.error) throw new Error(data.error)
        setOffline(false)
        setStatus(data)
        onAuthorityChange({ roomId: room.id, hostId: data.host_id, actingHostId: data.acting_host_id })
      } catch {
        if (current()) {
          setOffline(true)
          setStatus(null)
          onAuthorityChange(null)
        }
      }
    }
    const disconnected = () => {
      request.current++
      setOffline(true)
      setStatus(null)
      onAuthorityChange(null)
    }
    heartbeat()
    const timer = setInterval(heartbeat, 10000)
    window.addEventListener('online', heartbeat)
    window.addEventListener('offline', disconnected)
    window.addEventListener('focus', heartbeat)
    return () => {
      active = false
      clearInterval(timer)
      window.removeEventListener('online', heartbeat)
      window.removeEventListener('offline', disconnected)
      window.removeEventListener('focus', heartbeat)
    }
  }, [room.id, room.host, ended, isPlayer, playerId, spectating, onAuthorityChange, setRoom, onNavigate])

  const candidates = (room.players || []).filter(player => player.id !== playerId && !player.isBot && !player.left)

  async function claim() {
    setBusy(true); setError('')
    const check = ++request.current
    try {
      const { data, error: requestError } = await supabase.rpc('eights_claim_host_assistance', { p_room_id: room.id })
      if (requestError || data?.error) throw new Error(requestError?.message || data.error)
      if (check !== request.current) return
      setStatus(data)
      onAuthorityChange({ roomId: room.id, hostId: data.host_id, actingHostId: data.acting_host_id })
    } catch (reason) { setError(reason.message || 'Could not assist the host.') }
    finally { setBusy(false) }
  }

  if ((!isPlayer && !spectating) || room.phase === 'ended') return null
  if (sessionEnded) return <div role="alert" style={{ padding: 12 }}>
    This session ended. Reload to sign in or ask the host for a new guest link. <button onClick={() => window.location.reload()}>Reload</button>
  </div>
  if (offline) return <div role="status" className={inRound ? 'room-authority in-round' : undefined} style={inRound ? undefined : { padding: '0 1rem', textAlign: 'center' }}>Checking the host connection…</div>
  const actingHost = (room.players || []).find(player => player.id === status?.acting_host_id)
  const canClaim = !spectating && !isHost && status?.can_claim && status.host_id === room.host
  if (!actingHost && !canClaim && !(isHost && candidates.length) && !error) return null

  async function transfer() {
    const player = candidates.find(candidate => candidate.id === target)
    if (!player || !window.confirm(`Transfer host for this game to ${player.name}? Series, season and league ownership will stay the same.`)) return
    setBusy(true); setError('')
    try {
      const { data, error: requestError } = await supabase.rpc('eights_transfer_game_host', {
        p_room_id: room.id, p_new_host: target, p_expected_revision: room._revision,
      })
      if (requestError || data?.error) throw new Error(requestError?.message || data.error)
      const updated = await sget('room:' + room.id)
      if (!updated) throw new Error('Transfer saved. Reload to see the new host.')
      setRoom(previous => previous?.id === updated.id && previous._revision <= updated._revision ? updated : previous)
      setOpen(false); setTarget('')
    } catch (reason) { setError(reason.message || 'Could not transfer host.') }
    finally { setBusy(false) }
  }

  const manage = isHost && candidates.length > 0 && (!open ? <button onClick={() => setOpen(true)}>Transfer game host</button> : <>
    <label>New game host <select value={target} onChange={event => setTarget(event.target.value)}><option value="">Choose a player</option>{candidates.map(player => <option key={player.id} value={player.id}>{player.name}</option>)}</select></label>
    <button disabled={!target || busy} onClick={transfer}>Transfer</button>
    <button disabled={busy} onClick={() => { setOpen(false); setError('') }}>Never mind</button>
  </>)
  const problem = error && <p role="alert">{error} <button onClick={() => setError('')}>Dismiss</button></p>
  const aside = manage && manageSlot

  return <>
    {aside && createPortal(<>{manage}{problem}</>, manageSlot)}
    {(actingHost || canClaim || !aside) && <div className={inRound ? 'room-authority in-round' : 'room-authority'}>
      {actingHost && <p role="status">{actingHost.name} is temporarily acting for {room.players.find(p => p.id === room.host)?.name || 'the absent host'}.</p>}
      {canClaim && <button disabled={busy} onClick={claim}>Assist absent host</button>}
      {!aside && manage}
      {!aside && problem}
    </div>}
  </>
}
