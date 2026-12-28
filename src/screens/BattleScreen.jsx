import { Undo2 } from 'lucide-react'
import { PageBack, PageRoomCode } from '../components/PageHeader.jsx'
import { Suspense, lazy, useState, useEffect, useRef } from 'react'
import { RoundResult } from '../components/RoundRecord.jsx'
import RevealButton from '../components/RevealButton.jsx'
import { ConfirmPanel } from '../components/ConfirmPrompt.jsx'
import WritingForm from '../components/WritingForm.jsx'
import DevBanner from '../components/DevBanner.jsx'
import ConnectionStatus from '../components/ConnectionStatus.jsx'
import { ChatCard, RoundHeading, RoundLayout } from '../components/RoundLayout.jsx'
import { btn } from '../styles.js'
import OwnCombatants from '../components/OwnCombatants.jsx'
import { useOneAtATime } from '../hooks/useOneAtATime.js'
import { overrideReveal, sget, sset, saveArenaVariant, subscribeToRoom, trackRoomPresence, getRandomArenaFromPool, getHeritageChain, getArena, getPlaylistForDelivery, openRoomBallot } from '../supabase.js'
import ContextStrip from '../components/ContextStrip.jsx'
import { totalRoundsFor, uid, canUndoLastRound, undoRound, normalizeRoomSettings, playlistArena } from '../gameLogic.js'

// Only a finished game needs the ballot. Failing to load it must not take the result down.
const VotingPanel = lazy(() => import('../components/VotingPanel.jsx').catch(() => ({
  default: () => <p role="alert">Could not load the ballot. Check your connection, then reload Eights.</p>,
})))

