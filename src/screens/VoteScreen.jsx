import { PageBack } from '../components/PageHeader.jsx'
import { confirmLeave, useUnsavedWork } from '../navigation.js'
import { useState, useEffect, useRef } from 'react'
import DevBanner from '../components/DevBanner.jsx'
import RoundChat from '../components/RoundChat.jsx'
import EvolutionForm from '../components/EvolutionForm.jsx'
import ConnectionStatus from '../components/ConnectionStatus.jsx'
import { btn, inp } from '../styles.js'
import MatchupGrid from '../components/MatchupGrid.jsx'
import ArenaPanel from '../components/ArenaPanel.jsx'
import { RoundEvents, RoundHeading, RoundLayout } from '../components/RoundLayout.jsx'
import OwnCombatants from '../components/OwnCombatants.jsx'
import { sget, sset, pickRound, saveRoomVariant, publishCombatants, publishArenas, publishPlaylist, subscribeToRoom, checkCombatantNameExists, getCombatant, trackRoomPresence, getArenaReaction, upsertArenaReaction, deleteArenaReaction, getGroupsForCombatants } from '../supabase.js'
import ContextStrip from '../components/ContextStrip.jsx'
import { uid, canEditCombatant, simulateGameToEnd, applyWinner, applyDraw, applyMerge, toggleReaction, isFinalRound, normalizeRoomSettings, buildEvolutionRound, getCombatantsToPublish, resolveAllAdvanceSelection, totalRoundsFor } from '../gameLogic.js'
import { civilWars, sprungTrap, votingStatus } from '../matchup.js'

