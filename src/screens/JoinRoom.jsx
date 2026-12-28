import { canOfferContinuation, findActiveContinuation, roomScreen } from '../roomNavigation.js'
import { Eye } from 'lucide-react'
import { useState, useEffect } from 'react'
import Screen from '../components/Screen.jsx'
import { btn, inp, lbl, sectionTitle, tab } from '../styles.js'
import { sget, updateRoom, getPublicLobbies } from '../supabase.js'
import { playerColor } from '../gameLogic.js'
import { isBracket } from '../bracketStory.js'
import { moveList } from '../pageMotion.js'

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

  // Others may be sitting down at the same moment. `addSeat` returns null once the room has moved on.
  async function saveSeat(id, addSeat) {
    try {
      const saved = await updateRoom(id, addSeat)
      if (saved) return saved
      setError('The room changed while you were joining. Try again with the same name and code.')
    } catch {
      setError('Could not join. Check your connection and try again.')
    }
    setLoading(false)
    return null
  }

  async function join(overrideCode) {
    const targetCode = (typeof overrideCode === 'string' ? overrideCode : code).trim().toUpperCase()
    if (!targetCode || loading) return
    setLoading(true); setError(''); setSpectateRoom(null); setEndedRoom(null)
    const room = await checkRoom(targetCode, 'Room not found. Check the code and try again.')
    if (!room) return

    if (!roomScreen(room.phase) || room.nextRoomId) {
      let next = null
      let nextLookupFailed = false
      if (room.nextRoomId) {
        try {
          next = await findActiveContinuation(room, id => sget('room:' + id, { throwOnError: true }))
        } catch {
          nextLookupFailed = true
        }
      }
      const canJoinNext = canOfferContinuation(room, next, playerId)
      setEndedRoom({ room, nextRoom: canJoinNext ? next : null, nextLookupFailed })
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
    const joined = await saveSeat(room.id, r => {
      if (r.phase !== 'lobby' || r.nextRoomId || r.players.some(p => p.id === playerId && !p.left)) return null
      return { ...r, players: [...r.players, { id: playerId, name: name.trim(), color: playerColor(r.players.length), ready: false, isGuest }] }
    })
    if (!joined) return
    sessionStorage.setItem('eights_pname', name.trim()); setPlayerName(name.trim())
    setLoading(false); onJoined(joined)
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
      const updated = await saveSeat(room.id, r => {
        if ((isBracket(r) && r.phase !== 'lobby') || (r.spectators || []).some(s => s.id === playerId)) return null
        return { ...r, spectators: [...(r.spectators || []), { id: playerId, name: name.trim() }] }
      })
      if (!updated) return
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
    <Screen wide="form" title="Join room" onBack={onBack}>
      <div className="join-columns">
      <div>
      {lockedName ? <p className="screen-intro">Playing as <strong>{name}</strong>.</p> : <>
        <label htmlFor="join-name" style={lbl}>Your name</label>
        <input id="join-name" style={inp()} value={name} onChange={e => setName(e.target.value)} placeholder="Enter your name" autoFocus />
        {onLogin && (
          <p style={{ fontSize: 'var(--text-sm)', color: 'var(--color-text-tertiary)', margin: '-4px 0 0' }}>
            Playing as guest. <button onClick={onLogin} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--color-text-info)', fontSize: 'inherit', cursor: 'pointer', textDecoration: 'underline' }}>Log in or create account</button>
            {isGuest && openLobbies.length > 0 && (
              <> · <button onClick={onLobbies} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--color-text-info)', fontSize: 'inherit', cursor: 'pointer', textDecoration: 'underline' }}>{openLobbies.length} open game{openLobbies.length !== 1 ? 's' : ''}</button></>
            )}
          </p>
        )}
      </>}
      <label htmlFor="join-code" style={{ ...lbl, marginTop: 16 }}>Room code</label>
      <input id="join-code" style={{ ...inp(), textTransform: 'uppercase', letterSpacing: 6, fontSize: 28, fontWeight: 600, textAlign: 'center' }} value={code} onChange={e => { setCode(e.target.value.toUpperCase()); setSpectateRoom(null); setEndedRoom(null); setError('') }} placeholder="XXXX" maxLength={4} onKeyDown={e => e.key === 'Enter' && join()} autoFocus={lockedName} />

      {error && <p role="alert" style={{ color: 'var(--color-text-danger)', fontSize: 13, margin: '8px 0 0' }}>{error}</p>}

      {/* Game has ended — offer summary and (when eligible) the continuation */}
      {endedRoom ? (
        <div role="status" style={{ marginTop: 12, padding: '12px 14px', background: 'var(--surface-card)', border: '1px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)' }}>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: '0 0 12px' }}>
            {endedRoom.nextRoom
              ? 'This game has ended. The series continued in a new game.'
              : endedRoom.nextLookupFailed
                ? 'This game has ended. Could not check for the next game. Check your connection and try again.'
                : 'This game has ended.'}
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
        <div style={{ marginTop: 12, padding: '12px 14px', background: 'var(--surface-card)', border: '1px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)' }}>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: '0 0 12px' }}>
            {spectateMode ? 'You\'ve been invited to watch this game as a spectator.' : 'That game has already started. You can watch as a spectator.'}
          </p>
          <button style={{ ...btn('primary'), marginBottom: 8 }} onClick={spectate} disabled={!name.trim() || loading}>
            {loading ? 'Joining…' : <><Eye /> Watch as spectator</>}
          </button>
          <button style={btn()} onClick={() => setSpectateRoom(null)} disabled={loading}>Back</button>
        </div>
      ) : (
        <button style={{ ...btn('primary'), marginTop: 8 }} onClick={() => join()} disabled={!code.trim() || loading}>
          {loading ? 'Joining…' : joinLabel}
        </button>
      )}

      </div>

      {/* ── Open lobbies ──────────────────────────────────────────────────── */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <h3 style={{ ...sectionTitle, margin: 0 }}>Open lobbies</h3>
          {sortedLobbies.length > 1 && (
            <div style={{ display: 'flex', gap: 4 }}>
              {SORTS.map(({ key, label }) => (
                <button
                  key={key}
                  onClick={() => moveList(() => setSort(key))}
                  aria-pressed={sort === key}
                  style={{ ...tab(sort === key), padding: '6px 10px' }}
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
          <div style={{ border: '1px solid var(--color-border-secondary)', borderRadius: 'var(--border-radius-md)', overflow: 'hidden' }}>
            {sortedLobbies.map((lobby, i) => (
              <button
                key={lobby.code}
                data-entry={lobby.code}
                aria-pressed={code === lobby.code}
                onClick={() => pickLobby(lobby.code)}
                style={{ display: 'block', width: '100%', textAlign: 'left', padding: '12px 14px', background: code === lobby.code ? 'var(--surface-picked)' : 'var(--surface-card)', boxShadow: code === lobby.code ? 'inset 0 0 0 2px var(--color-accent)' : 'none', outlineOffset: -3, border: 'none', borderTop: i === 0 ? 'none' : '1px solid var(--color-border-tertiary)', cursor: 'pointer' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 'var(--text-md)', fontWeight: 600, color: 'var(--color-text-primary)' }}>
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
      </div>
    </Screen>
  )
}
