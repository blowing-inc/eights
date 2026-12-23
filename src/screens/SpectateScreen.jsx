import { PageBack, PageRoomCode } from '../components/PageHeader.jsx'
import { useState, useEffect } from 'react'
import MatchupGrid from '../components/MatchupGrid.jsx'
import ArenaPanel from '../components/ArenaPanel.jsx'
import ContextStrip from '../components/ContextStrip.jsx'
import { ChatCard, RoundEvents, RoundHeading, RoundLayout } from '../components/RoundLayout.jsx'
import { RoundResult } from '../components/RoundRecord.jsx'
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

  const voting = inVote && round && votingStatus(round, room.players, normalizeRoomSettings(room.settings))
  const table = <section className="round-card">
    <h3>The table</h3>
    <ul className="connection-strip stacked round-seats">
      {realPlayers.map(p => <li key={p.id}>
        <i aria-hidden="true" style={{ background: p.color }} /> {p.name}
        {voting && voting.pickedIds.includes(p.id) && <span className="connection-picked">✓ Picked</span>}
      </li>)}
    </ul>
  </section>

  // Between rounds, and once the host has finished. The last result stays up.
  const hasEnded = room.phase === 'ended'
  if (room.phase === 'battle' || hasEnded) {
    const total = totalRoundsFor(room)
    const isComplete = room.rounds.filter(r => r.winner || r.draw).length >= total && total > 0

    return <RoundLayout sidebar={<>{table}{round && <ChatCard round={round} />}</>}>
      <PageBack onClick={onHome} home />
      <PageRoomCode code={room.code} />
      {room.devMode && <DevBanner />}
      {!round && !hasEnded && <>
        <header className="round-heading"><h2>The Scene</h2><SpectatorList spectators={spectators} /></header>
        <p className="round-hint">Waiting for the first round to begin…</p>
      </>}
      {round && <>
        <RoundHeading number={round.number} total={total} spectators={spectators} onReview={review} />
        <RoundResult key={round.id} room={room} round={round} showSheet={showSheet} />
      </>}
      <ContextStrip room={room} live />
      {hasEnded && <section className="round-actions">
        <div className="round-card round-complete" role="status">
          <span aria-hidden="true">🏆</span>
          <h3>{isComplete ? 'Game complete!' : 'The host ended this game early'}</h3>
          {round && <p>Choose Review to look back over the rounds.</p>}
        </div>
      </section>}
      {round && !hasEnded && <section className="round-actions" aria-label="What happens next">
        {!isComplete && <p role="status">Waiting for the host to reveal Round {round.number + 1}.</p>}
        {isComplete && <div className="round-card round-complete">
          <span aria-hidden="true">🏆</span>
          <h3>Game complete!</h3>
          <p>Waiting to see if the host starts another game…</p>
        </div>}
      </section>}
    </RoundLayout>
  }

  // Vote / deliberation — full reaction UI
  if (inVote && round) {
    const { anonymousCombatants: anonymous } = normalizeRoomSettings(room.settings)

    return <RoundLayout sidebar={table}>
      <PageBack onClick={onHome} home />
      <PageRoomCode code={room.code} />
      {room.devMode && <DevBanner />}
      <RoundHeading number={round.number} total={totalRoundsFor(room)} voting={voting} spectators={spectators} onReview={review} />
      <RoundEvents trap={sprungTrap(round, room.players)} anonymous={anonymous} wars={civilWars(round.combatants, groups)} />
      <p className="round-hint">Deliberation in progress. React along the bottom of a card while you wait.</p>
      <MatchupGrid key={round.id} combatants={round.combatants} players={room.players} playerId={playerId}
        anonymous={anonymous} reactions={round.playerReactions} voting={voting} groups={groups}
        onReact={castReaction} onRecord={showSheet} />
      <ArenaPanel arena={round.arena} />
      <ContextStrip room={room} live />
    </RoundLayout>
  }

  return null
}
