import { useRef, useState } from 'react'
import { playerColor } from '../gameLogic.js'
import { issueGuestRecovery, revokeGuestRecovery } from '../supabase.js'

// Always-visible strip showing who is connected to the room.
//
// For all users: colored dot per player — solid = connected, faded = disconnected.
// Hosts can also revoke a recovery after the guest reconnects.
//
// Props:
//   players    — room.players array
//   presentIds — string[] from trackRoomPresence onPresenceChange callback
//   isHost     — bool
//   roomCode   — string (4-char room code, used in the rejoin URL)
//   pickedIds  — optional ids of players whose pick may be shown as made
//   stacked    — list one player per line, for a sidebar

export default function ConnectionStatus({ players, presentIds, isHost, roomCode, pickedIds = [], stacked = false }) {
  const opener = useRef(null)
  function dismiss() {
    setActivePlayerId(null)
    opener.current?.focus()
  }
  const [activePlayerId, setActivePlayerId] = useState(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied]                 = useState(false)
  const [recoveryError, setRecoveryError]   = useState('')

  if (!players?.length || !presentIds) return null

  // Only show real players (no bots — bots don't have presence)
  const humans = players.filter(p => !p.isBot)
  if (!humans.length) return null

  function handleDotClick(player) {
    if (!isHost || busy) return
    const online = presentIds.includes(player.id)
    if (online && !player.isGuest) return
    setActivePlayerId(p => p === player.id ? null : player.id)
    setCopied(false)
    setRecoveryError('')
  }

  async function copyRejoinLink(player) {
    setBusy(true)
    setCopied(false)
    setRecoveryError('')
    try {
      const url = new URL(window.location.pathname, window.location.origin)
      url.searchParams.set('code', roomCode)
      if (player.isGuest) url.searchParams.set('recover', await issueGuestRecovery(roomCode, player.id))
      await navigator.clipboard.writeText(url.toString())
      setCopied(true)
    } catch (error) { setRecoveryError(error.message || 'Could not create a rejoin link.') }
    finally { setBusy(false) }
  }

  async function revoke(player) {
    if (!window.confirm("Revoke recovery access for " + player.name + "? This ends links and sessions restored through this game. Their original device keeps access.")) return
    setBusy(true)
    setCopied(false)
    try {
      const revoked = await revokeGuestRecovery(roomCode, player.id)
      setRecoveryError(revoked ? 'Recovery links and sessions from this game revoked.' : 'No recovery access was revoked. Check your host status.')
    } catch (error) {
      setRecoveryError(error.message || 'Could not revoke recovery access.')
    } finally { setBusy(false) }
  }

  const activeOnline = presentIds.includes(activePlayerId)
  const activePlayer = humans.find(p => p.id === activePlayerId)

  return (
    <div style={{ position: 'relative', marginBottom: stacked ? 0 : 12 }}
      onKeyDown={e => { if (e.key === 'Escape' && activePlayer) dismiss() }}>
      {/* Dot strip */}
      <div className={stacked ? 'connection-strip stacked' : 'connection-strip'}>
        {humans.map((player, i) => {
          const online  = presentIds.includes(player.id)
          const color   = player.color || playerColor(i)
          const isActive = activePlayerId === player.id
          const picked = pickedIds.includes(player.id)

          const actionable = isHost && (!online || player.isGuest)
          const Presence = actionable ? 'button' : 'span'
          return (
            <Presence
              key={player.id}
              aria-expanded={actionable ? isActive : undefined}
              onClick={actionable ? e => { opener.current = e.currentTarget; handleDotClick(player) } : undefined}
              title={online ? player.name + ' — connected' : player.name + ' — disconnected'}
              style={{
                display: 'flex', alignItems: 'center', gap: 5,
                background: 'transparent', border: 0, padding: 0, fontSize: 'inherit',
                cursor: actionable ? 'pointer' : 'default',
              }}
            >
              {/* Dot */}
              <span style={{
                width: 10, height: 10, borderRadius: '50%',
                background: online ? color : 'transparent',
                border: online ? 'none' : `2px solid ${color}`,
                opacity: online ? 1 : 0.45,
                flexShrink: 0,
                boxShadow: isActive ? `0 0 0 2px ${color}55` : 'none',
                transition: 'opacity 0.2s',
              }} />
              <span style={{
                fontSize: 'inherit',
                color: online ? 'var(--color-text-secondary)' : 'var(--color-text-tertiary)',
              }}>
                {player.name}
                <span className="sr-only">{online ? ' connected' : ' offline'}</span>
              </span>
              {picked && <span className="connection-picked">✓ Picked</span>}
              {actionable && <span className="sr-only">, rejoin options</span>}
            </Presence>
          )
        })}
      </div>

      {/* Host action sheet for guest recovery or a player rejoin link */}
      {isHost && activePlayer && (
        <div key={activePlayer.id} role="group" aria-label="Rejoin options" style={{
          position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 50,
          background: 'var(--color-background-secondary)',
          border: '0.5px solid var(--color-border-tertiary)',
          borderRadius: 'var(--border-radius-md)',
          padding: '10px 14px',
          minWidth: 220,
          boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
        }}>
          <p style={{ fontSize: 12, color: 'var(--color-text-tertiary)', margin: '0 0 8px' }}>
            {activePlayer.name} is {activeOnline ? 'connected' : 'offline'}
          </p>
          {recoveryError && <p role="alert">{recoveryError}</p>}
          {activePlayer.isGuest && <p style={{ fontSize: 12 }}>
            Share privately. This one-use link expires in an hour and restores the full guest identity across games, including creations, for up to 30 days.
            Revoking ends pending links and guest sessions from this game. It leaves the original device and other games' links alone.
          </p>}
          {!activeOnline && <button autoFocus
            disabled={busy}
            onClick={() => copyRejoinLink(activePlayer)}
            style={{
              display: 'block', width: '100%', textAlign: 'left',
              padding: '7px 10px', fontSize: 13,
              background: copied ? 'var(--color-background-success)' : 'var(--color-background-tertiary)',
              border: '0.5px solid var(--color-border-tertiary)',
              borderRadius: 'var(--border-radius-sm)',
              color: copied ? 'var(--color-text-success)' : 'var(--color-text-primary)',
              cursor: 'pointer',
              marginBottom: 6,
            }}
          >
            {copied ? 'Link copied!' : 'Copy rejoin link'}
          </button>}
          {activePlayer.isGuest && <button autoFocus={activeOnline} disabled={busy} onClick={() => revoke(activePlayer)} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '5px 10px', fontSize: 12 }}>
            Revoke recovery access
          </button>}
          <button
            disabled={busy}
            onClick={dismiss}
            style={{
              display: 'block', width: '100%', textAlign: 'left',
              padding: '5px 10px', fontSize: 12,
              background: 'transparent', border: 'none',
              color: 'var(--color-text-tertiary)', cursor: 'pointer',
            }}
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  )
}