export default function BattleScreen({ room, review, showSheet, playerId, setRoom, isAssistant, onVote, onChronicles, onHome, onNextGame, onRejoinNextGame, onDraw, manageRef }) {
  const [confirmUndo, setConfirmUndo] = useState(false)
  const [confirmEnd, setConfirmEnd] = useState(false)
  const [undoNotice, setUndoNotice] = useState(null) // "Host undid Round X"
  const [hostOnline, setHostOnline] = useState(null) // null = not yet synced; false = host absent
  const [presentIds, setPresentIds] = useState([])
  // Arena evolution flow: null | { stage: 'form' }
  const [arenaEvolveFlow, setArenaEvolveFlow] = useState(null)
  const [arenaEvolveError, setArenaEvolveError] = useState(null)
  const [arenaEvolving, setArenaEvolving] = useState(false)
  // MVP vote: 'winners' | 'full' — pool selection before vote starts
  const [mvpPoolMode, setMvpPoolMode] = useState('winners')
  const [mvpStarting, setMvpStarting] = useState(false)
  const prevRoundRef = useRef(room.currentRound)
  const undoTimerRef = useRef(null)

  useEffect(() => {
    return subscribeToRoom(room, async r => {
      if (r.nextRoomId) {
        const nextRoom = await sget('room:' + r.nextRoomId)
        if (nextRoom) { onRejoinNextGame(nextRoom); return }
      }
      if (r.phase === 'ended') return onHome()
      // Detect undo for non-hosts: currentRound decreased
      if (r.host !== playerId && r.currentRound < prevRoundRef.current) {
        const undoneRound = prevRoundRef.current
        setUndoNotice(`Host undid Round ${undoneRound}`)
        clearTimeout(undoTimerRef.current)
        undoTimerRef.current = setTimeout(() => setUndoNotice(null), 4000)
      }
      prevRoundRef.current = r.currentRound
      setRoom(r)
      if (r.phase === 'voting' || r.phase === 'vote') onVote()
    }, setRoom)
  }, [room.id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    return trackRoomPresence(room.id, playerId, isHost ? 'host' : 'player', {
      onHostStatusChange: setHostOnline,
      onPresenceChange:   setPresentIds,
    })
  }, [room.id, room.host, playerId]) // eslint-disable-line react-hooks/exhaustive-deps

  const isHost = room.host === playerId
  const round = room.rounds[room.currentRound - 1]
  const totalRounds = totalRoundsFor(room)
  const canUndo = canUndoLastRound(isHost, room.currentRound, round)

  const oneAtATime = useOneAtATime()
  const startRound = override => oneAtATime(() => saveNewRound(override))

  async function saveNewRound(override = false) {
    const roundNum = room.currentRound + 1
    const matchup = room.players.map(p => (room.combatants[p.id] || [])[roundNum - 1]).filter(Boolean)

    // Attach arena snapshot: an evolved arena stays for the rest of the game, except in a playlist
    const { arenaMode, arenaConfig } = normalizeRoomSettings(room.settings)
    let arena = null
    if (arenaMode === 'playlist' && arenaConfig?.playlistId) {
      arena = playlistArena(await getPlaylistForDelivery(arenaConfig.playlistId), room.rounds, roundNum)
    } else if (room.arenaEvolutionOverride) {
      arena = room.arenaEvolutionOverride.snapshot
    } else if (arenaMode === 'single') {
      arena = arenaConfig?.arenaSnapshot || null
    } else if (arenaMode === 'random-pool') {
      // Collect arena IDs already used in this game
      let excludeIds = (room.rounds || []).map(r => r.arena?.id).filter(Boolean)
      // If series exclusion is on, also collect from prior games in the series
      if (arenaConfig?.excludeSeries && room.seriesId && room.prevRoomId) {
        const chain = await getHeritageChain(room.prevRoomId)
        const seriesIds = chain.flatMap(r => (r.rounds || []).map(rd => rd.arena?.id)).filter(Boolean)
        excludeIds = [...new Set([...excludeIds, ...seriesIds])]
      }
      arena = await getRandomArenaFromPool(arenaConfig?.pool || 'standard', excludeIds)
    }

    const newRound = { id: uid(), number: roundNum, combatants: matchup, picks: {}, winner: null, createdAt: Date.now(), arena }
    const updated = { ...room, phase: 'voting', currentRound: roundNum, rounds: [...room.rounds, newRound] }
    if (override === true) await overrideReveal(updated)
    else await sset('room:' + room.id, updated)
    setRoom(updated); onVote()
  }

  async function endGameEarly() {
    const r = await sget('room:' + room.id)
    if (!r) return
    const updated = { ...r, phase: 'ended', endedEarly: true }
    await sset('room:' + r.id, updated)
    setRoom(updated); setConfirmEnd(false)
    onHome()
  }

  async function completeGame() {
    const r = await sget('room:' + room.id)
    if (!r) return
    const updated = { ...r, phase: 'ended' }
    await sset('room:' + r.id, updated)
    setRoom(updated)
    onHome()
  }

  const [mvpPending, setMvpPending] = useState(Boolean(room.mvpVote))
  const [mvpError, setMvpError] = useState('')
  async function startMvpVote() {
    setMvpStarting(true)
    setMvpError('')
    try {
      const updated = await openRoomBallot(room, 'mvp', mvpPoolMode)
      setMvpPending(true)
      setRoom(updated)
    } catch (error) {
      setMvpError(error.message || 'Could not start the vote.')
    } finally { setMvpStarting(false) }
  }

  async function undoLastRound() {
    // Submit the revision the host confirmed. A refetch here could undo a
    // different round or remove a ballot opened on another device.
    const r = room
    if (!r || r.currentRound === 0) return
    const last = r.rounds[r.currentRound - 1]
    if (!last?.winner && !last?.draw) return

    // Reverse in-room stats using pure function
    const combatants = undoRound(r, last)
    const remainingRounds = r.rounds.slice(0, r.currentRound - 1)
    const updated = { ...r, rounds: remainingRounds, combatants, currentRound: r.currentRound - 1, phase: 'battle' }
    delete updated.mvpVote

    // Restore arena evolution override: if the undone round carried an evolution,
    // scan remaining rounds for the most recent prior evolution and restore that,
    // or clear the override entirely if none exists.
    if (last.arenaEvolution) {
      const prevEvolved = [...remainingRounds].reverse().find(rd => rd.arenaEvolution)
      if (prevEvolved) {
        updated.arenaEvolutionOverride = { id: prevEvolved.arenaEvolution.variantId, snapshot: prevEvolved.arenaEvolution.snapshot }
      } else {
        delete updated.arenaEvolutionOverride
      }
    }

    await sset('room:' + r.id, updated)
    setRoom(updated); setConfirmUndo(false)
    setMvpPending(false)
    setMvpError('')

  }

  const { arenaEvolutionEnabled } = normalizeRoomSettings(room.settings)

  async function handleArenaEvolution(newName, newDescription, newHouseRules) {
    setArenaEvolving(true)
    setArenaEvolveError(null)
    try {
      const r = await sget('room:' + room.id, { throwOnError: true })
      if (!r) return

      const rdIdx = r.currentRound - 1
      const rd = r.rounds[rdIdx]
      if (!rd?.arena) return

      // Fetch parent from DB for accurate lineage (snapshot doesn't carry root_id/generation)
      const parentRow = await getArena(rd.arena.id, { throwOnError: true }).catch(error => {
        console.error('Could not read the parent of a new arena', error)
        throw new Error('Could not load the lineage, so nothing was saved. Try again.')
      })

      const newId = uid()
      const hostPlayer = r.players.find(p => p.id === r.host)
      const rootId     = parentRow?.root_id || rd.arena.id
      const generation = (parentRow?.generation || 0) + 1
      const bornFrom   = { gameCode: r.code, roundNumber: rd.number, seriesId: r.seriesId || null }

      const variant = {
        id: newId,
        name: newName,
        bio: newDescription,
        rules: newHouseRules || '',
        tags: parentRow?.tags || rd.arena.tags || [],
        ownerId: r.host,
        ownerName: hostPlayer?.name || '',
        rootId, parentId: rd.arena.id, generation, bornFrom,
      }

      const evolvedSnapshot = {
        id:          newId,
        name:        newName,
        description: newDescription,
        houseRules:  newHouseRules || null,
        tags:        parentRow?.tags || rd.arena.tags || [],
      }

      // Record evolution on the round (includes snapshot so undo can restore it)
      const updatedRound = {
        ...rd,
        arenaEvolution: { variantId: newId, variantName: newName, snapshot: evolvedSnapshot },
      }
      const rounds = [...r.rounds]; rounds[rdIdx] = updatedRound

      // Every delivery mode saves the override. Only a playlist ignores it when the next round starts.
      const updated = { ...r, rounds, arenaEvolutionOverride: { id: newId, snapshot: evolvedSnapshot } }

      // Classic publishing runs via the publish_completed_game trigger when the
      // final round resolves (or when the room ends).

      await saveArenaVariant(updated, variant)
      setRoom(updated)
      setArenaEvolveFlow(null)
    } catch (err) {
      setArenaEvolveError(err?.message || 'Could not save the arena evolution. Try again.')
    } finally {
      setArenaEvolving(false)
    }
  }

  const isRunning = isHost || isAssistant
  const isResolved = Boolean(round?.winner || round?.draw)
  const hasMore = room.currentRound < totalRounds
  const sidebar = <>
    <section className="round-card">
      <h3>The table</h3>
      <ConnectionStatus players={room.players} presentIds={presentIds} isHost={isHost} roomCode={room.code} stacked />
      <div className="round-manage" ref={manageRef} />
    </section>
    {round && <ChatCard round={round} />}
    <OwnCombatants room={room} playerId={playerId} onDraw={onDraw} />
  </>

  return <RoundLayout sidebar={sidebar}>
    <PageBack onClick={onHome} home />
    <PageRoomCode code={room.code} />
    {room.devMode && <DevBanner />}
    {undoNotice && <div className="round-notice" data-tone="warning" role="status"><Undo2 /> {undoNotice}</div>}
    {!isHost && hostOnline === false && <div className="round-notice">Host is out of the room</div>}

    {!round && <>
      <header className="round-heading">
        <h2>Ready for Round 1</h2>
        <button type="button" className="round-button" onClick={onChronicles}>The Chronicles</button>
      </header>
      <ContextStrip room={room} live />
      <section className="round-actions" aria-label="Round decisions">
        <p>All combatants are ready.{!isRunning && ' Waiting for host to begin…'}</p>
        {isRunning && <button style={btn('primary')} onClick={() => startRound()}>Begin Round 1 ⚔️</button>}
      </section>
    </>}

    {round && <>
      <RoundHeading number={round.number} total={totalRounds} spectators={room.spectators} onReview={review} />
      <RoundResult key={round.id} room={room} round={round} showSheet={showSheet} />
      <ContextStrip room={room} live />

      <section className="round-actions" aria-label="Round decisions">
        {isRunning && hasMore && isResolved && !arenaEvolveFlow && !confirmUndo && !confirmEnd &&
          <RevealButton key={round.id} room={room} startRound={startRound} isHost={isHost} />}
        {!isRunning && hasMore && isResolved && <p role="status">Waiting for host to start Round {room.currentRound + 1}…</p>}

        {!hasMore && isResolved && <div className="round-card round-complete">
          <span aria-hidden="true">🏆</span>
          <h3>Game complete!</h3>
          <p>{totalRounds === 1 ? 'One round' : `All ${totalRounds} rounds`} fought.</p>
          {mvpError && <p role="alert">{mvpError}</p>}
          {/* Everyone votes once the ballot is open. */}
          {room.mvpVote && <Suspense fallback={<p role="status">Loading MVP…</p>}><VotingPanel key={room.mvpVote.awardId} awardId={room.mvpVote.awardId} label="MVP"
            playerId={playerId} isHost={isRunning} onPendingChange={setMvpPending} /></Suspense>}

          {isHost && !arenaEvolveFlow && !room.mvpVote && <div className="round-mvp" role="group" aria-label="MVP vote">
            <p className="round-eyebrow">MVP vote (optional)</p>
            <div className="round-choices">
              {[['winners', 'Round winners'], ['full', 'Full roster']].map(([pool, label]) =>
                <button type="button" key={pool} aria-pressed={mvpPoolMode === pool} onClick={() => setMvpPoolMode(pool)}>{label}</button>)}
            </div>
            <button type="button" className="round-button" onClick={startMvpVote} disabled={mvpStarting}>{mvpStarting ? 'Opening vote…' : 'Start MVP vote'}</button>
          </div>}
          {isHost && mvpPending && <p>Finish the MVP ballot or close it early to continue.</p>}
          {isHost && !arenaEvolveFlow && !mvpPending && !mvpStarting && <>
            <div className="round-decide">
              <button type="button" onClick={completeGame}>Complete game ✓</button>
              <button type="button" onClick={() => onNextGame(room)}>Next Game ⚔️</button>
              <button type="button" onClick={onChronicles}>The Chronicles</button>
            </div>
            <p>This room stays open until you complete or start the next game.</p>
          </>}
          {!isHost && <>
            {!room.mvpVote && <p>Waiting for host to start next game…</p>}
            <div className="round-choices">
              <button type="button" onClick={onChronicles}>The Chronicles</button>
              <button type="button" onClick={onHome}>Back to home</button>
            </div>
          </>}
        </div>}

        {/* After the final round this records the change. There is no later round to carry it. */}
        {isHost && arenaEvolutionEnabled && round.arena && isResolved && !round.arenaEvolution && (arenaEvolveFlow
          ? <WritingForm kind="arena" from={round.arena} autoFocus error={arenaEvolveError} busy={arenaEvolving} cancelLabel="Never mind"
              onSubmit={({ name, bio, houseRules }) => handleArenaEvolution(name, bio, houseRules || null)}
              onCancel={() => { setArenaEvolveFlow(null); setArenaEvolveError(null) }} />
          : <button type="button" className="round-button" onClick={() => { setArenaEvolveFlow({ stage: 'form' }); setArenaEvolveError(null) }}>🏟️ Evolve arena</button>)}

        {confirmUndo && isHost && <ConfirmPanel label="Undo last round" question={`Undo Round ${room.currentRound}?`} yes="Yes, undo it" onConfirm={() => oneAtATime(undoLastRound)} onCancel={() => setConfirmUndo(false)}>
          <p>This will reverse {round.draw ? 'the draw' : `${round.winner?.name}'s win`} and remove that round from the record.
            {room.mvpVote && ' This also removes the MVP ballot, votes and any MVP credit for this game.'}</p>
        </ConfirmPanel>}
        {confirmEnd && isHost && <ConfirmPanel label="End game early" question="End the game early?" yes="Yes, end it" onConfirm={endGameEarly} onCancel={() => setConfirmEnd(false)}>
          <p>The game will end as no-contest. Unpublished combatants stay unpublished. This can&apos;t be undone.</p>
        </ConfirmPanel>}
        {isHost && !arenaEvolveFlow && <div className="round-corrections">
          {canUndo && !confirmUndo && <button type="button" onClick={() => setConfirmUndo(true)}><Undo2 /> Undo last round</button>}
          {hasMore && !confirmEnd && <button type="button" onClick={() => setConfirmEnd(true)}>End game early</button>}
        </div>}
      </section>
    </>}
  </RoundLayout>
}
