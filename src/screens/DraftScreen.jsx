import { FlaskConical, X } from 'lucide-react'
import { PageBack } from '../components/PageHeader.jsx'
import { useUnsavedWork } from '../navigation.js'
import ConnectionStatus from '../components/ConnectionStatus.jsx'
import { useState, useEffect, useRef } from 'react'
import Screen from '../components/Screen.jsx'
import { ConfirmPanel } from '../components/ConfirmPrompt.jsx'
import AvatarWithHover from '../components/AvatarWithHover.jsx'
import Pill from '../components/Pill.jsx'
import DevBanner from '../components/DevBanner.jsx'
import ContextStrip from '../components/ContextStrip.jsx'
import FighterAutocomplete from '../components/FighterAutocomplete.jsx'
import DrawPortrait from '../components/DrawPortrait.jsx'
import PortraitEditor from '../components/PortraitSheet.jsx'
import { draftSlot, heldPortraits, useHeldPortraits } from '../heldPortraits.js'
import OwnCombatants from '../components/OwnCombatants.jsx'
import CombatantStatsPill from '../components/CombatantStatsPill.jsx'
import { btn, inp } from '../styles.js'
import { sget, sset, trackRoomPresence, removeDraftPlayer, upsertGlobalCombatant, subscribeToRoom, getHeritageChain, getCombatantsByIds, getPlayerStashedCombatants, createWorkshopCombatant, openRoomBallot } from '../supabase.js'
import VotingPanel from '../components/VotingPanel.jsx'
import {
  uid, ownerLabel, slotMatchesPrevWinner, areAllPrevWinnersPlaced,
  getUnplacedWinners, prepareDraftLock, findConflictingDraftSlots, isDraftComplete,
  getReadyPlayerCount, canForceStart, DEV_ROSTER_NAMES, DEV_ROSTER_BIOS,
  normalizeRoomSettings,
} from '../gameLogic.js'
import { getSeriesEvolutionNominees } from '../awards.js'
import { buildActiveFormMap } from '../lineage.js'

