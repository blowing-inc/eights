import { roomScreen } from '../roomNavigation.js'
import { useState, useEffect } from 'react'
import Screen from '../components/Screen.jsx'
import { btn, inp, lbl } from '../styles.js'
import { sget, sset, getPublicLobbies } from '../supabase.js'
import { playerColor } from '../gameLogic.js'
import { isBracket } from '../bracketStory.js'

const SORTS = [
  { key: 'familiar', label: 'Familiar' },
  { key: 'players',  label: 'Players'  },
  { key: 'newest',   label: 'Newest'   },
]

function sortLobbies(lobbies, sort) {
  const copy = [...lobbies]
  if (sort === 'players') return copy.sort((a, b) => b.playerCount - a.playerCount || b.createdAt - a.createdAt)
  if (sort === 'newest')  return copy.sort((a, b) => b.createdAt - a.createdAt)
  // 'familiar': already pre-sorted by getPublicLobbies (timesPlayedWithHost desc, players desc, newest)
  return copy
}

function timeAgo(ts) {
  const mins = Math.floor((Date.now() - ts) / 60000)
  if (mins < 1)  return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24)  return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

export default function JoinRoom({ playerId, playerName, setPlayerName, lockedName, isGuest, initialCode = '', spectateMode = false, onJoined, onSpectated, onViewSummary, onBack, onLogin, openLobbies = [], onLobbies }) {
  const [name, setName] = useState(playerName)
  const [code, setCode] = useState(initialCode)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  // 'idle' | 'can_spectate' — shown when game is in progress and player isn't in it
  const [spectateRoom, setSpectateRoom] = useState(null)
  // { room, nextRoom } — shown when an old link points to an ended game
  const [endedRoom, setEndedRoom] = useState(null)

  const [publicLobbies, setPublicLobbies] = useState([])
  const [lobbiesLoading, setLobbiesLoading] = useState(true)
  const [sort, setSort] = useState('familiar')

  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    getPublicLobbies(playerId).then(data => {
      if (!active) return
      setPublicLobbies(data)
      setLobbiesLoading(false)
    })
    return () => { active = false }
  }, [playerId, attempt])

  const sortedLobbies = sortLobbies(publicLobbies || [], sort)
  const selected = sortedLobbies.find(lobby => lobby.code === code.trim().toUpperCase())
  const joinLabel = selected && selected.hostId === playerId ? 'Resume room'
    : selected?.hasSeat ? 'Rejoin room' : 'Join room'

  async function checkRoom(id, missing) {
    try {
      const room = await sget('room:' + id, { throwOnError: true })
      if (room) return room
      setError(missing)
      setSpectateRoom(null)
    } catch {
      setError('Could not check the room. Check your connection and try again.')
    }
    setLoading(false)
    return null
  }

  async function saveSeat(room) {
    try {
      await sset('room:' + room.id, room)
      return true
    } catch (reason) {
      setLoading(false)
      setError(reason.code === '40001'
        ? 'The room changed while you were joining. Try again with the same name and code.'
        : 'Could not join. Check your connection and try again.')
      return false
    }
  }

  async function findActiveContinuation(room) {
    let cursor = room
    const seen = new Set([room.id])
    for (let hop = 0; hop < 20 && cursor?.nextRoomId; hop++) {
      const nextId = cursor.nextRoomId
      if (seen.has(nextId)) break
      seen.add(nextId)
      let next = null
      try { next = await sget('room:' + nextId) } catch { return null }
      if (!next) return null
      if (roomScreen(next.phase) && !next.nextRoomId) return next
      cursor = next
    }
    return null
  }

  async function join(overrideCode) {
    const targetCode = (typeof overrideCode === 'string' ? overrideCode : code).trim().toUpperCase()
    if (!targetCode || loading) return
    setLoading(true); setError(''); setSpectateRoom(null); setEndedRoom(null)
    const room = await checkRoom(targetCode, 'Room not found. Check the code and try again.')
    if (!room) return

    if (!roomScreen(room.phase) || room.nextRoomId) {
      const next = room.nextRoomId ? await findActiveContinuation(room) : null
      const hadSeat = (room.players || []).some(p => p.id === playerId && !p.left)
        || (next?.players || []).some(p => p.id === playerId && !p.left)
      const canJoinNext = Boolean(next && (hadSeat || next.phase === 'lobby'))
      setEndedRoom({ room, nextRoom: canJoinNext ? next : null })
      setLoading(false); return
    }
    const alreadyPlayer    = room.players.find(p => p.id === playerId && !p.left)
    const alreadySpectator = (room.spectators || []).find(s => s.id === playerId)

    // Already in as spectator — just route them in
    if (alreadySpectator) {
      const restoredName = alreadySpectator.name || name.trim()
      sessionStorage.setItem('eights_pname', restoredName); setPlayerName(restoredName)
      setLoading(false); onSpectated(room); return
    }

    // Already a player — rejoin as player (even on spectate links)
    if (alreadyPlayer) {
      const restoredName = alreadyPlayer.name || name.trim()
      sessionStorage.setItem('eights_pname', restoredName); setPlayerName(restoredName)
      setLoading(false); onJoined(room); return
    }

    if (!name.trim()) { setError('Enter a name to join.'); setLoading(false); return }
    // Spectate link — skip player join, go straight to spectate
    if (spectateMode) {
      if (room.settings?.spectatorsAllowed === false) {
        setError('This room doesn\'t allow spectators.'); setLoading(false); return
      }
      setSpectateRoom(room); setLoading(false); return
    }

    // Game in progress — offer spectate (if allowed)
    if (room.phase !== 'lobby') {
      if (room.settings?.spectatorsAllowed === false) {
        setError('This room doesn\'t allow spectators.'); setLoading(false); return
      }
      setSpectateRoom(room); setLoading(false); return
    }

    // Join as player
    room.players.push({ id: playerId, name: name.trim(), color: playerColor(room.players.length), ready: false, isGuest })
    if (!await saveSeat(room)) return
    sessionStorage.setItem('eights_pname', name.trim()); setPlayerName(name.trim())
    setLoading(false); onJoined(room)
  }

  async function spectate() {
    if (!spectateRoom) return
    setLoading(true); setError('')
    // Re-fetch in case room changed, then add spectator
    const room = await checkRoom(spectateRoom.id, 'Room no longer available.')
    if (!room) return
    const alreadySpectator = (room.spectators || []).find(s => s.id === playerId)
    if (!alreadySpectator && isBracket(room) && room.phase !== 'lobby') {
      let watching
      try { watching = await (await import('../bracketsApi.js')).spectateBracket(room, name.trim()) }
      catch (reason) { setLoading(false); setError(reason.message); return }
      sessionStorage.setItem('eights_pname', name.trim()); setPlayerName(name.trim())
      setLoading(false); onSpectated(watching); return
    }
    if (!alreadySpectator) {
      const updated = { ...room, spectators: [...(room.spectators || []), { id: playerId, name: name.trim() }] }
      if (!await saveSeat(updated)) return
      sessionStorage.setItem('eights_pname', name.trim()); setPlayerName(name.trim())
      setLoading(false); onSpectated(updated); return
    }
    sessionStorage.setItem('eights_pname', name.trim()); setPlayerName(name.trim())
    setLoading(false); onSpectated(room)
  }

  function pickLobby(lobbyCode) {
    setCode(lobbyCode)
    setError('')
    setSpectateRoom(null)
    setEndedRoom(null)
  }

  return (
    <Screen title="Join room" onBack={onBack}>
      <label htmlFor="join-name" style={lbl}>Your name</label>
      <input id="join-name" style={{ ...inp(), opacity: lockedName ? 0.65 : 1 }} value={name} onChange={e => { if (!lockedName) setName(e.target.value) }} placeholder="Enter your name" autoFocus={!lockedName} readOnly={lockedName} />
      {lockedName
        ? <p style={{ fontSize: 12, color: 'var(--color-text-tertiary)', margin: '-8px 0 8px' }}>Logged in — name set by account.</p>
        : onLogin && (
          <p style={{ fontSize: 12, color: 'var(--color-text-tertiary)', margin: '-8px 0 8px' }}>
            Playing as guest. <button onClick={onLogin} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--color-text-info)', fontSize: 12, cursor: 'pointer', textDecoration: 'underline' }}>Log in or create account</button>
            {isGuest && openLobbies.length > 0 && (
              <> · <button onClick={onLobbies} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--color-text-info)', fontSize: 12, cursor: 'pointer', textDecoration: 'underline' }}>{openLobbies.length} open game{openLobbies.length !== 1 ? 's' : ''} →</button></>
            )}
          </p>
        )}
      <label htmlFor="join-code" style={{ ...lbl, marginTop: 16 }}>Room code</label>
      <input id="join-code" style={{ ...inp(), textTransform: 'uppercase', letterSpacing: 4, fontSize: 22 }} value={code} onChange={e => { setCode(e.target.value.toUpperCase()); setSpectateRoom(null); setEndedRoom(null); setError('') }} placeholder="XXXX" maxLength={4} onKeyDown={e => e.key === 'Enter' && join()} autoFocus={lockedName} />

      {error && <p role="alert" style={{ color: 'var(--color-text-danger)', fontSize: 13, margin: '8px 0 0' }}>{error}</p>}

      {/* Game has ended — offer summary and (when eligible) the continuation */}
      {endedRoom ? (
        <div role="status" style={{ marginTop: 12, padding: '12px 14px', background: 'var(--color-background-secondary)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)' }}>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: '0 0 12px' }}>
            {endedRoom.nextRoom ? 'This game has ended. The series continued in a new game.' : 'This game has ended.'}
          </p>
          {endedRoom.nextRoom && (
            <button style={{ ...btn('primary'), marginBottom: 8 }} onClick={() => { const nextCode = endedRoom.nextRoom.code; setCode(nextCode); setEndedRoom(null); join(nextCode) }} disabled={loading}>
              Join the next game
            </button>
          )}
          {onViewSummary && (
            <button style={{ ...btn(endedRoom.nextRoom ? undefined : 'primary'), marginBottom: 8 }} onClick={() => onViewSummary(endedRoom.room)} disabled={loading}>
              See how it went
            </button>
          )}
          <button style={btn()} onClick={() => setEndedRoom(null)} disabled={loading}>Back</button>
        </div>
      ) : spectateRoom ? (
        <div style={{ marginTop: 12, padding: '12px 14px', background: 'var(--color-background-secondary)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)' }}>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: '0 0 12px' }}>
            {spectateMode ? 'You\'ve been invited to watch this game as a spectator.' : 'That game has already started. You can watch as a spectator.'}
          </p>
          <button style={{ ...btn('primary'), marginBottom: 8 }} onClick={spectate} disabled={!name.trim() || loading}>
            {loading ? 'Joining…' : '👁 Watch as spectator'}
          </button>
          <button style={btn()} onClick={() => setSpectateRoom(null)} disabled={loading}>Back</button>
        </div>
      ) : (
        <button style={{ ...btn('primary'), marginTop: 8 }} onClick={() => join()} disabled={!code.trim() || loading}>
          {loading ? 'Joining…' : joinLabel}
        </button>
      )}

      {/* ── Open lobbies ──────────────────────────────────────────────────── */}
      <div style={{ marginTop: 28 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <h3 style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.06em', margin: 0 }}>Open lobbies</h3>
          {sortedLobbies.length > 1 && (
            <div style={{ display: 'flex', gap: 4 }}>
              {SORTS.map(({ key, label }) => (
                <button
                  key={key}
                  onClick={() => setSort(key)}
                  style={{ fontSize: 11, padding: '2px 8px', borderRadius: 99, border: sort === key ? 'none' : '0.5px solid var(--color-border-secondary)', background: sort === key ? 'var(--color-text-info)' : 'var(--color-background-tertiary)', color: sort === key ? '#fff' : 'var(--color-text-secondary)', cursor: 'pointer' }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {lobbiesLoading ? (
          <p role="status" style={{ fontSize: 13, color: 'var(--color-text-tertiary)', margin: 0 }}>Checking open lobbies...</p>
        ) : publicLobbies === null ? (
          <div role="alert">
            <p>Could not load open lobbies. You can still enter a room code.</p>
            <button style={btn('ghost')} onClick={() => { setLobbiesLoading(true); setAttempt(n => n + 1) }}>Retry lobbies</button>
          </div>
        ) : sortedLobbies.length === 0 ? (
          <p role="status" style={{ fontSize: 13, color: 'var(--color-text-tertiary)', margin: 0 }}>No open lobbies right now.</p>
        ) : (
          <div style={{ border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)', overflow: 'hidden' }}>
            {sortedLobbies.map((lobby, i) => (
              <button
                key={lobby.code}
                onClick={() => pickLobby(lobby.code)}
                style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 14px', background: code === lobby.code ? 'var(--color-background-selected, var(--color-background-secondary))' : i % 2 === 0 ? 'var(--color-background-secondary)' : 'var(--color-background-primary)', border: 'none', borderTop: i === 0 ? 'none' : '0.5px solid var(--color-border-tertiary)', cursor: 'pointer' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--color-text-primary)' }}>
                      {lobby.hostName}
                      {lobby.hostId === playerId ? ' · Your room' : lobby.hasSeat ? ' · Already joined' : ''}
                      {lobby.timesPlayedWithHost > 0 && (
                        <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--color-text-tertiary)', marginLeft: 6 }}>
                          played together {lobby.timesPlayedWithHost}×
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--color-text-tertiary)', marginTop: 1 }}>
                      {lobby.playerCount} {lobby.playerCount === 1 ? 'player' : 'players'} waiting · {timeAgo(lobby.createdAt)}
                      {lobby.mode === 'brackets' ? ` · Brackets, ${lobby.fieldSize} combatants` : lobby.arenaMode !== 'none' && ` · ${lobby.arenaMode}`}
                    </div>
                  </div>
                  <span style={{ fontSize: 13, fontWeight: 600, letterSpacing: 2, color: 'var(--color-text-secondary)', flexShrink: 0 }}>{lobby.code}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </Screen>
  )
}
