import { PageBack } from '../components/PageHeader.jsx'
import { useState, useEffect } from 'react'
import MatchupGrid from '../components/MatchupGrid.jsx'
import ArenaPanel from '../components/ArenaPanel.jsx'
import ContextStrip from '../components/ContextStrip.jsx'
import { RoundEvents, RoundHeading, RoundLayout } from '../components/RoundLayout.jsx'
import { RoundRecord } from '../components/RoundRecord.jsx'
import DevBanner from '../components/DevBanner.jsx'
import SpectatorList from '../components/SpectatorList.jsx'
import { btn } from '../styles.js'
import { getGroupsForCombatants, sget, sset, subscribeToRoom } from '../supabase.js'
import { totalRoundsFor, normalizeRoomSettings, toggleReaction } from '../gameLogic.js'
import { civilWars, sprungTrap, votingStatus } from '../matchup.js'

export default function SpectateScreen({ room: init, review, showSheet, playerId, setRoom, onHome }) {
  const [room, setLocal] = useState(init)

  useEffect(() => {
    return subscribeToRoom(room, r => { setLocal(r); setRoom(r) })
  }, [room.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const spectators   = room.spectators || []
  const round        = room.currentRound > 0 ? room.rounds[room.currentRound - 1] : null
  const inVote       = room.phase === 'voting' || room.phase === 'vote'
  const realPlayers  = room.players.filter(p => !p.isBot)
  const [groups, setGroups] = useState({})

  useEffect(() => {
    if (!inVote || !round?.combatants?.length) return
    getGroupsForCombatants(round.combatants.map(c => c.id)).then(setGroups)
  }, [round?.id, inVote]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Reactions (spectators can react the same way players do) ─────────────────
  async function castReaction(combatantId, emoji) {
    if (!inVote || !round) return
    const r = await sget('room:' + room.id)
    if (!r) return
    const rd = { ...r.rounds[r.currentRound - 1] }
    rd.playerReactions = toggleReaction(rd.playerReactions, playerId, combatantId, emoji)
    const rounds = [...r.rounds]; rounds[r.currentRound - 1] = rd
    const updated = { ...r, rounds }
    await sset('room:' + r.id, updated)
    setLocal(updated); setRoom(updated)
  }

  // ── Phase views ───────────────────────────────────────────────────────────────

  function Header({ title, right }) {
    return (
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: '1.5rem' }}>
        <h2 style={{ fontSize: 22, fontWeight: 500, margin: 0, color: 'var(--color-text-primary)' }}>{title}</h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {right}
          {round && <button onClick={review} style={{ ...btn('ghost'), padding: '6px 10px', fontSize: 13 }}>Review</button>}
          <SpectatorList spectators={spectators} />
          <PageBack onClick={onHome} home />
        </div>
      </div>
    )
  }

  // Lobby / waiting
  if (room.phase === 'lobby') {
    return (
      <div style={{ padding: '1rem', maxWidth: 500, margin: '0 auto' }}>
        <Header title={`Room ${room.code}`} />
        <p style={{ color: 'var(--color-text-secondary)', fontSize: 14, margin: '0 0 1.25rem' }}>Waiting for the host to start the game.</p>
        <h3 style={{ fontSize: 14, fontWeight: 400, color: 'var(--color-text-secondary)', margin: '0 0 10px' }}>Players</h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {realPlayers.map(p => (
            <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: 'var(--color-background-secondary)', borderRadius: 'var(--border-radius-md)' }}>
              <span style={{ fontSize: 15, color: 'var(--color-text-primary)' }}>{p.name}</span>
              {p.id === room.host && <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--color-text-tertiary)', background: 'var(--color-background-tertiary)', border: '0.5px solid var(--color-border-tertiary)', padding: '2px 6px', borderRadius: 99 }}>host</span>}
            </div>
          ))}
        </div>
      </div>
    )
  }

  // Draft
  if (room.phase === 'draft') {
    const { rosterSize } = normalizeRoomSettings(room.settings)
    const readyCount = realPlayers.filter(p => (room.combatants[p.id] || []).length === rosterSize).length
    return (
      <div style={{ padding: '1rem', maxWidth: 500, margin: '0 auto' }}>
        <Header title="Drafting" />
        {room.devMode && <DevBanner />}
        <p style={{ color: 'var(--color-text-secondary)', fontSize: 14, margin: '0 0 1.25rem' }}>Players are selecting their combatants. Sit tight.</p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {realPlayers.map(p => {
            const ready = (room.combatants[p.id] || []).length === rosterSize
            return (
              <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: 'var(--color-background-secondary)', borderRadius: 'var(--border-radius-md)' }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: ready ? 'var(--color-text-success)' : 'var(--color-text-tertiary)', flexShrink: 0 }} />
                <span style={{ fontSize: 15, color: 'var(--color-text-primary)' }}>{p.name}</span>
                <span style={{ marginLeft: 'auto', fontSize: 12, color: ready ? 'var(--color-text-success)' : 'var(--color-text-tertiary)' }}>
                  {ready ? 'ready ✓' : 'drafting…'}
                </span>
              </div>
            )
          })}
        </div>
        <p style={{ fontSize: 13, color: 'var(--color-text-tertiary)', marginTop: 12 }}>{readyCount} / {realPlayers.length} ready</p>
      </div>
    )
  }

  // Rounds (between rounds)
  if (room.phase === 'battle') {
    const completedRounds = room.rounds.filter(r => r.winner || r.draw)
    const totalRounds = totalRoundsFor(room)
    const isComplete = completedRounds.length >= totalRounds && totalRounds > 0

    return (
      <div style={{ padding: '1rem', maxWidth: 500, margin: '0 auto' }}>
        {room.devMode && <DevBanner />}
        <Header title="The Scene" />
        {completedRounds.length === 0 && (
          <p style={{ color: 'var(--color-text-secondary)', fontSize: 14 }}>Waiting for the first round to begin…</p>
        )}
        {round && <RoundRecord round={round} showSheet={showSheet} />}
        {round && !isComplete && <p role="status">Waiting for the host to reveal Round {round.number + 1}.</p>}
        {isComplete && (
          <div style={{ textAlign: 'center', padding: '1.5rem', background: 'var(--color-background-secondary)', borderRadius: 'var(--border-radius-lg)', border: '0.5px solid var(--color-border-tertiary)' }}>
            <div style={{ fontSize: 28, marginBottom: 6 }}>🏆</div>
            <p style={{ fontSize: 15, fontWeight: 500, color: 'var(--color-text-primary)', margin: '0 0 4px' }}>Game complete!</p>
            <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: 0 }}>Waiting to see if the host starts another game…</p>
          </div>
        )}
      </div>
    )
  }

  // Vote / deliberation — full reaction UI
  if (inVote && round) {
    const { anonymousCombatants: anonymous, blindVoting } = normalizeRoomSettings(room.settings)
    const voting = votingStatus(round, room.players, { blindVoting })
    const table = <section className="round-card">
      <h3>The table</h3>
      <ul className="connection-strip stacked round-seats">
        {realPlayers.map(p => <li key={p.id}>
          <i aria-hidden="true" style={{ background: p.color }} /> {p.name}
          {voting.pickedIds.includes(p.id) && <span className="connection-picked">✓ Picked</span>}
        </li>)}
      </ul>
    </section>

    return <RoundLayout sidebar={table}>
      <PageBack onClick={onHome} home />
      {room.devMode && <DevBanner />}
      <RoundHeading number={round.number} total={totalRoundsFor(room)} voting={voting} spectators={spectators} onReview={review} />
      <RoundEvents trap={sprungTrap(round, room.players)} anonymous={anonymous} wars={civilWars(round.combatants, groups)} />
      <p className="round-hint">Deliberation in progress. Open a combatant to react while you wait.</p>
      <MatchupGrid key={round.id} combatants={round.combatants} players={room.players} playerId={playerId}
        anonymous={anonymous} reactions={round.playerReactions} voting={voting} groups={groups}
        onReact={castReaction} onRecord={showSheet} />
      <ArenaPanel arena={round.arena} />
      <ContextStrip room={room} live />
      {round.winner && <div className="round-notice">🏆 {round.winner.name} wins Round {round.number}</div>}
    </RoundLayout>
  }

  return null
}
