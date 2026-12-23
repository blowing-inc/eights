import { roomScreen } from '../roomNavigation.js'
import Screen from '../components/Screen.jsx'
import { btn } from '../styles.js'
import { normalizeRoomSettings } from '../gameLogic.js'
import { isBracket } from '../bracketStory.js'

const BRACKET_PHASES = { opening: 'Opening ceremony', play: 'Rounds in progress', review: 'Championship review' }

// How far a player has got with their part of the draft. A bracket counts assignments,
// which can be none at all, and Classic counts a full roster.
function isReady(room, id) {
  if (isBracket(room)) {
    const work = room.draft?.players?.find(p => p.playerId === id)
    return !work || work.submitted >= work.assigned
  }
  return (room.combatants[id] || []).length === normalizeRoomSettings(room.settings).rosterSize
}

export default function MyLobbiesScreen({ lobbies, playerId, onBack, onEnter, onAcceptInvitation, onDeclineInvitation }) {
  return (
    <Screen wide title="My open lobbies" onBack={onBack}>
      <p style={{ color: 'var(--color-text-secondary)', fontSize: 13, margin: '-0.5rem 0 1.25rem' }}>
        These games are still in progress. Rejoin anytime.
      </p>
      <div className="card-grid">
      {lobbies.map(r => {
        const isInvite  = !!r.isInvitation
        const host      = r.players.find(p => p.id === r.host)
        const realPlayers = r.players.filter(p => !p.isBot && !p.left)
        const bracketPhase = isBracket(r) && BRACKET_PHASES[r.phase]
        const submitted = realPlayers.filter(p => isReady(r, p.id))
        const isMyTurn  = !isInvite && r.phase === 'draft' && !isReady(r, playerId)
        const phaseLabel = bracketPhase || (r.phase === 'lobby' ? 'Waiting to start' : r.phase === 'draft' ? 'Drafting combatants' : roomScreen(r.phase) === 'vote' ? 'Voting in progress' : 'Rounds in progress')

        const borderStyle = isInvite
          ? '1.5px solid var(--color-border-warning)'
          : isMyTurn
            ? '1.5px solid var(--color-border-info)'
            : '1px solid var(--color-border-tertiary)'

        return (
          <div key={isInvite ? `inv-${r.invitation.id}` : r.id} style={{ padding: '14px 16px', background: 'var(--surface-card)', border: borderStyle, borderRadius: 'var(--border-radius-lg)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 18, fontWeight: 500, letterSpacing: 2, color: 'var(--color-text-primary)' }}>{r.code}</span>
                {isBracket(r) && <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>Brackets</span>}
                {isInvite && (
                  <span style={{ fontSize: 11, color: 'var(--color-text-warning)', background: 'var(--color-background-warning)', border: '1px solid var(--color-border-warning)', padding: '2px 7px', borderRadius: 99 }}>Invited</span>
                )}
                {!isInvite && <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)' }}>{phaseLabel}</span>}
              </div>
              <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)' }}>Host: {host?.name || '?'}</span>
            </div>

            {isInvite ? (
              <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: '0 0 12px' }}>
                You've been invited to join this lobby. Accept to enter.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 12 }}>
                {realPlayers.map(p => {
                  const ready = isReady(r, p.id)
                  const isMe  = p.id === playerId
                  return (
                    <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                      <span style={{ width: 8, height: 8, borderRadius: '50%', background: ready ? 'var(--color-text-success)' : 'var(--color-text-tertiary)', flexShrink: 0 }} />
                      <span style={{ color: isMe ? 'var(--color-text-info)' : 'var(--color-text-primary)' }}>
                        {p.name}{isMe ? ' (you)' : ''}{p.id === r.host ? ' · host' : ''}
                      </span>
                      <span style={{ marginLeft: 'auto', fontSize: 11, color: ready ? 'var(--color-text-success)' : 'var(--color-text-tertiary)' }}>
                        {r.phase === 'lobby' ? 'waiting' : bracketPhase || r.phase === 'battle' || roomScreen(r.phase) === 'vote' ? 'in game' : ready ? 'ready ✓' : 'working…'}
                      </span>
                    </div>
                  )
                })}
                {r.phase === 'draft' && <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)', marginTop: 2 }}>{submitted.length} / {realPlayers.length} ready</div>}
              </div>
            )}

            {isInvite ? (
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={() => onAcceptInvitation(r, r.invitation)} style={{ ...btn('primary'), flex: 1, padding: '8px 14px', fontSize: 13 }}>
                  Accept →
                </button>
                <button onClick={() => onDeclineInvitation(r.invitation)} style={{ ...btn('ghost'), padding: '8px 14px', fontSize: 13, color: 'var(--color-text-secondary)' }}>
                  Decline
                </button>
              </div>
            ) : (
              <button onClick={() => onEnter(r)} style={{ ...btn(isMyTurn || bracketPhase || r.phase === 'battle' || roomScreen(r.phase) === 'vote' ? 'primary' : 'ghost'), padding: '8px 14px', fontSize: 13 }}>
                {isMyTurn ? 'Rejoin — your turn ⚔️' : bracketPhase ? 'Rejoin bracket ⚔️' : r.phase === 'battle' || roomScreen(r.phase) === 'vote' ? 'Rejoin game ⚔️' : 'Rejoin'}
              </button>
            )}
          </div>
        )
      })}
      </div>
    </Screen>
  )
}