// Form for naming a merged combatant. Used both by the host (inline) and
// by the primary owner when the host delegates. Parent bios are shown as
// collapsible reference cards, collapsed by default.
function MergeForm({ parents, primaryOwnerName, hostIsOwner, error, submitting, onSubmit, onDelegate, onBack, onCancel, cancelLabel = 'Cancel' }) {
  const [name,      setName]      = useState('')
  const [bio,       setBio]       = useState('')
  const [mergeNote, setMergeNote] = useState('')
  const [expanded,  setExpanded]  = useState({})
  useUnsavedWork(Boolean(name || bio || mergeNote))

  return (
    <div style={{ padding: '12px 16px 14px', borderTop: '0.5px solid var(--color-border-tertiary)' }}>
      <p style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-text-primary)', margin: '0 0 10px' }}>
        Name the merged combatant
      </p>

      {/* Parent bio reference cards — collapsed by default */}
      {parents.length > 0 && (
        <div style={{ marginBottom: 10 }}>
          {parents.map(c => (
            <div key={c.id} style={{ marginBottom: 6, border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)', overflow: 'hidden' }}>
              <button
                onClick={() => setExpanded(prev => ({ ...prev, [c.id]: !prev[c.id] }))}
                style={{ width: '100%', background: 'var(--color-background-tertiary)', border: 'none', padding: '8px 12px', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: 'var(--color-text-secondary)' }}
              >
                <span>{c.name}</span>
                <span>{expanded[c.id] ? '▲' : '▼'}</span>
              </button>
              {expanded[c.id] && (
                <div style={{ padding: '8px 12px', fontSize: 12, color: 'var(--color-text-secondary)', background: 'var(--color-background-secondary)' }}>
                  {c.bio || <em style={{ color: 'var(--color-text-tertiary)' }}>No bio</em>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)', marginBottom: 3 }}>Name (required)</div>
      <input
        style={{ ...inp(), margin: '0 0 4px', fontSize: 14, borderColor: error ? 'var(--color-border-danger)' : undefined }}
        value={name}
        onChange={e => setName(e.target.value)}
        placeholder="What are they called now?"
        autoFocus
      />
      {error && (
        <p style={{ fontSize: 12, color: 'var(--color-text-danger)', margin: '0 0 8px', lineHeight: 1.4 }}>{error}</p>
      )}

      <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)', marginBottom: 3 }}>Bio</div>
      <textarea
        style={{ ...inp(), margin: '0 0 8px', resize: 'none', height: 64, fontSize: 13, width: '100%' }}
        value={bio}
        onChange={e => setBio(e.target.value)}
        placeholder="What did the combination produce?"
      />

      <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)', marginBottom: 3 }}>Table note <span style={{ fontStyle: 'italic' }}>(optional)</span></div>
      <textarea
        style={{ ...inp(), margin: '0 0 10px', resize: 'none', height: 48, fontSize: 13, width: '100%' }}
        value={mergeNote}
        onChange={e => setMergeNote(e.target.value)}
        placeholder="What was the table's reaction?"
      />

      {!hostIsOwner && onDelegate && (
        <button
          onClick={() => { if (confirmLeave()) onDelegate() }}
          style={{ ...btn('ghost'), width: '100%', fontSize: 13, marginBottom: 8 }}
        >
          Let {primaryOwnerName || 'the owner'} write it
        </button>
      )}

      <div style={{ display: 'flex', gap: 8, marginBottom: onBack ? 6 : 0 }}>
        <button
          onClick={() => onSubmit(name.trim(), bio.trim(), mergeNote.trim() || null)}
          disabled={!name.trim() || submitting}
          style={{ ...btn('primary'), flex: 1, fontSize: 13, padding: '9px' }}
        >
          {submitting ? 'Checking…' : 'Confirm merge ⚡'}
        </button>
        <button onClick={() => { if (confirmLeave()) onCancel() }} style={{ ...btn('ghost'), fontSize: 13, padding: '9px 14px' }}>
          {cancelLabel}
        </button>
      </div>
      {onBack && (
        <button
          onClick={() => { if (confirmLeave()) onBack() }}
          style={{ ...btn('ghost'), width: '100%', fontSize: 12, color: 'var(--color-text-tertiary)', marginTop: 6 }}
        >
          ← Back
        </button>
      )}
    </div>
  )
}

export default function VoteScreen({ room, review, showSheet, playerId, setRoom, isAssistant, onResult, onViewPlayer, onHome, isGuest, onLogin, onDraw, manageRef }) {
  const [simulating, setSimulating] = useState(false)

  // Evolution flow state machine.
  // null                              — no evolution in progress
  // { stage: 'pending', combatantId } — host clicked Evolve, choosing who writes
  // { stage: 'writing', combatantId } — host is filling the form themselves
  const [evolveFlow,       setEvolveFlow]       = useState(null)
  const actionsRef = useRef(null)
  const [evolveError,      setEvolveError]      = useState(null)   // novel-name validation message
  const [evolveSubmitting, setEvolveSubmitting] = useState(false)  // true while name-check is in flight
  const [confirmLeave,     setConfirmLeave]     = useState(false)  // host leaving mid-round
  const [hostOnline,       setHostOnline]       = useState(null)   // null = not yet synced; false = host absent
  const [presentIds,       setPresentIds]       = useState([])
  const [voteNudgeDone,    setVoteNudgeDone]    = useState(false)  // one-time guest nudge after first pick
  const [arenaReaction,    setArenaReaction]    = useState(null)   // 'like' | 'dislike' | null
  const [arenaReacting,    setArenaReacting]    = useState(false)
  const [combatantGroups,  setCombatantGroupsState] = useState({})  // { [combatantId]: [{ id, name }] }

  // Draw / merge flow state machine.
  // null                                                           — no flow in progress
  // { step: 1, selectedIds }                                       — who is drawing?
  // { step: 2, selectedIds }                                       — what happens?
  // { step: 3, selectedIds }                                       — merge or not? (all_advance only)
  // { step: 4, selectedIds, primaryOwnerId }                       — who controls the merge?
  // { step: 5, selectedIds, primaryOwnerId }                       — merge form (host writing)
  const [drawFlow,       setDrawFlow]       = useState(null)
  const [mergeError,     setMergeError]     = useState(null)
  const [mergeSubmitting, setMergeSubmitting] = useState(false)

  const round   = room.rounds[room.currentRound - 1]
  const isHost  = room.host === playerId
  const { allowEvolutions, allowDraws, allowMerges } = normalizeRoomSettings(room.settings)

  useEffect(() => {
    return subscribeToRoom(room, r => {
      if (r.phase === 'ended') return onHome()
      const rd = r.rounds[r.currentRound - 1]
      if (rd?.winner || rd?.draw) {
        setRoom(r); onResult(); return
      }
      setRoom(r)
    })
  }, [room.id, room.currentRound]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    return trackRoomPresence(room.id, playerId, isHost ? 'host' : 'player', {
      onHostStatusChange: setHostOnline,
      onPresenceChange:   setPresentIds,
    })
  }, [room.id, room.host, playerId]) // eslint-disable-line react-hooks/exhaustive-deps

  const arenaId = round?.arena?.id

  useEffect(() => {
    if (!arenaId || !playerId) { setArenaReaction(null); return }
    getArenaReaction(arenaId, playerId).then(setArenaReaction)
  }, [arenaId, playerId])

  useEffect(() => {
    if (!round?.combatants?.length) return
    const ids = round.combatants.map(c => c.id)
    getGroupsForCombatants(ids).then(setCombatantGroupsState)
  }, [round?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  async function handleArenaReaction(value) {
    if (!arenaId || !playerId || arenaReacting) return
    setArenaReacting(true)
    if (arenaReaction === value) {
      await deleteArenaReaction(arenaId, playerId)
      setArenaReaction(null)
    } else {
      await upsertArenaReaction(arenaId, playerId, value)
      setArenaReaction(value)
    }
    setArenaReacting(false)
  }

  // ── Voting ────────────────────────────────────────────────────────────────

  const [picking, setPicking] = useState(false)
  const [pickError, setPickError] = useState('')

  async function loadMatchup() {
    const fresh = await sget('room:' + room.id)
    const current = fresh?.rounds[fresh.currentRound - 1]
    if (!current || current.id !== round.id || current.winner || current.draw || !['voting', 'vote'].includes(fresh.phase)) {
      setPickError('Could not confirm this matchup is still open. Reload before trying again.')
      return null
    }
    return fresh
  }

  async function castReaction(combatantId, emoji) {
    const r = await loadMatchup()
    if (!r) return
    const rd = { ...r.rounds[r.currentRound - 1] }
    rd.playerReactions = toggleReaction(rd.playerReactions, playerId, combatantId, emoji)
    const rounds = [...r.rounds]; rounds[r.currentRound - 1] = rd
    const updated = { ...r, rounds }
    await sset('room:' + r.id, updated)
    setRoom(updated)
  }

  async function castPick(combatantId) {
    if (picking) return
    setPicking(true)
    setPickError('')
    try {
      const updated = await pickRound(room.id, round.id, combatantId)
      setRoom(current => current?._revision > updated._revision ? current : updated)
    } catch (error) {
      setPickError(error.message || 'Could not confirm your pick. Please retry.')
    } finally { setPicking(false) }
  }

  async function confirmWinner(combatantId) {
    const r = await loadMatchup()
    if (!r) return

    const rdIdx  = r.currentRound - 1
    const rd     = r.rounds[rdIdx]
    const winner = rd.combatants.find(c => c.id === combatantId)
    if (!winner) return

    const updatedRound = { ...rd, winner, resolvedAt: Date.now(), picks: { ...(rd.picks || {}), [playerId]: combatantId } }
    // Clear any pending evolution state that may have been set
    delete updatedRound.evolutionPending
    const rounds = [...r.rounds]; rounds[rdIdx] = updatedRound

    const combatants = applyWinner(r, updatedRound, combatantId)
    const updated = { ...r, rounds, combatants, phase: 'battle' }
    // sset raises the shared save alert. Stay on this matchup for a retry.
    try { await sset('room:' + r.id, updated) } catch { return }
    setRoom(updated); onResult()

    ;(async () => {
      if (isFinalRound(r)) {
        const { rosterSize, arenaMode, arenaConfig } = normalizeRoomSettings(r.settings)
        await publishCombatants(getCombatantsToPublish(combatants, rounds, rosterSize), r.id)
        // Publish every arena snapshotted into a round (handles single, random-pool, playlist modes)
        const arenaIds = [...new Set(rounds.filter(rd => rd.arena?.id).map(rd => rd.arena.id))]
        if (arenaIds.length) await publishArenas(arenaIds, r.id)
        if (arenaMode === 'playlist' && arenaConfig?.playlistId) await publishPlaylist(arenaConfig.playlistId)
      }
    })()
  }

  // ── Evolution flow ────────────────────────────────────────────────────────

  // Push evolution authorship to the combatant's owner.
  // Writes evolutionPending to the round so the owner's subscription fires.
  async function pushEvolutionToOwner(winnerId, ownerId) {
    const r = await loadMatchup()
    if (!r) return
    const rdIdx = r.currentRound - 1
    const rounds = [...r.rounds]
    rounds[rdIdx] = { ...r.rounds[rdIdx], evolutionPending: { winnerId, requestedFrom: ownerId } }
    const updated = { ...r, rounds }
    await sset('room:' + r.id, updated)
    setRoom(updated)
    setEvolveFlow(null)
  }

  // Resolves the round as a draw with the given combatant subset and outcome.
  // combatantIds — which combatants drew (all combatant ids for a full draw).
  // drawOutcome  — 'no_advance' (draws stat) or 'all_advance' (wins stat).
  async function confirmDraw(combatantIds, drawOutcome) {
    const r = await loadMatchup()
    if (!r) return
    const rdIdx = r.currentRound - 1
    const rd = r.rounds[rdIdx]
    const updatedRound = { ...rd, draw: { combatantIds }, winner: null, resolvedAt: Date.now() }
    if (drawOutcome === 'all_advance') updatedRound.drawOutcome = drawOutcome
    delete updatedRound.evolutionPending
    delete updatedRound.mergePending
    const rounds = [...r.rounds]; rounds[rdIdx] = updatedRound
    const combatants = applyDraw(r, updatedRound)
    const updated = { ...r, rounds, combatants, phase: 'battle' }
    // sset raises the shared save alert. Stay on this matchup for a retry.
    try { await sset('room:' + r.id, updated) } catch { return }
    setDrawFlow(null)
    setRoom(updated); onResult()

    ;(async () => {
      if (isFinalRound(r)) {
        const { rosterSize, arenaMode, arenaConfig } = normalizeRoomSettings(r.settings)
        await publishCombatants(getCombatantsToPublish(combatants, rounds, rosterSize), r.id)
        // Publish every arena snapshotted into a round (handles single, random-pool, playlist modes)
        const arenaIds = [...new Set(rounds.filter(rd => rd.arena?.id).map(rd => rd.arena.id))]
        if (arenaIds.length) await publishArenas(arenaIds, r.id)
        if (arenaMode === 'playlist' && arenaConfig?.playlistId) await publishPlaylist(arenaConfig.playlistId)
      }
    })()
  }

  // Opens the draw flow for 3+ combatant rounds, or resolves immediately for 2.
  function startDrawFlow() {
    if (round.combatants.length < 3) {
      confirmDraw(round.combatants.map(c => c.id), 'no_advance')
    } else {
      setDrawFlow({ step: 1, selectedIds: round.combatants.map(c => c.id) })
    }
  }

  // ── Merge flow ────────────────────────────────────────────────────────────

  // Returns the primaryOwnerId default for a given set of drawing combatant ids:
  // owner of the combatant with the most wins, first in draw order if tied.
  function defaultPrimaryOwner(selectedIds) {
    const drawers = round.combatants.filter(c => selectedIds.includes(c.id))
    const inRoom  = (ownerId) => {
      const list = room.combatants[ownerId] || []
      return list.find(c => selectedIds.includes(c.id))
    }
    const sorted = [...drawers].sort((a, b) => {
      const wA = (inRoom(a.ownerId)?.wins || 0)
      const wB = (inRoom(b.ownerId)?.wins || 0)
      return wB - wA
    })
    return sorted[0]?.ownerId || drawers[0]?.ownerId
  }

  // Pushes merge naming to the primary owner by writing mergePending to the round.
  async function pushMergeToOwner(fromIds, primaryOwnerId) {
    const r = await loadMatchup()
    if (!r) return
    const rdIdx = r.currentRound - 1
    const rounds = [...r.rounds]
    rounds[rdIdx] = { ...r.rounds[rdIdx], mergePending: { fromIds, primaryOwnerId, requestedFrom: primaryOwnerId } }
    const updated = { ...r, rounds }
    await sset('room:' + r.id, updated)
    setDrawFlow(null)
    setRoom(updated)
  }

  // Clears mergePending and falls back to a plain all_advance draw (no merged combatant).
  async function skipMerge(fromIds) {
    await confirmDraw(fromIds, 'all_advance')
  }

  // Creates the global merged combatant and resolves the round with round.merge.
  async function handleMerge(fromIds, primaryOwnerId, newName, newBio, mergeNote, authorId) {
    setMergeSubmitting(true)
    setMergeError(null)
    try {
    const nameTaken = await checkCombatantNameExists(newName)
    if (nameTaken) {
      setMergeError(`"${newName}" already exists — the merged combatant must have a new name.`)
      return
    }

    const r = await loadMatchup()
    if (!r) return
    const rdIdx = r.currentRound - 1
    const rd    = r.rounds[rdIdx]

    const parents = fromIds.map(id => rd.combatants.find(c => c.id === id)).filter(Boolean)
    const primaryParent = parents.find(c => c.ownerId === primaryOwnerId) || parents[0]
    const coParents     = parents.filter(c => c.id !== primaryParent.id)

    // Fetch all parent global records to compute accurate lineage (generation, rootId).
    const globalParents = await Promise.all(parents.map(c => getCombatant(c.id)))
    const globalPrimary = globalParents.find(g => g?.id === primaryParent.id)
    const maxGen        = Math.max(...globalParents.map(g => g?.lineage?.generation || 0))
    const lineage = {
      rootId:      globalPrimary?.lineage?.rootId || primaryParent.id,
      parentId:    primaryParent.id,
      coParentIds: coParents.map(c => c.id),
      generation:  maxGen + 1,
      bornFrom: {
        type:         'merge',
        parentNames:  parents.map(c => c.name),
        parentIds:    fromIds,
        roundNumber:  rd.number,
        gameCode:     r.code,
        parentName:   primaryParent.name,
        opponentName: null,
      },
    }

    const newId = uid()
    const variant = {
      id: newId, name: newName, bio: newBio || '',
      ownerId: primaryParent.ownerId, ownerName: primaryParent.ownerName, lineage,
    }

    const merge = {
      fromIds,
      fromNames:        parents.map(c => c.name),
      toId:             newId,
      toName:           newName,
      toBio:            newBio || '',
      primaryOwnerId:   primaryParent.ownerId,
      primaryOwnerName: primaryParent.ownerName,
      coOwnerIds:       coParents.map(c => c.ownerId),
      coOwnerNames:     coParents.map(c => c.ownerName),
      authorId,
      mergeNote:        mergeNote || null,
    }

    const updatedRound = {
      ...rd,
      draw:        { combatantIds: fromIds },
      drawOutcome: 'all_advance',
      merge,
      winner:      null,
      resolvedAt:  Date.now(),
    }
    delete updatedRound.evolutionPending
    delete updatedRound.mergePending

    const rounds     = [...r.rounds]; rounds[rdIdx] = updatedRound
    const combatants = applyMerge(r, updatedRound)
    const updated    = { ...r, rounds, combatants, phase: 'battle' }
    await saveRoomVariant(updated, variant)
    setDrawFlow(null)
    setRoom(updated); onResult()

    ;(async () => {
      if (isFinalRound(r)) {
        const { rosterSize, arenaMode, arenaConfig } = normalizeRoomSettings(r.settings)
        await publishCombatants(getCombatantsToPublish(combatants, rounds, rosterSize), r.id)
        // Publish every arena snapshotted into a round (handles single, random-pool, playlist modes)
        const arenaIds = [...new Set(rounds.filter(rd => rd.arena?.id).map(rd => rd.arena.id))]
        if (arenaIds.length) await publishArenas(arenaIds, r.id)
        if (arenaMode === 'playlist' && arenaConfig?.playlistId) await publishPlaylist(arenaConfig.playlistId)
      }
    })()
    } finally { setMergeSubmitting(false) }
  }

  // Host skips evolution — clears pending state and confirms win normally.
  async function skipEvolution(winnerId) {
    setEvolveFlow(null)
    // confirmWinner re-fetches and clears evolutionPending via delete in updatedRound
    await confirmWinner(winnerId)
  }

  // Core evolution handler — called when either host or owner submits the form.
  // Validates that the proposed name is novel (not an existing published combatant),
  // then creates the global variant and wires the round record.
  async function handleEvolution(winnerId, newName, newBio, authorId) {
    setEvolveSubmitting(true)
    setEvolveError(null)
    try {
    const nameTaken = await checkCombatantNameExists(newName)
    if (nameTaken) {
      setEvolveError(`"${newName}" already exists — evolution must be a new entry.`)
      return
    }
    const r = await loadMatchup()
    if (!r) return

    const rdIdx  = r.currentRound - 1
    const rd     = r.rounds[rdIdx]
    const winner = rd.combatants.find(c => c.id === winnerId)
    if (!winner) return

    const newId   = uid()
    const ownerId = winner.ownerId
    const opponent = rd.combatants.find(c => c.id !== winnerId)

    // Fetch the global record to get accurate lineage — the in-room combatant
    // is built from the draft and does not carry lineage data. Without this,
    // a gen1 combatant would produce a gen1 variant instead of gen2, and the
    // rootId would point to the wrong ancestor.
    const globalWinner = await getCombatant(winner.id)
    const lineage = {
      rootId:     globalWinner?.lineage?.rootId || winner.id,
      parentId:   winner.id,
      generation: (globalWinner?.lineage?.generation || 0) + 1,
      // bornFrom is the permanent record of what caused this evolution.
      // Stored on the combatant so the story is self-contained in the DB.
      bornFrom: {
        opponentName: opponent?.name  || null,
        opponentId:   opponent?.id    || null,
        roundNumber:  rd.number,
        gameCode:     r.code,
        parentName:   winner.name,
      },
    }

    // bornFrom is required — it's the lineage link that powers buildChainEvolutionStory.
    // Never omit it. Without opponentName the evolution narrative is half a story;
    // without roundNumber / gameCode / parentName the record can't be reconstructed.
    const bf = lineage.bornFrom
    if (!bf || !bf.opponentName || !bf.roundNumber || !bf.gameCode || !bf.parentName) {
      throw new Error(
        `createVariantCombatant: lineage.bornFrom is incomplete — ` +
        `opponentName=${bf?.opponentName}, roundNumber=${bf?.roundNumber}, ` +
        `gameCode=${bf?.gameCode}, parentName=${bf?.parentName}`
      )
    }

    // Create the global combatant record for the variant.
    // If no new bio was written, fall back to the original's bio so the variant
    // isn't blank — the original's bio is preserved separately on room.combatants.
    const variantBio = newBio || winner.bio || ''
    const variant = {
      id: newId, name: newName, bio: variantBio,
      ownerId, ownerName: winner.ownerName, lineage,
    }

    // Apply win/loss to the original. The draft roster is immutable — the variant
    // does not replace the original in any future round of this game. It enters
    // play only in a heritage "next game" draft as a prevWinner prerequisite.
    const finalCombatants = applyWinner(r, { ...rd, winner }, winnerId)

    // Evolution record is fully self-contained so downstream consumers (App.jsx
    // handleHostNextGame, DraftScreen substitutions) don't need to dig into
    // room.combatants to find variant data.
    const finalRound = buildEvolutionRound(rd, winnerId, newId, newName, variantBio, authorId, playerId)

    const rounds = [...r.rounds]; rounds[rdIdx] = finalRound

    const updated = { ...r, rounds, combatants: finalCombatants, phase: 'battle' }
    await saveRoomVariant(updated, variant)
    setEvolveFlow(null)
    setRoom(updated); onResult()

    ;(async () => {
      if (isFinalRound(r)) {
        const { rosterSize, arenaMode, arenaConfig } = normalizeRoomSettings(r.settings)
        await publishCombatants(getCombatantsToPublish(finalCombatants, rounds, rosterSize), r.id)
        // Publish every arena snapshotted into a round (handles single, random-pool, playlist modes)
        const arenaIds = [...new Set(rounds.filter(rd => rd.arena?.id).map(rd => rd.arena.id))]
        if (arenaIds.length) await publishArenas(arenaIds, r.id)
        if (arenaMode === 'playlist' && arenaConfig?.playlistId) await publishPlaylist(arenaConfig.playlistId)
      }
    })()
    } finally { setEvolveSubmitting(false) }
  }

  async function simulateToEnd() {
    setSimulating(true)
    const r = await loadMatchup()
    if (!r) { setSimulating(false); return }
    const updated = simulateGameToEnd(r)
    await sset('room:' + r.id, updated)
    setRoom(updated); setSimulating(false); onResult()
  }

  async function sendChat(text) {
    const r = await loadMatchup()
    if (!r) return
    const rd = { ...r.rounds[r.currentRound - 1] }
    const sender = r.players.find(p => p.id === playerId)
    rd.chat = [...(rd.chat || []), { playerId, playerName: sender?.name || '?', text, ts: Date.now() }]
    const rounds = [...r.rounds]; rounds[r.currentRound - 1] = rd
    const updated = { ...r, rounds }
    await sset('room:' + r.id, updated)
    setRoom(updated)
    return true
  }

  // ── Derived values ────────────────────────────────────────────────────────

  if (!round) return null
  const myPick         = round.picks?.[playerId]
  const { anonymousCombatants: anonymous, blindVoting } = normalizeRoomSettings(room.settings)
  const voting         = votingStatus(round, room.players, { blindVoting })
  const pickedCombatant   = round.combatants.find(c => c.id === myPick)
  const evolvingCombatant = evolveFlow && round.combatants.find(c => c.id === evolveFlow.combatantId)
  const evolutionPending = round.evolutionPending || null
  const mergePending     = round.mergePending     || null

  // The combatant whose evolution the current player has been asked to write
  const ownerPromptWinner = evolutionPending?.requestedFrom === playerId
    ? round.combatants.find(c => c.id === evolutionPending.winnerId)
    : null

  // Name of the owner the host is waiting on (for the host waiting state)
  const waitingOwnerName = (isHost || isAssistant) && evolutionPending && evolutionPending.requestedFrom !== playerId
    ? room.players.find(p => p.id === evolutionPending.requestedFrom)?.name || 'the owner'
    : null

  // Merge delegation: owner prompted to name the merged combatant
  const mergeOwnerPrompt = mergePending?.requestedFrom === playerId ? mergePending : null
  // Host waiting state for merge delegation
  const waitingMergeOwnerName = (isHost || isAssistant) && mergePending && mergePending.requestedFrom !== playerId
    ? room.players.find(p => p.id === mergePending.requestedFrom)?.name || 'the owner'
    : null

  // ── Render ────────────────────────────────────────────────────────────────

  const sidebar = <>
    <section className="round-card">
      <h3>The table</h3>
      <ConnectionStatus players={room.players} presentIds={presentIds} isHost={isHost} roomCode={room.code} pickedIds={voting.pickedIds} stacked />
      <div className="round-manage" ref={manageRef} />
    </section>
    <details className="round-card" open>
      <summary>Round chat{round.chat?.length > 0 && ` (${round.chat.length})`}</summary>
      <RoundChat key={round.id} messages={round.chat} onSend={sendChat} />
    </details>
    <OwnCombatants room={room} playerId={playerId} onDraw={onDraw} />
  </>

  return (
    <RoundLayout sidebar={sidebar}>
      <PageBack onClick={isHost ? () => setConfirmLeave(true) : onHome} home />
      {room.devMode && <DevBanner />}
      {room.devMode && (
        <button onClick={simulateToEnd} disabled={simulating} style={{ ...btn('ghost'), width: '100%', fontSize: 13, color: 'var(--color-text-warning)' }}>
          {simulating ? 'Simulating…' : '🧪 Simulate to end of game'}
        </button>
      )}
      <RoundHeading number={round.number} total={totalRoundsFor(room)} voting={voting} spectators={room.spectators} onReview={review} />

      {confirmLeave && (
        <div className="round-notice" data-tone="warning">
          <p style={{ margin: '0 0 10px', fontWeight: 500 }}>Players are waiting — leave anyway?</p>
          <p style={{ fontSize: 12, margin: '0 0 10px' }}>The round will stay open. Players won't be able to advance until you return and confirm a result.</p>
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={onHome} style={{ ...btn('ghost'), flex: 2, fontSize: 13, padding: '8px', color: 'var(--color-text-warning)', borderColor: 'var(--color-border-warning)' }}>Leave anyway</button>
            <button onClick={() => setConfirmLeave(false)} style={{ ...btn('ghost'), flex: 1, fontSize: 13, padding: '8px' }}>Stay</button>
          </div>
        </div>
      )}
      {!isHost && hostOnline === false && <div className="round-notice">Host is out of the room</div>}
      {/* The form itself is below the arena, so point to it from the top. */}
      {(ownerPromptWinner || (mergeOwnerPrompt && !isHost)) && (
        <div className="round-notice" data-tone="info">
          <span>⚡ {ownerPromptWinner ? <>The host asked how this win changed <strong>{ownerPromptWinner.name}</strong>.</> : 'The host asked you to name the merged combatant.'}</span>
          <button type="button" className="round-button" onClick={() => {
            actionsRef.current.scrollIntoView()
            actionsRef.current.querySelector('input')?.focus()
          }}>Go to the form</button>
        </div>
      )}

      <RoundEvents trap={sprungTrap(round, room.players)} anonymous={anonymous} wars={civilWars(round.combatants, combatantGroups)} />
      {pickError && <p role="alert">{pickError}</p>}

      <MatchupGrid key={round.id} combatants={round.combatants} players={room.players} playerId={playerId}
        anonymous={anonymous} reactions={round.playerReactions} voting={voting} myPick={myPick}
        lockedId={evolvingCombatant?.id} groups={combatantGroups}
        onVote={castPick} onReact={castReaction} onRecord={showSheet}
        canEdit={c => canEditCombatant(c.ownerId, playerId, room.host) && c.id !== evolvingCombatant?.id}
        onEdit={c => showSheet(c, 'edit', round.id)} onViewPlayer={onViewPlayer} />

      <ArenaPanel arena={round.arena} reaction={arenaReaction} busy={arenaReacting}
        onReact={arenaId && playerId ? handleArenaReaction : undefined} />
      <ContextStrip room={room} live />

      <section ref={actionsRef} className="round-actions" aria-label="Round decisions">
      {/* ── Host: confirm or evolve the picked combatant ─────────────────── */}
      {(isHost || isAssistant) && pickedCombatant && !evolutionPending && !mergePending && !evolvingCombatant && (
        <div className="round-decide">
          <button type="button" onClick={() => confirmWinner(pickedCombatant.id)}>Confirm {pickedCombatant.name} as winner</button>
          {isHost && allowEvolutions && <button type="button" onClick={() => setEvolveFlow({
            stage:       pickedCombatant.ownerId === playerId ? 'writing' : 'pending',
            combatantId: pickedCombatant.id,
          })}>Evolve ⚡</button>}
        </div>
      )}

      {/* Evolve: choice step (host ≠ owner) */}
      {isHost && evolvingCombatant && evolveFlow.stage === 'pending' && (
        <div className="round-panel" style={{ padding: '14px 16px' }}>
          <p style={{ margin: '0 0 10px' }}>
            This win changed <strong>{evolvingCombatant.name}</strong>. Who writes what they became?
          </p>
          <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
            <button
              onClick={() => setEvolveFlow({ stage: 'writing', combatantId: evolvingCombatant.id })}
              style={{ ...btn('primary'), flex: 1, fontSize: 13, padding: '8px' }}
            >
              I'll write it
            </button>
            <button
              onClick={() => pushEvolutionToOwner(evolvingCombatant.id, evolvingCombatant.ownerId)}
              style={{ ...btn(), flex: 1, fontSize: 13, padding: '8px' }}
            >
              Let {room.players.find(p => p.id === evolvingCombatant.ownerId)?.name || 'them'} write it
            </button>
          </div>
          <button onClick={() => setEvolveFlow(null)} style={{ ...btn('ghost'), width: '100%', fontSize: 12, color: 'var(--color-text-tertiary)' }}>
            Cancel
          </button>
        </div>
      )}

      {/* Evolve: writing form (host writes) */}
      {isHost && evolvingCombatant && evolveFlow.stage === 'writing' && (
        <div className="round-panel">
          <EvolutionForm
            key={evolvingCombatant.id}
            winner={evolvingCombatant}
            onSubmit={(name, bio) => handleEvolution(evolvingCombatant.id, name, bio, playerId)}
            onCancel={() => { setEvolveFlow(null); setEvolveError(null) }}
            error={evolveError}
            submitting={evolveSubmitting}
          />
        </div>
      )}

      {/* ── Host: waiting for owner to write ──────────────────────────────── */}
      {waitingOwnerName && (
        <div style={{ padding: '14px 16px', background: 'var(--surface-card)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-lg)' }}>
          <p style={{ fontSize: 14, color: 'var(--color-text-secondary)', margin: '0 0 10px' }}>
            ⚡ Waiting for <strong>{waitingOwnerName}</strong> to write the evolution…
          </p>
          <button
            onClick={() => skipEvolution(evolutionPending.winnerId)}
            style={{ ...btn('ghost'), width: '100%', fontSize: 13, color: 'var(--color-text-tertiary)' }}
          >
            Skip — just confirm the win
          </button>
        </div>
      )}

      {/* ── Owner: prompted to write their combatant's evolution ──────────── */}
      {ownerPromptWinner && (
        <div style={{ background: 'var(--surface-card)', border: '1.5px solid var(--color-border-info)', borderRadius: 'var(--border-radius-lg)', overflow: 'hidden' }}>
          <div style={{ padding: '12px 16px', background: 'var(--color-background-info)' }}>
            <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-text-info)' }}>⚡ Your combatant just won</div>
            <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginTop: 2 }}>The host wants to know — how did this change <strong>{ownerPromptWinner.name}</strong>?</div>
            <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)', marginTop: 4 }}>Decline to keep the win without an evolution.</div>
          </div>
          <EvolutionForm
            winner={ownerPromptWinner}
            onSubmit={(name, bio) => handleEvolution(evolutionPending.winnerId, name, bio, playerId)}
            onCancel={() => { skipEvolution(evolutionPending.winnerId); setEvolveError(null) }}
            cancelLabel="Decline evolution"
            error={evolveError}
            submitting={evolveSubmitting}
          />
        </div>
      )}

      {/* ── Status lines ─────────────────────────────────────────────────── */}
      {!isHost && myPick && !ownerPromptWinner && (
        <p style={{ textAlign: 'center', color: 'var(--color-text-secondary)', fontSize: 13 }}>Pick registered — waiting for host to confirm.</p>
      )}
      {!isHost && myPick && isGuest && !voteNudgeDone && (
        <p style={{ fontSize: 12, color: 'var(--color-text-tertiary)', textAlign: 'center', margin: '6px 0 0' }}>
          Playing as guest — your vote might not follow you if you switch devices.{' '}
          <button onClick={() => { setVoteNudgeDone(true); onLogin?.() }} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--color-text-info)', fontSize: 12, cursor: 'pointer', textDecoration: 'underline' }}>Log in →</button>
          {' '}<button onClick={() => setVoteNudgeDone(true)} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--color-text-tertiary)', fontSize: 12, cursor: 'pointer' }}>✕</button>
        </p>
      )}
      {isHost && !myPick && !evolvingCombatant && !evolutionPending && (
        <p style={{ textAlign: 'center', color: 'var(--color-text-tertiary)', fontSize: 13 }}>Vote for a combatant, then confirm the winner here.</p>
      )}

      {/* ── Declare draw (host only, no evolution in progress) ───────────── */}
      {(isHost || isAssistant) && allowDraws && !evolvingCombatant && !evolutionPending && !drawFlow && !mergePending && (
        <button onClick={startDrawFlow} style={{ ...btn('ghost'), width: '100%', fontSize: 13, marginTop: 8, color: 'var(--color-text-tertiary)', borderColor: 'var(--color-border-tertiary)' }}>
          🤝 Declare draw
        </button>
      )}

      {/* ── Draw flow: step 1 — who is drawing? (3+ combatants only) ─────── */}
      {(isHost || isAssistant) && !evolvingCombatant && !evolutionPending && drawFlow?.step === 1 && (
        <div style={{ padding: '14px 16px', background: 'var(--surface-card)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-lg)' }}>
          <p style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-text-primary)', margin: '0 0 10px' }}>Who is drawing?</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
            {round.combatants.map(c => {
              const selected = drawFlow.selectedIds.includes(c.id)
              return (
                <button
                  key={c.id}
                  onClick={() => {
                    const next = selected
                      ? drawFlow.selectedIds.filter(id => id !== c.id)
                      : [...drawFlow.selectedIds, c.id]
                    setDrawFlow({ ...drawFlow, selectedIds: next })
                  }}
                  style={{ ...btn(selected ? 'primary' : 'ghost'), textAlign: 'left', fontSize: 14, padding: '10px 14px' }}
                >
                  {selected ? '✓ ' : ''}{c.name}
                </button>
              )
            })}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              onClick={() => setDrawFlow({ step: 2, selectedIds: drawFlow.selectedIds })}
              disabled={drawFlow.selectedIds.length < 2}
              style={{ ...btn('primary'), flex: 2, fontSize: 13, padding: '8px' }}
            >
              Next →
            </button>
            <button onClick={() => setDrawFlow(null)} style={{ ...btn('ghost'), flex: 1, fontSize: 13, padding: '8px' }}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* ── Draw flow: step 2 — what happens? ────────────────────────────── */}
      {(isHost || isAssistant) && !evolvingCombatant && !evolutionPending && drawFlow?.step === 2 && (
        <div style={{ padding: '14px 16px', background: 'var(--surface-card)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-lg)' }}>
          <p style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-text-primary)', margin: '0 0 4px' }}>What happens?</p>
          <p style={{ fontSize: 12, color: 'var(--color-text-tertiary)', margin: '0 0 12px' }}>
            {drawFlow.selectedIds.map(id => round.combatants.find(c => c.id === id)?.name).filter(Boolean).join(' & ')} drew.
          </p>
          <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
            <button
              onClick={() => confirmDraw(drawFlow.selectedIds, 'no_advance')}
              style={{ ...btn('ghost'), flex: 1, fontSize: 13, padding: '10px 8px' }}
            >
              Neither advances
            </button>
            <button
              onClick={() => {
                const resolution = resolveAllAdvanceSelection(drawFlow.selectedIds, allowMerges && !isAssistant)
                if (resolution.type === 'prompt_merge') {
                  setDrawFlow(resolution.drawFlow)
                } else {
                  confirmDraw(resolution.combatantIds, resolution.drawOutcome)
                }
              }}
              style={{ ...btn(), flex: 1, fontSize: 13, padding: '10px 8px' }}
            >
              All advance
            </button>
          </div>
          <button
            onClick={() => setDrawFlow({ step: 1, selectedIds: drawFlow.selectedIds })}
            style={{ ...btn('ghost'), width: '100%', fontSize: 12, color: 'var(--color-text-tertiary)', marginBottom: 4 }}
          >
            ← Back
          </button>
          <button onClick={() => setDrawFlow(null)} style={{ ...btn('ghost'), width: '100%', fontSize: 12, color: 'var(--color-text-tertiary)' }}>
            Cancel
          </button>
        </div>
      )}

      {/* ── Draw flow: step 3 — merge or not? (all_advance) ──────────────── */}
      {isHost && !evolvingCombatant && !evolutionPending && drawFlow?.step === 3 && (
        <div style={{ padding: '14px 16px', background: 'var(--surface-card)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-lg)' }}>
          <p style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-text-primary)', margin: '0 0 4px' }}>Merge into a new combatant?</p>
          <p style={{ fontSize: 12, color: 'var(--color-text-tertiary)', margin: '0 0 12px' }}>
            {drawFlow.selectedIds.map(id => round.combatants.find(c => c.id === id)?.name).filter(Boolean).join(' & ')} all advance.
          </p>
          <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
            <button
              onClick={() => setDrawFlow({ step: 4, selectedIds: drawFlow.selectedIds, primaryOwnerId: defaultPrimaryOwner(drawFlow.selectedIds) })}
              style={{ ...btn('primary'), flex: 1, fontSize: 13, padding: '10px 8px' }}
            >
              Merge ⚡
            </button>
            <button
              onClick={() => confirmDraw(drawFlow.selectedIds, 'all_advance')}
              style={{ ...btn('ghost'), flex: 1, fontSize: 13, padding: '10px 8px' }}
            >
              No merge, all just win
            </button>
          </div>
          <button
            onClick={() => setDrawFlow({ step: 2, selectedIds: drawFlow.selectedIds })}
            style={{ ...btn('ghost'), width: '100%', fontSize: 12, color: 'var(--color-text-tertiary)', marginBottom: 4 }}
          >
            ← Back
          </button>
          <button onClick={() => setDrawFlow(null)} style={{ ...btn('ghost'), width: '100%', fontSize: 12, color: 'var(--color-text-tertiary)' }}>
            Cancel
          </button>
        </div>
      )}

      {/* ── Draw flow: step 4 — who controls the merged combatant? ───────── */}
      {isHost && !evolvingCombatant && !evolutionPending && drawFlow?.step === 4 && (() => {
        const drawers = round.combatants.filter(c => drawFlow.selectedIds.includes(c.id))
        return (
          <div style={{ padding: '14px 16px', background: 'var(--surface-card)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-lg)' }}>
            <p style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-text-primary)', margin: '0 0 4px' }}>Who controls the merged combatant?</p>
            <p style={{ fontSize: 12, color: 'var(--color-text-tertiary)', margin: '0 0 12px' }}>Co-owners are credited but don't get a draft slot from this merge.</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
              {drawers.map(c => {
                const owner    = room.players.find(p => p.id === c.ownerId)
                const selected = drawFlow.primaryOwnerId === c.ownerId
                return (
                  <button
                    key={c.ownerId}
                    onClick={() => setDrawFlow({ ...drawFlow, primaryOwnerId: c.ownerId })}
                    style={{ ...btn(selected ? 'primary' : 'ghost'), textAlign: 'left', fontSize: 14, padding: '10px 14px' }}
                  >
                    {selected ? '✓ ' : ''}{owner?.name || c.ownerName} <span style={{ fontSize: 12, color: selected ? undefined : 'var(--color-text-tertiary)' }}>({c.name})</span>
                  </button>
                )
              })}
            </div>
            <button
              onClick={() => setDrawFlow({ step: 5, selectedIds: drawFlow.selectedIds, primaryOwnerId: drawFlow.primaryOwnerId })}
              style={{ ...btn('primary'), width: '100%', fontSize: 13, padding: '8px', marginBottom: 8 }}
            >
              Next →
            </button>
            <button
              onClick={() => setDrawFlow({ step: 3, selectedIds: drawFlow.selectedIds })}
              style={{ ...btn('ghost'), width: '100%', fontSize: 12, color: 'var(--color-text-tertiary)', marginBottom: 4 }}
            >
              ← Back
            </button>
            <button onClick={() => setDrawFlow(null)} style={{ ...btn('ghost'), width: '100%', fontSize: 12, color: 'var(--color-text-tertiary)' }}>
              Cancel
            </button>
          </div>
        )
      })()}

      {/* ── Draw flow: step 5 — merge form (host writes) ─────────────────── */}
      {isHost && !evolvingCombatant && !evolutionPending && drawFlow?.step === 5 && (() => {
        const parents         = round.combatants.filter(c => drawFlow.selectedIds.includes(c.id))
        const primaryOwner    = room.players.find(p => p.id === drawFlow.primaryOwnerId)
        const hostIsOwner     = drawFlow.primaryOwnerId === playerId
        return (
          <MergeForm
            parents={parents}
            primaryOwnerName={primaryOwner?.name || ''}
            hostIsOwner={hostIsOwner}
            error={mergeError}
            submitting={mergeSubmitting}
            onSubmit={(name, bio, note) => handleMerge(drawFlow.selectedIds, drawFlow.primaryOwnerId, name, bio, note, playerId)}
            onDelegate={() => pushMergeToOwner(drawFlow.selectedIds, drawFlow.primaryOwnerId)}
            onBack={() => setDrawFlow({ step: 4, selectedIds: drawFlow.selectedIds, primaryOwnerId: drawFlow.primaryOwnerId })}
            onCancel={() => { setDrawFlow(null); setMergeError(null) }}
          />
        )
      })()}

      {/* ── Merge delegation: host waiting for owner ──────────────────────── */}
      {(isHost || isAssistant) && mergePending && waitingMergeOwnerName && (
        <div style={{ padding: '14px 16px', background: 'var(--surface-card)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-lg)' }}>
          <p style={{ fontSize: 14, color: 'var(--color-text-secondary)', margin: '0 0 10px' }}>
            ⚡ Waiting for <strong>{waitingMergeOwnerName}</strong> to name the merged combatant…
          </p>
          <button
            onClick={() => skipMerge(mergePending.fromIds)}
            style={{ ...btn('ghost'), width: '100%', fontSize: 13, color: 'var(--color-text-tertiary)', marginBottom: 6 }}
          >
            Skip merge — all just win
          </button>
        </div>
      )}

      {/* ── Merge delegation: owner prompted to name the merge ────────────── */}
      {mergeOwnerPrompt && !isHost && (() => {
        const parents = round.combatants.filter(c => mergeOwnerPrompt.fromIds.includes(c.id))
        return (
          <div style={{ background: 'var(--surface-card)', border: '1.5px solid var(--color-border-info)', borderRadius: 'var(--border-radius-lg)', overflow: 'hidden' }}>
            <div style={{ padding: '12px 16px', background: 'var(--color-background-info)' }}>
              <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-text-info)' }}>⚡ Your combatants are merging</div>
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginTop: 2 }}>The host wants you to name the merged combatant.</div>
            </div>
            <MergeForm
              parents={parents}
              primaryOwnerName={room.players.find(p => p.id === playerId)?.name || ''}
              hostIsOwner={true}
              error={mergeError}
              submitting={mergeSubmitting}
              onSubmit={(name, bio, note) => handleMerge(mergeOwnerPrompt.fromIds, mergeOwnerPrompt.primaryOwnerId, name, bio, note, playerId)}
              onDelegate={null}
              onBack={null}
              onCancel={() => skipMerge(mergeOwnerPrompt.fromIds)}
              cancelLabel="Decline — all just win"
            />
          </div>
        )
      })()}

      </section>
    </RoundLayout>
  )
}