export default function DraftScreen({ room, playerId, setRoom, onDone, onDraw, holding, isGuest, onLogin, onBack, onHome, onEndSeries }) {
  const { rosterSize, arenaMode, arenaConfig } = normalizeRoomSettings(room.settings)
  // substitutions: { [originalId]: combatant } — active-form overrides for heritage games
  const [substitutions, setSubstitutions] = useState({})
  // stashedCombatants: logged-in player's private stash — shown only in their own autocomplete
  const [stashedCombatants, setStashedCombatants] = useState([])
  const myPlayer = room.players.find(p => p.id === playerId)
  const existing = room.combatants[playerId] || []
  const savedDraft = existing.length === 0 ? (room.drafts?.[playerId] ?? null) : null
  const [names, setNames] = useState(() => Array(rosterSize).fill('').map((_, i) => existing[i]?.name || savedDraft?.names?.[i] || ''))
  const [bios,  setBios]  = useState(() => Array(rosterSize).fill('').map((_, i) => existing[i]?.bio  || savedDraft?.bios?.[i]  || ''))
  const [globalIds, setGlobalIds] = useState(() => Array(rosterSize).fill(null).map((_, i) => existing[i]?.id || savedDraft?.globalIds?.[i] || null))
  const [traps, setTraps] = useState(() => Array(rosterSize).fill(null).map((_, i) => existing[i]?.trapTarget || savedDraft?.traps?.[i] || null))
  const [trapPickerFor, setTrapPickerFor] = useState(null) // slot index with picker open, or null
  // stashSourceIds[i]: the global id of the stash item that was loaded into slot i.
  // Persists even if the user edits the name (which clears globalIds[i]), so "Stash"
  // can update the original record rather than create a duplicate.
  const [stashSourceIds, setStashSourceIds] = useState(() => Array(rosterSize).fill(null).map((_, i) => savedDraft?.stashSourceIds?.[i] || null))
  const [confirmClearFor, setConfirmClearFor] = useState(null) // slot index showing clear confirm, or null
  const [stashing, setStashing] = useState(false)
  const stashIds = useRef([]) // one new ID per slot, so a retry cannot create a second combatant
  const [submitting, setSubmitting] = useState(false)
  const [lockFailed, setLockFailed] = useState(false)
  const [conflictSlots, setConflictSlots] = useState([])
  const attemptedRoster = useRef([])
  const [submitted, setSubmitted] = useState(existing.length === rosterSize)
  const [forceStarting, setForceStarting] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState(false)
  // playerId being confirmed for kick, or null
  const [confirmKick, setConfirmKick] = useState(null)
  // Series awards: chain of completed rooms, loaded for heritage games
  const [seriesChain, setSeriesChain] = useState(null)
  const [bestCombatantStarting, setBestCombatantStarting] = useState(false)
  const [bestEvolutionStarting, setBestEvolutionStarting] = useState(false)
  const isHost = room.host === playerId
  const [presentIds, setPresentIds] = useState(null)
  useEffect(() => trackRoomPresence(room.id, playerId, isHost ? 'host' : 'player', {
    onPresenceChange: setPresentIds,
  }), [room.id, playerId, isHost])
  const connections = <ConnectionStatus players={room.players} presentIds={presentIds} isHost={isHost} roomCode={room.id} />
  const isSeries = !!room.prevRoomId
  const isSeriesOwner = (room.seriesOwnerId || room.host) === playerId
  const canClose = isSeries ? isSeriesOwner : isHost
  const cancelLabel = isSeries ? 'End series' : 'Cancel game'
  const cancelBody  = isSeries
    ? 'This draft will be discarded. The completed games will remain in history and can be continued later.'
    : 'This draft will be discarded. Any combatants already submitted won\'t be published.'

  const saveTimer = useRef(null)
  const [saveStatus, setSaveStatus] = useState(savedDraft ? 'restored' : null)
  const [savedFields, setSavedFields] = useState({ names, bios, globalIds, traps, stashSourceIds })
  const dirty = names !== savedFields.names || bios !== savedFields.bios || globalIds !== savedFields.globalIds ||
    traps !== savedFields.traps || stashSourceIds !== savedFields.stashSourceIds
  // Finished drawings wait on this device until their combatant is stashed or the roster is locked.
  const { find } = useHeldPortraits(playerId)
  const held = names.map((_, i) => find(draftSlot(room.id, i)))
  useUnsavedWork(!submitted && (dirty || held.some(drawing => drawing?.isStored === false)))
  const removeDrawing = i => heldPortraits.release(playerId, draftSlot(room.id, i))

  // Other players' prev winners — the pool of valid trap targets
  const otherPrevWinners = Object.entries(room.prevWinners || {})
    .filter(([ownerId]) => ownerId !== playerId)
    .flatMap(([ownerId, winners]) => {
      const ownerName = room.players.find(p => p.id === ownerId)?.name || '?'
      return winners.map(w => ({ ...w, ownerId, ownerName }))
    })

  useEffect(() => {
    if (submitted || submitting) return
    // Opening a saved draft must not write it back or advance the room revision.
    if (!dirty) return
    if (names.every(n => !n.trim())) return
    clearTimeout(saveTimer.current)
    setSaveStatus(null)
    let active = true
    saveTimer.current = setTimeout(async () => {
      setSaveStatus('saving')
      const r = await sget('room:' + room.id)
      if (!active) return
      if (!r || r.phase !== 'draft' || r.combatants?.[playerId]?.length) { setSaveStatus('failed'); return }
      const updated = { ...r, drafts: { ...(r.drafts || {}), [playerId]: { names, bios, globalIds, traps, stashSourceIds } } }
      try {
        await sset('room:' + r.id, updated)
        if (!active) return
        setRoom(updated)
        setSavedFields(updated.drafts[playerId])
        setSaveStatus('saved')
      } catch { if (active) setSaveStatus('failed') }
    }, 2000)
    return () => { active = false; clearTimeout(saveTimer.current) }
  }, [names, bios, globalIds, traps, stashSourceIds, submitted, submitting, dirty]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    return subscribeToRoom(room, r => {
      if (r.phase === 'ended') { heldPortraits.releaseDraft(playerId, r.id); return onBack() }
      if (!(r.players || []).some(p => p.id === playerId)) {
        heldPortraits.releaseDraft(playerId, r.id)
        localStorage.setItem('eights_kicked', JSON.stringify({ code: r.code, at: Date.now() }))
        onBack(); return
      }
      setRoom(r)
      if (r.phase === 'battle') onDone()
    })
  }, [room.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Heritage game: load the ancestry chain and build active-form substitutions
  // so the autocomplete shows evolved forms instead of their superseded originals.
  // Variant data is fetched from the DB — variants are not in room.combatants
  // (draft is immutable; variant only enters play in the next game).
  useEffect(() => {
    if (!room.prevRoomId) return
    getHeritageChain(room.prevRoomId).then(async chain => {
      setSeriesChain(chain)
      const activeFormMap = buildActiveFormMap(chain)
      if (!Object.keys(activeFormMap).length) return
      const variantIds = Object.values(activeFormMap)
      const variants   = await getCombatantsByIds(variantIds)
      const subs = {}
      for (const v of variants) {
        const origId = Object.keys(activeFormMap).find(k => activeFormMap[k] === v.id)
        if (origId) subs[origId] = {
          id: v.id, name: v.name, bio: v.bio || '',
          wins: v.wins || 0, losses: v.losses || 0, draws: v.draws || 0,
          owner_name: v.owner_name || '',
        }
      }
      setSubstitutions(subs)
    })
  }, [room.prevRoomId])

  // Fetch the player's stashed combatants so they appear in their own autocomplete.
  // Guests have no stash, so skip if isGuest.
  useEffect(() => {
    if (!isGuest && playerId) getPlayerStashedCombatants(playerId).then(setStashedCombatants)
  }, [playerId, isGuest])

  const biosRequired = normalizeRoomSettings(room.settings).biosRequired
  const lockedByOthers = new Set(
    Object.entries(room.combatants || {})
      .filter(([pid]) => pid !== playerId)
      .flatMap(([, list]) => (list || []).map(c => c?.id).filter(Boolean))
  )
  // If a legacy shared champion was already locked by another player, drop it
  // from our required list so we are never trapped in a dead end.
  const myPrevWinners = (room.prevWinners?.[playerId] || []).filter(w => !lockedByOthers.has(w.id))
  const reservedByOthers = new Set(
    otherPrevWinners
      .filter(w => room.players.some(p => p.id === w.ownerId && !p.isBot) && !myPrevWinners.some(mine => mine.id === w.id))
      .map(w => w.id)
  )
  const allPrevWinnersPlaced = areAllPrevWinnersPlaced(myPrevWinners, names, globalIds)
  const unplacedWinners      = getUnplacedWinners(myPrevWinners, names, globalIds)

  // Detect duplicate combatant names or globalIds across slots.
  // A champion placed twice still counts — the prev-winner requirement only needs it placed once.
  const filledNames = names.map(n => n.trim().toLowerCase()).filter(Boolean)
  const duplicateNames = new Set(filledNames.filter((n, i) => filledNames.indexOf(n) !== i))
  const filledIds = globalIds.filter(Boolean)
  const duplicateIds = new Set(filledIds.filter((id, i) => filledIds.indexOf(id) !== i))
  const hasDuplicates = duplicateNames.size > 0 || duplicateIds.size > 0

  // The saved combatant each slot stands for, if any. A typed champion counts, and a
  // renamed stash item still updates its original when stashed.
  function typedChampion(i) {
    if (globalIds[i]) return null
    const matches = myPrevWinners.filter(w => w.name.toLowerCase() === names[i].trim().toLowerCase())
    return matches.length === 1 ? matches[0] : null
  }
  const slotRecords = names.map((_, i) => globalIds[i] || typedChampion(i)?.id || stashSourceIds[i] || null)
  // Clear conflict slots automatically if the conflicting player is removed from the room.
  useEffect(() => {
    setConflictSlots(prev => {
      if (!prev.length) return prev
      const currentList = names.map((_, i) => ({ id: globalIds[i] || typedChampion(i)?.id || null }))
      const stillConflicting = new Set(findConflictingDraftSlots(currentList, room.combatants, playerId, { prevWinners: room.prevWinners, players: room.players }))
      const next = prev.filter(idx => idx === -1 || stillConflicting.has(idx))
      return next.length === prev.length ? prev : next
    })
  }, [room.combatants, room.players, room.prevWinners]) // eslint-disable-line react-hooks/exhaustive-deps
  // A slot can hold another player's combatant. Only the owner on its own record may draw it.
  const recordIds = [...new Set(slotRecords.filter(Boolean))].join()
  const [owners, setOwners] = useState({})
  useEffect(() => {
    if (!recordIds || submitted) return
    let active = true
    getCombatantsByIds(recordIds.split(',')).then(found => {
      if (active) setOwners(Object.fromEntries(found.map(c => [c.id, c.owner_id])))
    })
    return () => { active = false }
  }, [recordIds, submitted])
  const canDraw = i => !slotRecords[i] || owners[slotRecords[i]] === playerId || stashedCombatants.some(s => s.id === slotRecords[i])
  const isOthers = i => Boolean(owners[slotRecords[i]]) && owners[slotRecords[i]] !== playerId

  const clearConflictSlot = i => setConflictSlots(prev => prev.filter(idx => idx !== i && idx !== -1))

  function clearSlotData(i) {
    removeDrawing(i)
    clearConflictSlot(i)
    stashIds.current[i] = null
    const n = [...names]; n[i] = ''; setNames(n)
    const b = [...bios]; b[i] = ''; setBios(b)
    const g = [...globalIds]; g[i] = null; setGlobalIds(g)
    const t = [...traps]; t[i] = null; setTraps(t)
    const s = [...stashSourceIds]; s[i] = null; setStashSourceIds(s)
    if (trapPickerFor === i) setTrapPickerFor(null)
  }

  async function stashSlot(i) {
    if (!names[i].trim() || !playerId || isGuest) return
    setStashing(true)
    const ownerName = ownerLabel(myPlayer?.name, isGuest)
    // If a stash item was loaded (possibly with a renamed name), update it; otherwise create new.
    const stashTargetId = stashSourceIds[i] || (stashedCombatants.some(s => s.id === globalIds[i]) ? globalIds[i] : null)
    if (stashTargetId) {
      try {
        await upsertGlobalCombatant({ id: stashTargetId, name: names[i], bio: bios[i] || '', ownerId: playerId, ownerName })
      } catch { setStashing(false); return }
    } else {
      stashIds.current[i] ||= uid()
      const saved = await createWorkshopCombatant({ id: stashIds.current[i], name: names[i], bio: bios[i] || '', ownerId: playerId, ownerName })
      if (!saved) { window.dispatchEvent(new Event('eights:room-save-failed')); setStashing(false); return }
    }
    heldPortraits.attach(playerId, draftSlot(room.id, i), { id: stashTargetId || stashIds.current[i], name: names[i].trim() })
    getPlayerStashedCombatants(playerId).then(setStashedCombatants)
    clearSlotData(i)
    setConfirmClearFor(null)
    setStashing(false)
  }

  async function submit() {
    if (names.some(n => !n.trim())) return
    if (biosRequired && bios.some(b => !b.trim())) return
    if (myPrevWinners.length > 0 && !allPrevWinnersPlaced) return
    const ownerName = ownerLabel(myPlayer.name, isGuest)
    // A typed champion satisfies placement just like an autocomplete pick.
    // Keep its identity so traps and the next evolution still target that form.
    const typedChampions = names.map((_, i) => typedChampion(i))
    const { combatants: myList, retrySlots } = prepareDraftLock(
      {
        names: names.map((name, i) => typedChampions[i]?.name || name),
        bios: bios.map((bio, i) => bio || typedChampions[i]?.bio || ''),
        globalIds: globalIds.map((id, i) => id || typedChampions[i]?.id),
        traps,
      }, playerId, ownerName, attemptedRoster.current,
    )
    attemptedRoster.current = retrySlots
    setLockFailed(false)
    setConflictSlots([])
    setSubmitting(true)
    try {
      // A retry can beat the Realtime update for another player's lock.
      // Rebase only an explicit retry, keeping the same per-slot IDs.
      const base = lockFailed ? await sget('room:' + room.id) : room
      if (!base || base.phase !== 'draft' || base.combatants[playerId]?.length ||
          !base.players.some(p => p.id === playerId)) {
        setLockFailed(true)
        return
      }
      const conflicts = findConflictingDraftSlots(myList, base.combatants, playerId, { prevWinners: base.prevWinners, players: base.players })
      if (conflicts.length > 0) {
        setConflictSlots(conflicts)
        return
      }
      // A name match alone must never overwrite an existing Cast entry.
      await Promise.all(myList.filter((_, i) => !typedChampions[i]).map(c => upsertGlobalCombatant({ id: c.id, name: c.name, bio: c.bio, ownerId: playerId, ownerName })))
      const { [playerId]: _removed, ...remainingDrafts } = (base.drafts || {})
      const updated = { ...base, combatants: { ...base.combatants, [playerId]: myList }, drafts: remainingDrafts }
      if (isDraftComplete(base.players, updated.combatants, rosterSize)) updated.phase = 'battle'
      await sset('room:' + room.id, updated, { quietOnCodes: ['23505'] })
      setRoom(updated)
      setSubmitted(true)
      if (updated.phase === 'battle') onDone()
    } catch (error) {
      if (error?.code === '23505') {
        const latest = await sget('room:' + room.id)
        if (latest) setRoom(latest)
        const conflicts = findConflictingDraftSlots(myList, latest?.combatants || room.combatants, playerId, {
          prevWinners: latest?.prevWinners || room.prevWinners,
          players: latest?.players || room.players,
        })
        setConflictSlots(conflicts.length > 0 ? conflicts : [-1])
        return
      }
      // The write helper signals the failure. Keep the editable roster for retry.
      setLockFailed(true)
    } finally {
      setSubmitting(false)
    }
  }

  async function forceStart() {
    setForceStarting(true)
    const r = await sget('room:' + room.id)
    if (!r) { setForceStarting(false); return }
    const updated = { ...r, phase: 'battle' }
    try {
      await sset('room:' + r.id, updated)
    } catch { return }
    finally { setForceStarting(false) }
    setRoom(updated); onDone()
  }

  async function enterSeriesAwards() {
    setConfirmCancel(false)
    const r = await sget('room:' + room.id)
    if (!r) return
    const updated = { ...r, seriesVotes: {} }
    await sset('room:' + r.id, updated)
    setRoom(updated)
  }

  const [awardError, setAwardError] = useState('')
  const [combatantPending, setCombatantPending] = useState(Boolean(room.seriesVotes?.bestCombatantAwardId))
  const [evolutionPending, setEvolutionPending] = useState(Boolean(room.seriesVotes?.bestEvolutionAwardId))
  async function startSeriesVote(kind) {
    const setStarting = kind === 'best_evolution' ? setBestEvolutionStarting : setBestCombatantStarting
    setStarting(true)
    setAwardError('')
    try {
      const updated = await openRoomBallot(room, kind)
      setRoom(updated)
    } catch (error) {
      setAwardError(error.message || 'Could not open this ballot.')
    } finally { setStarting(false) }
  }

  async function kickPlayer(kickedId) {
    const updated = await removeDraftPlayer(room.id, kickedId, room._revision)
    setRoom(updated); setConfirmKick(null)
  }

  // ── Series awards section ─────────────────────────────────────────────────
  // Rendered for all players when the host has entered the series awards phase.
  // seriesVotes on the room is the shared truth — set by the host via enterSeriesAwards().
  const inSeriesAwardsPhase = isSeries && room.seriesVotes !== undefined
  const seriesEvolutionNominees = seriesChain ? getSeriesEvolutionNominees(seriesChain) : []

  if (inSeriesAwardsPhase) {
    return (
      <Screen title="Series wrap-up" onBack={null}>
        {room.devMode && <DevBanner />}
        {connections}
        <p style={{ color: 'var(--color-text-secondary)', fontSize: 14, margin: '0 0 1.5rem' }}>
          {isSeriesOwner ? 'The series is over. Run any votes before closing it out.' : 'The series is over. Cast your votes before it closes.'}
        </p>

        {awardError && <p role="alert">{awardError}</p>}
        {/* ── Best combatant of the series ── */}
        {room.seriesVotes.bestCombatantAwardId
          ? (
              <VotingPanel
                key={room.seriesVotes.bestCombatantAwardId}
                awardId={room.seriesVotes.bestCombatantAwardId}
                label="Best combatant of the series"
                onPendingChange={setCombatantPending}
                playerId={playerId}
                isHost={isSeriesOwner}
              />
            )
          : isSeriesOwner && (
              <div style={{ marginBottom: 12, padding: '12px 14px', background: 'var(--color-background-secondary)', borderRadius: 'var(--border-radius-md)', border: '0.5px solid var(--color-border-tertiary)' }}>
                <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--color-text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8 }}>Best combatant of the series (optional)</div>
                {seriesChain
                  ? <button
                      onClick={() => startSeriesVote('favorite_combatant')}
                      disabled={bestCombatantStarting}
                      style={{ ...btn('ghost'), width: '100%', fontSize: 13 }}
                    >
                      {bestCombatantStarting ? 'Opening vote…' : 'Start vote'}
                    </button>
                  : <p style={{ fontSize: 13, color: 'var(--color-text-tertiary)', margin: 0 }}>Loading nominees…</p>
                }
              </div>
            )
        }

        {/* ── Best evolution of the series ── */}
        {(seriesChain === null || seriesEvolutionNominees.length > 0 || room.seriesVotes.bestEvolutionAwardId) && (
          room.seriesVotes.bestEvolutionAwardId
            ? (
                <VotingPanel
                  key={room.seriesVotes.bestEvolutionAwardId}
                  awardId={room.seriesVotes.bestEvolutionAwardId}
                  label="Best evolution"
                  onPendingChange={setEvolutionPending}
                  playerId={playerId}
                  isHost={isSeriesOwner}
                />
              )
            : isSeriesOwner && seriesChain && seriesEvolutionNominees.length > 0 && (
                <div style={{ marginBottom: 12, padding: '12px 14px', background: 'var(--color-background-secondary)', borderRadius: 'var(--border-radius-md)', border: '0.5px solid var(--color-border-tertiary)' }}>
                  <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--color-text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8 }}>Best evolution (optional)</div>
                  <button
                    onClick={() => startSeriesVote('best_evolution')}
                    disabled={bestEvolutionStarting}
                    style={{ ...btn('ghost'), width: '100%', fontSize: 13 }}
                  >
                    {bestEvolutionStarting ? 'Opening vote…' : 'Start vote'}
                  </button>
                </div>
              )
        )}

        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {isSeriesOwner
            ? <button style={btn('primary')} disabled={combatantPending || evolutionPending || bestCombatantStarting || bestEvolutionStarting} onClick={onEndSeries}>Close series →</button>
            : <p style={{ fontSize: 13, color: 'var(--color-text-tertiary)', margin: 0, textAlign: 'center' }}>
                Waiting for the series owner to close the series…
              </p>
          }
          <PageBack onClick={onHome} home />
        </div>
      </Screen>
    )
  }

  if (submitted) {
    const realPlayers = room.players.filter(p => !p.isBot)
    const readyCount  = getReadyPlayerCount(room.players, room.combatants, rosterSize)
    const canForce    = canForceStart(isHost, readyCount, realPlayers.length)

    return (
      <Screen title="Draft submitted!" onBack={onBack}>
        {room.devMode && <DevBanner />}
        {connections}
        <p style={{ color: 'var(--color-text-secondary)', fontSize: 15, margin: '0 0 1rem' }}>Your combatants are locked in. Waiting for others…</p>
        {isGuest && (
          <p style={{ fontSize: 12, color: 'var(--color-text-tertiary)', margin: '0 0 1.5rem' }}>
            Playing as guest — your picks might not follow you if you switch devices.{' '}
            <button onClick={onLogin} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--color-text-info)', fontSize: 12, cursor: 'pointer', textDecoration: 'underline' }}>Log in to stay in it →</button>
          </p>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: canForce ? '1.5rem' : 0 }}>
          {room.players.map(p => {
            const done = p.isBot || (room.combatants[p.id] || []).length === rosterSize
            return (
              <div key={p.id} style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: 'var(--color-background-secondary)', borderRadius: confirmKick === p.id ? 'var(--border-radius-md) var(--border-radius-md) 0 0' : 'var(--border-radius-md)' }}>
                  <AvatarWithHover player={p} onViewProfile={null} />
                  <span style={{ color: 'var(--color-text-primary)', fontSize: 14 }}>{p.name}</span>
                  {p.isBot && <Pill>bot</Pill>}
                  {confirmKick !== p.id && <span style={{ marginLeft: 'auto', fontSize: 13 }}>{done ? '✓' : '…'}</span>}
                  {isHost && !p.isBot && p.id !== playerId && confirmKick !== p.id && (
                    <button
                      onClick={() => setConfirmKick(p.id)}
                      style={{ background: 'transparent', border: 'none', fontSize: 12, color: 'var(--color-text-tertiary)', cursor: 'pointer', padding: '4px 6px' }}
                      title="Remove player"
                    ><X /></button>
                  )}
                  {isHost && confirmKick === p.id && (
                    <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--color-text-danger)' }}>Remove?</span>
                  )}
                </div>
                {isHost && confirmKick === p.id && (
                  <div style={{ display: 'flex', gap: 0, background: 'var(--color-background-danger)', border: '0.5px solid var(--color-border-danger)', borderTop: 'none', borderRadius: '0 0 var(--border-radius-md) var(--border-radius-md)', overflow: 'hidden' }}>
                    <button onClick={() => kickPlayer(p.id)} style={{ flex: 1, padding: '8px', background: 'transparent', border: 'none', borderRight: '0.5px solid var(--color-border-danger)', fontSize: 13, color: 'var(--color-text-danger)', cursor: 'pointer' }}>Yes, remove</button>
                    <button onClick={() => setConfirmKick(null)} style={{ flex: 1, padding: '8px', background: 'transparent', border: 'none', fontSize: 13, color: 'var(--color-text-secondary)', cursor: 'pointer' }}>Never mind</button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
        <OwnCombatants room={room} playerId={playerId} onDraw={onDraw} open />
        {canForce && (
          <div style={{ padding: '12px 14px', background: 'var(--color-background-warning)', border: '0.5px solid var(--color-border-warning)', borderRadius: 'var(--border-radius-md)' }}>
            <p style={{ fontSize: 13, color: 'var(--color-text-warning)', margin: '0 0 4px' }}>
              {readyCount} of {realPlayers.length} players are ready. Players who haven't submitted will sit out — their slots won't appear in any round.
            </p>
            {biosRequired && (
              <p style={{ fontSize: 12, color: 'var(--color-text-warning)', margin: '0 0 10px', opacity: 0.85 }}>
                Bios are required in this game. Unsubmitted players are excluded entirely — their combatants won't enter The Cast from this game.
              </p>
            )}
            {!biosRequired && <div style={{ marginBottom: 10 }} />}
            <button onClick={forceStart} disabled={forceStarting} style={{ ...btn('primary'), background: 'var(--color-text-warning)', padding: '8px', fontSize: 13 }}>
              {forceStarting ? 'Starting…' : `Start with ${readyCount} players →`}
            </button>
          </div>
        )}
        {canClose && (
          <div style={{ marginTop: 16 }}>
            {!confirmCancel
              ? <button onClick={() => setConfirmCancel(true)} style={{ ...btn('ghost'), width: '100%', fontSize: 13, color: 'var(--color-text-danger)', borderColor: 'var(--color-border-danger)' }}>{cancelLabel}</button>
              : <ConfirmPanel compact label={cancelLabel} question={`${cancelLabel}?`} yes={isSeries ? 'Yes, end it' : 'Yes, cancel'} onConfirm={isSeries ? enterSeriesAwards : onEndSeries} onCancel={() => setConfirmCancel(false)}><p>{cancelBody}</p></ConfirmPanel>
            }
          </div>
        )}
      </Screen>
    )
  }

  return (
    <div style={{ padding: '1rem', maxWidth: 500, margin: '0 auto' }}>
      {room.devMode && <DevBanner />}
      {connections}
      <PageBack onClick={onBack} />
      <ContextStrip room={room} currentArena={arenaMode === 'single' ? arenaConfig?.arenaSnapshot : null} />
      <p style={{ fontSize: 11, fontWeight: 500, color: 'var(--color-text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.08em', margin: '0 0 4px' }}>The Fight Card</p>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: '0.25rem' }}>
        <h2 style={{ fontSize: 22, fontWeight: 500, margin: 0, color: 'var(--color-text-primary)' }}>Your {rosterSize} combatants</h2>
        {saveStatus === 'saving'   && <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>Saving…</span>}
        {saveStatus === 'failed' && <span role="alert">Draft not saved. Edit to retry.</span>}
        {saveStatus === 'saved'    && <span role="status" style={{ fontSize: 11, color: 'var(--color-text-success)' }}>Draft saved ✓</span>}
        {saveStatus === 'restored' && <span role="status" style={{ fontSize: 11, color: 'var(--color-text-info)' }}>Draft restored ↩</span>}
      </div>
      <p style={{ color: 'var(--color-text-secondary)', fontSize: 13, margin: '0 0 1.5rem' }}>
        Keep them secret — anything goes.{' '}
        {biosRequired ? <span style={{ color: 'var(--color-text-warning)' }}>A bio is required for each combatant.</span> : 'Add an optional bio for each.'}
      </p>

      {room.devMode && (
        <button
          onClick={() => { setNames(DEV_ROSTER_NAMES.slice(0, rosterSize)); setBios(DEV_ROSTER_BIOS.slice(0, rosterSize)); setGlobalIds(Array(rosterSize).fill(null)); setConflictSlots([]); names.forEach((_, i) => removeDrawing(i)) }}
          style={{ ...btn('ghost'), width: '100%', fontSize: 13, marginBottom: '1.25rem', color: 'var(--color-text-warning)' }}
        >
          <FlaskConical /> Fill dummy roster
        </button>
      )}

      {myPrevWinners.length > 0 && (
        <div style={{ marginBottom: '1.5rem', padding: '12px 14px', background: 'var(--color-background-secondary)', borderRadius: 'var(--border-radius-md)', border: '0.5px solid var(--color-border-tertiary)' }}>
          <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8 }}>Champions from last game</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {myPrevWinners.map(w => {
              const placed = !unplacedWinners.find(u => u.id === w.id)
              return (
                <div key={w.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 13, color: placed ? 'var(--color-text-success)' : 'var(--color-text-primary)', fontWeight: placed ? 500 : 400 }}>
                    {placed ? '✓ ' : ''}{w.name}
                  </span>
                  {!placed && <span style={{ fontSize: 11, color: 'var(--color-text-warning)' }}>— must be placed in a slot</span>}
                </div>
              )
            })}
          </div>
          {unplacedWinners.length > 0 && (
            <p style={{ fontSize: 12, color: 'var(--color-text-warning)', margin: '8px 0 0' }}>
              Place all champions before locking in.
            </p>
          )}
        </div>
      )}

      {Array(rosterSize).fill(0).map((_, i) => {
        const isPrevWinnerSlot    = myPrevWinners.some(w => slotMatchesPrevWinner(names, globalIds, i, w))
        const isNewCombatant      = names[i].trim() && !isPrevWinnerSlot && !globalIds[i]
        const trap                = traps[i]
        const trapPickerOpen      = trapPickerFor === i
        const isDuplicate         = (names[i].trim() && duplicateNames.has(names[i].trim().toLowerCase())) ||
                                    (globalIds[i] && duplicateIds.has(globalIds[i]))
        const isConflict          = conflictSlots.includes(i)
        // Stash is offered when the slot isn't linked to a published global record.
        // Covers: brand-new entries, stash-loaded items (with or without name edits).
        const isLinkedToPublished = !!globalIds[i] && !stashedCombatants.some(s => s.id === globalIds[i])
        const canStashSlot        = !isGuest && !!names[i].trim() && !isLinkedToPublished && !isPrevWinnerSlot

        return (
          <div key={i} style={{ marginBottom: 16, padding: '12px 14px', background: isPrevWinnerSlot ? 'var(--color-background-success)' : 'var(--color-background-secondary)', borderRadius: 'var(--border-radius-md)', border: (isDuplicate || isConflict) ? '1.5px solid var(--color-border-danger)' : isPrevWinnerSlot ? '1.5px solid var(--color-border-success)' : '0.5px solid var(--color-border-tertiary)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: 13, color: 'var(--color-text-secondary)', minWidth: 20 }}>#{i + 1}</span>
              <FighterAutocomplete
                value={names[i]}
                onChange={v => { const n = [...names]; n[i] = v; setNames(n); const g = [...globalIds]; g[i] = null; setGlobalIds(g); clearConflictSlot(i) }}
                onSelect={f => {
                  if (held[i] && f.id !== slotRecords[i]) {
                    if (!window.confirm('Use ' + f.name + ' here? The drawing in this slot will be discarded.')) return
                    removeDrawing(i)
                  }
                  const n = [...names]; n[i] = f.name; setNames(n)
                  const b = [...bios]; b[i] = f.bio || ''; setBios(b)
                  const g = [...globalIds]; g[i] = f.id; setGlobalIds(g)
                  const s = [...stashSourceIds]; s[i] = stashedCombatants.some(sc => sc.id === f.id) ? f.id : null; setStashSourceIds(s)
                  clearConflictSlot(i)
                  setConfirmClearFor(null)
                }}
                aria-label={`Combatant ${i + 1}`} placeholder={`Combatant ${i + 1}`}
                playerId={playerId}
                substitutions={substitutions}
                pinnedItems={myPrevWinners.map(w => ({ ...w, wins: w.wins || 0, losses: w.losses || 0, owner_name: myPlayer?.name || '' }))}
                stashedItems={stashedCombatants}
              />
              {isPrevWinnerSlot && globalIds[i] && (
                <CombatantStatsPill globalId={globalIds[i]} label="🏆 champion" pillStyle={{ background: 'var(--color-background-success)', color: 'var(--color-text-success)', border: '0.5px solid var(--color-border-success)' }} />
              )}
              {isPrevWinnerSlot && !globalIds[i] && (
                <span style={{ fontSize: 11, padding: '2px 6px', background: 'var(--color-background-success)', color: 'var(--color-text-success)', borderRadius: 99, border: '0.5px solid var(--color-border-success)', whiteSpace: 'nowrap', flexShrink: 0 }}>🏆 champion</span>
              )}
              {!isPrevWinnerSlot && globalIds[i] && (
                <CombatantStatsPill globalId={globalIds[i]} label="↩ loaded" pillStyle={{ background: 'var(--color-background-info)', color: 'var(--color-text-info)', border: '0.5px solid var(--color-border-info)' }} tooltip="Pulled from an existing record — name and bio are pre-filled from their history." />
              )}
              {names[i].trim() && (
                <button
                  onClick={() => setConfirmClearFor(confirmClearFor === i ? null : i)}
                  style={{ background: 'transparent', border: 'none', fontSize: 16, color: 'var(--color-text-tertiary)', cursor: 'pointer', padding: '2px 6px', lineHeight: 1, flexShrink: 0 }}
                  title="Clear this entry"
                ><X /></button>
              )}
            </div>

            <DrawPortrait held={held[i]} combatantId={slotRecords[i]} name={names[i]} size={52} label={`Draw portrait for combatant ${i + 1}`}
              onDraw={canDraw(i) ? () => holding.onHold(draftSlot(room.id, i)) : undefined} onRemove={() => removeDrawing(i)}
              note={isOthers(i) ? 'This combatant belongs to another player, so your drawing cannot be used for it.' : 'Only on this device until you lock in or stash.'}>
            <textarea
              style={{ ...inp(), margin: 0, width: '100%', resize: 'vertical', height: 76, ...(biosRequired && !bios[i].trim() ? { borderColor: 'var(--color-border-warning)' } : {}) }}
              aria-label={`Bio for combatant ${i + 1}`} placeholder={biosRequired ? 'Bio (required)' : 'Bio (optional)'}
              value={bios[i]}
              onChange={e => { const b = [...bios]; b[i] = e.target.value; setBios(b) }}
            />
            </DrawPortrait>
            {holding.heldSheet === draftSlot(room.id, i) && <PortraitEditor name={names[i].trim()} playerId={playerId} onClose={holding.onCloseHeld}
              hold={{ id: draftSlot(room.id, i), base: slotRecords[i], drawing: held[i],
                onHold: drawing => heldPortraits.hold(playerId, draftSlot(room.id, i), { ...drawing, base: held[i] ? held[i].base : slotRecords[i] }) }} />}

            {confirmClearFor === i && (
              <div style={{ marginTop: 8, padding: '8px 10px', background: 'var(--color-background-primary)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)' }}>
                <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginBottom: 6 }}>{held[i] ? 'Clear this slot and its drawing?' : 'Clear this slot?'}</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {canStashSlot && (
                    <button
                      onClick={() => stashSlot(i)}
                      disabled={stashing}
                      style={{ ...btn('ghost'), padding: '4px 10px', fontSize: 12, color: 'var(--color-text-info)', borderColor: 'var(--color-border-info)' }}
                    >{stashing ? 'Stashing…' : '🔒 Stash it'}</button>
                  )}
                  <button
                    onClick={() => { clearSlotData(i); setConfirmClearFor(null) }}
                    style={{ ...btn('ghost'), padding: '4px 10px', fontSize: 12, color: 'var(--color-text-danger)', borderColor: 'var(--color-border-danger)' }}
                  >Clear</button>
                  <button
                    onClick={() => setConfirmClearFor(null)}
                    style={{ ...btn('ghost'), padding: '4px 10px', fontSize: 12 }}
                  >Never mind</button>
                </div>
              </div>
            )}

            {/* Trap controls — only for brand-new combatants in a Next Game */}
            {isNewCombatant && otherPrevWinners.length > 0 && (
              <div style={{ marginTop: 8 }}>
                {trap ? (
                  // Trap is set — show label + clear button
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontSize: 12, padding: '3px 8px', background: 'var(--color-background-danger)', color: 'var(--color-text-danger)', border: '0.5px solid var(--color-border-danger)', borderRadius: 99 }}>
                      🪤 trapping {trap.targetName} ({trap.targetOwnerName})
                    </span>
                    <button
                      onClick={() => { const t = [...traps]; t[i] = null; setTraps(t) }}
                      style={{ background: 'transparent', border: 'none', fontSize: 13, color: 'var(--color-text-tertiary)', cursor: 'pointer', padding: '2px 4px', lineHeight: 1 }}
                      title="Remove trap"
                    ><X /></button>
                  </div>
                ) : (
                  // No trap set yet — show toggle button
                  <button
                    onClick={() => setTrapPickerFor(trapPickerOpen ? null : i)}
                    style={{ ...btn('ghost'), width: 'auto', padding: '4px 10px', fontSize: 12, color: trapPickerOpen ? 'var(--color-text-danger)' : 'var(--color-text-secondary)' }}
                  >
                    {trapPickerOpen ? 'Cancel' : '🪤 Set trap'}
                  </button>
                )}

                {/* Trap target picker */}
                {trapPickerOpen && !trap && (
                  <div style={{ marginTop: 8, padding: '10px 12px', background: 'var(--color-background-primary)', border: '0.5px solid var(--color-border-danger)', borderRadius: 'var(--border-radius-md)' }}>
                    <div style={{ fontSize: 11, fontWeight: 500, color: 'var(--color-text-danger)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8 }}>
                      Choose your target
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {otherPrevWinners.map(w => (
                        <button
                          key={w.id}
                          onClick={() => {
                            const t = [...traps]
                            t[i] = { targetId: w.id, targetName: w.name, targetOwnerName: w.ownerName }
                            setTraps(t)
                            setTrapPickerFor(null)
                          }}
                          style={{ textAlign: 'left', padding: '8px 10px', background: 'var(--color-background-secondary)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)', cursor: 'pointer' }}
                        >
                          <span style={{ fontSize: 14, fontWeight: 500, color: 'var(--color-text-primary)' }}>{w.name}</span>
                          <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)', marginLeft: 8 }}>by {w.ownerName}</span>
                          {w.bio && <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginTop: 2 }}>{w.bio}</div>}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )
      })}
      {hasDuplicates && (
        <div style={{ marginBottom: 12, padding: '10px 14px', background: 'var(--color-background-warning)', border: '0.5px solid var(--color-border-warning)', borderRadius: 'var(--border-radius-md)' }}>
          <p style={{ fontSize: 13, color: 'var(--color-text-warning)', margin: 0 }}>
            Each combatant must be unique. Remove the duplicate{duplicateNames.size + duplicateIds.size > 1 ? 's' : ''} before locking in.
          </p>
        </div>
      )}
      {conflictSlots.length > 0 && (() => {
        const valid = conflictSlots.filter(idx => idx >= 0)
        const conflictNames = valid.map(idx => names[idx]?.trim()).filter(Boolean)
        const allReserved = valid.length > 0 && valid.every(idx => {
          const id = globalIds[idx] || typedChampion(idx)?.id
          return id && reservedByOthers.has(id) && !lockedByOthers.has(id)
        })
        const prefix = allReserved
          ? "Reserved as another player's returning champion"
          : 'Already taken by another player in this game'
        return (
          <div role="alert" style={{ marginBottom: 12, padding: '10px 14px', background: 'var(--color-background-warning)', border: '0.5px solid var(--color-border-warning)', borderRadius: 'var(--border-radius-md)' }}>
            <p style={{ fontSize: 13, color: 'var(--color-text-warning)', margin: 0 }}>
              {conflictNames.length > 0
                ? `${prefix}: ${conflictNames.join(', ')}. Swap ${conflictNames.length > 1 ? 'those slots' : 'that slot'} before locking in.`
                : 'One of your combatants is already taken in this game. Swap it before locking in.'}
            </p>
          </div>
        )
      })()}
      {lockFailed && <p role="alert">Could not confirm your roster lock. Check the room before retrying. An autosave only saves the draft.</p>}
      <button style={btn('primary')} onClick={submit} disabled={submitting || saveStatus === 'saving' || names.some(n => !n.trim()) || (biosRequired && bios.some(b => !b.trim())) || (myPrevWinners.length > 0 && !allPrevWinnersPlaced) || hasDuplicates || conflictSlots.length > 0}>Lock in my {rosterSize} →</button>
      {canClose && (
        <div style={{ marginTop: 12 }}>
          {!confirmCancel
            ? <button onClick={() => setConfirmCancel(true)} style={{ ...btn('ghost'), width: '100%', fontSize: 13, color: 'var(--color-text-danger)', borderColor: 'var(--color-border-danger)' }}>{cancelLabel}</button>
            : <ConfirmPanel compact label={cancelLabel} question={`${cancelLabel}?`} yes={isSeries ? 'Yes, end it' : 'Yes, cancel'} onConfirm={isSeries ? enterSeriesAwards : onEndSeries} onCancel={() => setConfirmCancel(false)}><p>{cancelBody}</p></ConfirmPanel>
          }
        </div>
      )}
    </div>
  )
}
