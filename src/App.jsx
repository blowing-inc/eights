import { activeSeat, gameScreen, roomScreen } from './roomNavigation.js'
import { Suspense, lazy, useCallback, useRef, useState, useEffect, useEffectEvent } from 'react'
import { confirmLeave, keepUnsavedWork, useNavigation, useRecord, useScrollRestore, usePageArrival } from './navigation.js'
import { getSeason, getSeasonRooms, getArena, getCombatant, getRoomsByIds, getActiveRoomsForPlayer, sget, sset, endSeriesDraft, continueSeries, getPendingInvitationsForPlayer, updateRoomInvitationStatus, updateSeason } from './supabase.js'
import { isBracket } from './bracketStory.js'
import { isCatchUp } from './catchUp.js'
import { useWarmMotion } from './hooks/useCardMotion.js'
import { currentResultKey, tableChange } from './resultEvents.js'
import { moveTable } from './pageMotion.js'
import { roundOutcome } from './narrative.js'
import { makeBots, countSeasonSeries, makeBotCombatants, playerColor, prepareNextGame } from './gameLogic.js'

// Screens
import HomeScreen from './screens/HomeScreen.jsx'
import JoinRoom from './screens/JoinRoom.jsx'
import PortraitEditor from './components/PortraitSheet.jsx'
import PortraitQueue from './components/PortraitQueue.jsx'
import { PageHeader } from './components/PageHeader.jsx'
import Screen from './components/Screen.jsx'
import MotionSetting from './components/MotionSetting.jsx'
import { deferred } from './components/DeferredPart.jsx'
import RoomAuthority from './components/RoomAuthority.jsx'
import { revealedHistory, transformationRecord } from './revealedHistory.js'
import { heldPortraits } from './heldPortraits.js'
import { useRosterPortraits } from './portraitStore.js'

// An invitation needs only the join screen first. The table, its records and its
// editors download when a player reaches them.
const loadTable = () => import('./screens/classicTable.js')
const LobbyScreen = deferred(loadTable, { pick: m => m.LobbyScreen })
const BattleScreen = deferred(loadTable, { pick: m => m.BattleScreen })
const VoteScreen = deferred(loadTable, { pick: m => m.VoteScreen })
const RoundReview = deferred(() => import('./components/RoundRecord.jsx'), { pick: m => m.RoundReview, isSheet: true })
const RoundEditor = deferred(() => import('./components/RoundEditor.jsx'), { isSheet: true })
const CombatantSheet = deferred(() => import('./components/CombatantSheet.jsx'), { isSheet: true })
const warmTable = () => Promise.all([LobbyScreen, BattleScreen, VoteScreen].map(part => part.preload()))
// Reopening a game needs the table at once, so fetch it alongside the session check.
if (window.history.state?.eights?.page === 'game') warmTable()
const BracketsScreen = lazy(() => import('./screens/BracketsScreen.jsx'))
const MyLobbiesScreen = lazy(() => import('./screens/MyLobbiesScreen.jsx'))
const CreateRoom = lazy(() => import('./screens/CreateRoom.jsx'))
const DraftScreen = lazy(() => import('./screens/DraftScreen.jsx'))
const ChroniclesScreen = lazy(() => import('./screens/ChroniclesScreen.jsx'))
const ChroniclesRoomDetail = lazy(() => import('./screens/ChroniclesScreen.jsx').then(m => ({ default: m.ChroniclesRoomDetail })))
const CombatantScreen = lazy(() => import('./screens/CombatantScreen.jsx'))
const AuthScreen = lazy(() => import('./screens/AuthScreen.jsx'))
const AdminScreen = lazy(() => import('./screens/AdminScreen.jsx'))
const PlayersScreen = lazy(() => import('./screens/PlayersScreen.jsx'))
const PlayerProfile = lazy(() => import('./screens/PlayerProfile.jsx'))
const ArchiveScreen = lazy(() => import('./screens/ArchiveScreen.jsx'))
const GlobalCombatantDetail = lazy(() => import('./screens/GlobalCombatantDetail.jsx'))
const ArenaDetailScreen = lazy(() => import('./screens/ArenaDetailScreen.jsx'))
const SpectateScreen = lazy(() => import('./screens/SpectateScreen.jsx'))
const BracketRecordScreen = lazy(() => import('./screens/BracketRecordScreen.jsx'))
const GameSummaryScreen = lazy(() => import('./screens/GameSummaryScreen.jsx'))
const WorkshopScreen = lazy(() => import('./screens/WorkshopScreen.jsx'))
const SuperHostScreen = lazy(() => import('./screens/SuperHostScreen.jsx'))
const SeasonScreen = lazy(() => import('./screens/SeasonScreen.jsx'))
const SeasonDetail = lazy(() => import('./screens/SeasonScreen.jsx').then(m => ({ default: m.SeasonDetail })))
const CreateSeasonForm = lazy(() => import('./screens/SeasonScreen.jsx').then(m => ({ default: m.CreateSeasonForm })))
const HelpModal = lazy(() => import('./components/HelpModal.jsx'))

// Takes back the history step of a sheet whose screen has gone.
function CloseSheet({ onClose }) {
  const isClosing = useRef(false)
  const close = useEffectEvent(onClose)
  useEffect(() => {
    if (isClosing.current) return
    isClosing.current = true
    close()
  }, [])
  return null
}

function UserPill({ currentUser, isGuest, effectiveName, onLogout, onLogin }) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [open])

  const label = isGuest ? effectiveName ? `${effectiveName} (guest)` : 'Guest' : `⚔ ${currentUser.username}`

  return (
    <div className="account-menu"
      onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}
      onKeyDown={e => {
        if (e.key === 'Escape' && open) {
          setOpen(false)
          e.currentTarget.firstElementChild.focus()
        }
      }}>
      <button type="button" aria-expanded={open}
        onClick={e => { e.stopPropagation(); setOpen(o => !o) }}
        style={{ fontSize: 14, padding: '6px 12px', borderRadius: 99, background: 'var(--surface-card)', border: '1px solid var(--color-border-secondary)', color: 'var(--color-text-primary)', cursor: 'pointer', userSelect: 'none' }}
      >
        {label}
      </button>
      {open && (
        <div style={{ position: 'absolute', right: 0, top: 'calc(100% + 4px)', background: 'var(--surface-card)', border: '1px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)', padding: '4px 0', width: 240, boxShadow: '0 4px 16px rgba(0,0,0,0.18)' }}>
          <MotionSetting />
          {isGuest ? (
            <button onClick={onLogin} style={{ display: 'block', width: '100%', textAlign: 'left', minHeight: 44, padding: '8px 14px', fontSize: 'var(--text-md)', background: 'transparent', border: 'none', color: 'var(--color-text-primary)', cursor: 'pointer' }}>
              Log in / Register
            </button>
          ) : (
            <button onClick={onLogout} style={{ display: 'block', width: '100%', textAlign: 'left', minHeight: 44, padding: '8px 14px', fontSize: 'var(--text-md)', background: 'transparent', border: 'none', color: 'var(--color-text-danger)', cursor: 'pointer' }}>
              Log out
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// Read URL params once at module load (before any React rendering)
const _params          = new URLSearchParams(window.location.search)
const _urlJoinCode     = _params.get('join')?.toUpperCase()     || ''
const _urlSpectateCode = _params.get('spectate')?.toUpperCase() || ''
const _urlCode         = _params.get('code')?.toUpperCase()     || ''
const _urlRoomCode     = _params.get('room')?.toUpperCase()     || ''
export const recoveryLink = _params.get('recover') && _urlCode ? { roomId: _urlCode, token: _params.get('recover') } : null
if (_urlJoinCode || _urlSpectateCode || _params.has('pid') || _urlCode || _urlRoomCode || _params.has('recover')) window.history.replaceState(null, '', window.location.pathname)

function ArchiveDetail({ entry, back, open, draw, playerId, playerName, isSuperHost }) {
  const fighter = entry.page === 'fighter'
  const item = useRecord(entry, fighter ? getCombatant : getArena)
  if (item === undefined) return <p className="page-status" role="status">Loading...</p>
  if (!item) return <Screen title="Unavailable" onBack={back}><p role="alert" style={{ fontSize: 14, color: 'var(--color-text-secondary)' }}>This entry is unavailable.</p></Screen>
  const common = { playerId, isSuperHost, onBack: back }
  return fighter
    ? <GlobalCombatantDetail {...common} onDraw={draw} combatant={item} playerName={playerName} onViewCombatant={c => open('fighter', c.id, c)} />
    : <ArenaDetailScreen {...common} arena={item} onViewArena={a => open('arena', a.id, a)} />
}

// Restoring a destination is read-only. Never join, claim assistance or
// redeem a recovery link from Back, Forward or reload.
const readRoom = id => sget('room:' + id)

function RestoreRoom({ entry, playerId, onReady, onHome }) {
  const game = useRecord(entry, readRoom)
  // A finished bracket stays open for its champion, or for the host to pick it up again.
  const finished = isBracket(game) && game.phase === 'ended' && !game.cancelledAt
  const seat = entry.page === 'spectate'
    ? game?.spectators?.find(s => s.id === playerId)
    : activeSeat(finished ? { ...game, phase: 'review' } : game, playerId)
  const canOpen = seat && (finished || roomScreen(game.phase))
  const ready = useEffectEvent(onReady)
  useEffect(() => {
    if (canOpen) ready(game, seat)
  }, [game, seat, canOpen])
  if (game === undefined || canOpen) return <p className="page-status" role="status">Reopening game...</p>
  return <div role="alert">This seat is unavailable or the game has ended.
    <button onClick={() => window.location.reload()}>Try again</button>
    <button onClick={onHome}>Home</button>
  </div>
}

// Keep only the public room code after stripping incoming link parameters.
const initialCode = _urlJoinCode || _urlSpectateCode || _urlCode
const start = initialCode
  ? { page: 'join', index: 1, id: initialCode, watching: !!_urlSpectateCode }
  : _urlRoomCode ? { page: 'summary', index: 1, id: _urlRoomCode }
    : { page: 'home', index: 0 }

const NO_ANNOUNCEMENT = { key: null, text: '' }

function Destination({ entry, load, back, children }) {
  const record = useRecord(entry, load)
  if (record === undefined) return <p className="page-status" role="status">Loading...</p>
  return (record && children(record)) || <Screen title="Unavailable" onBack={back}><p role="alert" style={{ fontSize: 14, color: 'var(--color-text-secondary)' }}>This entry is unavailable.</p></Screen>
}

export default function App({ initialActor, identity }) {
  // The newest room, readable between renders. Leaving a game forgets it, so returning
  // to one is a first look and never a new result.
  const latestRoom = useRef(null)
  const { entry, arrival, open, replace, home, back, leave, finishForm, sheet, showSheet } = useNavigation(start, next => {
    setAssistance(null)
    latestRoom.current = null
    updateRoom(null)
    setAnnouncement(NO_ANNOUNCEMENT)
    if (next.page === 'home' || next.page === 'lobbies') refreshLobbies()
  })
  useScrollRestore(entry)
  usePageArrival(entry, arrival)
  useWarmMotion()
  const [requestedScreen, setScreen] = useState('lobby')

  const [guestId, setGuestId] = useState(initialActor.id)

  // Logged-in user persists via localStorage until explicit logout
  const [currentUser, setCurrentUser] = useState(initialActor.username ? initialActor : null)
  const [identityError, setIdentityError] = useState('')
  const [assistance, setAssistance] = useState(null)
  const [manageSlot, setManageSlot] = useState(null) // a round's place for host management
  // A successful heartbeat need not render the entire table every ten seconds.
  const updateAssistance = useCallback(next => {
    setAssistance(prev => prev?.roomId === next?.roomId && prev?.hostId === next?.hostId &&
      prev?.actingHostId === next?.actingHostId ? prev : next)
  }, [])
  const playerId    = currentUser?.id   || guestId
  const isGuest     = !currentUser
  const [playerName, setPlayerName] = useState(() => sessionStorage.getItem('eights_pname') || '')
  const effectiveName = currentUser?.username || playerName

  const [openLobbies, setOpenLobbies] = useState([])

  async function refreshLobbies() {
    try {
      const [rooms, invitations] = await Promise.all([
        getActiveRoomsForPlayer(playerId),
        currentUser ? getPendingInvitationsForPlayer(playerId) : [],
      ])
      let inviteEntries = []
      if (invitations.length) {
        const inviteRooms = await getRoomsByIds(invitations.map(inv => inv.room_id))
        inviteEntries = invitations
          .map(inv => {
            const room = inviteRooms.find(r => r?.id === inv.room_id)
            // Skip if room is gone, ended, or the player already joined
            if (!room || !roomScreen(room.phase)) return null
            if ((room.players || []).some(p => p.id === playerId)) return null
            return { ...room, isInvitation: true, invitation: inv }
          })
          .filter(Boolean)
      }

      setOpenLobbies([...rooms, ...inviteEntries])
    } catch {
      setIdentityError('Could not refresh your open games. Reopen the game list or enter a room code.')
    }
  }

  useEffect(() => { refreshLobbies() }, [playerId, currentUser?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const [room, updateRoom] = useState(null)
  useRosterPortraits(room)
  const inRoom = entry.page === 'game' || entry.page === 'spectate'
  // Once the first screen is up, fetch what someone on the way to a room opens next.
  // An invitation does not say which mode it leads to, so it warms the Classic table too.
  const nearRoom = inRoom || entry.page === 'join'
  const nearTable = entry.page === 'join' || (entry.page === 'game' && !isBracket(room))
  useEffect(() => {
    if (!nearRoom) return
    // The table comes first. Its records would otherwise compete with it for the connection.
    Promise.resolve(nearTable && warmTable()).then(() => [CombatantSheet, RoundReview].forEach(part => part.preload()))
  }, [nearRoom, nearTable])
  const screen = entry.page === 'game' ? gameScreen(requestedScreen, room) : entry.page
  // A result or the next matchup starts at the top, wherever the last one was left.
  const step = inRoom && room ? room.id + room.currentRound + room.phase : ''
  const lastStep = useRef('')
  useEffect(() => {
    if (step && lastStep.current) window.scrollTo(0, 0)
    lastStep.current = step
  }, [step])
  // Outlives every screen, so a screen reader hears a result as the screens change under it.
  const [announcement, setAnnouncement] = useState(NO_ANNOUNCEMENT)
  // RoomAuthority depends on this callback. A new identity on every render
  // would restart its timer after each successful heartbeat.
  const setRoom = useCallback(value => {
    const current = latestRoom.current
    const next = typeof value === 'function' ? value(current) : value
    if (current && next && current.id === next.id && current._revision > next._revision) return
    latestRoom.current = next
    const change = tableChange(current, next)
    const result = change?.result
    moveTable(isCatchUp(next) ? null : change, () => {
      updateRoom(next)
      if (result) setAnnouncement({ key: currentResultKey(next), text: roundOutcome(result.round).title })
      else setAnnouncement(prev => (prev.key && prev.key === currentResultKey(next) ? prev : NO_ANNOUNCEMENT))
    })
  }, [])
  const isAssistant = !!room && room.host !== playerId && assistance?.roomId === room.id && assistance.hostId === room.host && assistance.actingHostId === playerId
  async function login(user) {
    sessionStorage.removeItem('adminSession')
    localStorage.setItem('eights_user', JSON.stringify(user))
    setCurrentUser(user)
    setIdentityError('')
    if (screen === 'workshop-login') {
      back()
      return
    }
    if (screen === 'auth' && entry.id) {
      await linkSeat({ id: entry.id }, user.id)
      return
    }
    back()
  }

  // Keep the game unmounted until the verified account has a matching seat.
  // A failed link retains the previous credential in memory for a retry.
  const [retryRoom, setRetryRoom] = useState(null)
  async function linkSeat(game, accountId = playerId) {
    try {
      const latest = await sget('room:' + game.id)
      // On a retry the account may already have the seat, because only the reply was lost.
      const isLinked = !activeSeat(latest, guestId) && activeSeat(latest, accountId)
      if (!isLinked && !activeSeat(latest, guestId)) throw new Error('Could not find your active guest seat.')
      const stored = isLinked ? latest : await identity.linkRoom(latest.id, latest._revision)
      const linked = isBracket(stored) ? await sget('room:' + stored.id, { throwOnError: true }) : stored
      // Before the game is shown, which would settle or discard the account's drawings for it.
      await heldPortraits.transfer(guestId, accountId, linked)
      setRetryRoom(null)
      setIdentityError('')
      setRoom(linked)
      if (screen === 'auth') back()
      else enterGame(linked)
    } catch (error) {
      setRoom(null)
      home()
      setRetryRoom(game)
      setIdentityError(error.message || 'Could not link your guest game.')
    }
  }

  async function logout() {
    if (!confirmLeave()) return
    sessionStorage.removeItem('adminSession')
    let guest
    try {
      guest = await identity.logout()
    } catch {
      setIdentityError('Could not finish logging out. Reload to check your session before handing over this device.')
      return
    }
    setRetryRoom(null)
    setOpenLobbies([])
    setGuestId(guest.id)
    localStorage.removeItem('eights_user')
    setCurrentUser(null)
    setRoom(null)
    if (screen === 'workshop-form') replace('workshop')
    else if (screen !== 'workshop') replace('home')
  }

  // Only deliberate room entry changes browser history. The active screen
  // continues to follow the server phase through gameScreen().
  function enterGame(game, spectating = false) {
    const page = spectating ? 'spectate' : 'game'
    const navigate = ['join', 'create', 'game', 'spectate'].includes(entry.page) ? replace : open
    if (!navigate(page, game.id)) return
    setRoom(game)
    setAssistance(null)
  }

  // The Chronicles holds only the public record. The table needs this player's own view.
  async function returnToTable(record) {
    const latest = await sget('room:' + record.id)
    if (latest) enterGame(latest, !activeSeat({ ...latest, phase: 'review' }, playerId))
    else setIdentityError('Could not return to this game. Check your connection and try again.')
  }

  const nav = setScreen

  async function startDevMode() {
    const roomCode = 'DEV' + Math.random().toString(36).slice(2, 5).toUpperCase()
    const myName = effectiveName || 'You'
    const bots = makeBots(2)
    const me = { id: playerId, name: myName, color: playerColor(0), ready: false }
    const allPlayers = [me, ...bots]
    const combatants = {}
    bots.forEach((b, i) => { combatants[b.id] = makeBotCombatants(i, b.id, b.name, { rosterSize: 8 }) })
    const newRoom = {
      id: roomCode, code: roomCode, host: playerId, seriesOwnerId: playerId,
      phase: 'draft', devMode: true,
      players: allPlayers, combatants,
      rounds: [], currentRound: 0, createdAt: Date.now(),
      settings: { rosterSize: 8 },
    }
    await sset('room:' + roomCode, newRoom)
    sessionStorage.setItem('eights_pname', myName)
    setPlayerName(myName)
    enterGame(newRoom)
  }

  function goAuth() {
    if (screen === 'workshop' || screen === 'workshop-form') return open('workshop-login')
    if (screen !== 'auth' && screen !== 'workshop-login') {
      open('auth', inRoom && activeSeat(room, guestId) ? room.id : undefined)
    }
  }

  const userPill = <UserPill
    currentUser={currentUser}
    isGuest={isGuest}
    effectiveName={effectiveName}
    onLogout={logout}
    onLogin={goAuth}
  />

  async function handleHostNextGame(completedRoom) {
    const roomCode = Math.random().toString(36).slice(2, 6).toUpperCase()
    const { newRoom } = prepareNextGame(completedRoom, { newRoomCode: roomCode, hostId: playerId })
    const savedRoom = await continueSeries(completedRoom.id, completedRoom._revision, newRoom)
    enterGame(savedRoom)
  }

  async function handleEndSeries() {
    if (!room) { goHome(); return }
    if (room.prevRoomId) await endSeriesDraft(room.id, room._revision)
    else await sset('room:' + room.id, { ...room, phase: 'ended', cancelledAt: Date.now() })
    heldPortraits.releaseDraft(playerId, room.id)
    goHome()
  }

  async function resumeRoom(entry) {
    const latest = await sget('room:' + entry.id)
    const seat = activeSeat(latest, playerId)
    if (!seat) {
      setIdentityError('Could not rejoin this game. Check your connection or refresh the list.')
      await refreshLobbies()
      return
    }
    if (!currentUser) setPlayerName(seat.name)
    await keepUnsavedWork()
    enterGame(latest)
  }

  async function handleAcceptInvitation(roomEntry, invitation) {
    const r = await sget('room:' + roomEntry.id)
    if (!r || r.phase !== 'lobby') {
      // Room ended or game already started — decline the stale invite and refresh
      await updateRoomInvitationStatus(invitation.id, 'declined')
      await refreshLobbies()
      return
    }
    const count = (r.players || []).length
    const newPlayer = { id: playerId, name: effectiveName, color: playerColor(count), ready: false, isGuest: false }
    const updated = { ...r, players: [...(r.players || []), newPlayer] }
    await sset('room:' + r.id, updated)
    await updateRoomInvitationStatus(invitation.id, 'accepted')
    enterGame(updated)
  }

  async function handleDeclineInvitation(invitation) {
    await updateRoomInvitationStatus(invitation.id, 'declined')
    await refreshLobbies()
  }

  function goHome() {
    if (entry.index) return home()
    if (!confirmLeave()) return
    setAssistance(null)
    setRoom(null)
    refreshLobbies()
    replace('home')
  }

  async function handleSeasonRoomCreated(r, pendingSeason) {
    if (pendingSeason) {
      try {
        // A failed read returns no rooms, not even the one just created.
        const rooms = await getSeasonRooms(pendingSeason.id)
        await updateSeason(pendingSeason.id, { series_played: rooms.length ? countSeasonSeries([...rooms, r]) : pendingSeason.series_played + 1 })
      } catch {
        setIdentityError('Room created, but the season count could not be updated. Check the season before starting another series.')
      }
    }
    enterGame(r)
  }

  const isSuperHost = !!currentUser?.is_super_host

  function createRoom(season) {
    return <CreateRoom playerId={playerId} playerName={effectiveName} setPlayerName={setPlayerName}
      lockedName={!isGuest} isGuest={isGuest} onLogin={goAuth} onBack={back}
      onCreated={r => handleSeasonRoomCreated(r, season)} seasonId={season?.id} bracketSettings={entry.filters?.bracket} />
  }

  function review() { showSheet(null, 'review') }
  // The editor is a sheet, so it survives the round changing underneath it.
  const draw = combatant => showSheet(combatant, 'draw')
  // A form or draft slot opens the editor itself and keeps the result. It can disappear
  // underneath, for example when the host starts without this player.
  const holding = { heldSheet: sheet?.kind === 'hold' ? sheet.id : null, onHold: id => showSheet({ id }, 'hold'), onCloseHeld: back }
  const canHold = screen === 'workshop-form' || (screen === 'draft' && !room?.combatants?.[playerId]?.length)

  function renderSheet(game) {
    const editing = sheet?.over || sheet
    if (game && editing?.kind === 'edit')
      return <RoundEditor key={editing.id + ':' + editing.roundId} room={game} sheet={editing} isCovered={Boolean(sheet.over)} playerId={playerId} setRoom={setRoom}
        onDraw={c => showSheet(c, 'draw', undefined, editing)} onClose={back} />
    if (!sheet || !game || sheet.kind === 'draw' || sheet.kind === 'hold' || sheet.kind.startsWith('bracket')) return null
    const rounds = game.rounds || []
    const bracket = isBracket(game)
    const current = !bracket && rounds.at(-1)?.combatants.find(c => c.id === sheet.id)
    const fallback = current || transformationRecord(game, sheet.id) || sheet.combatant ||
      [...rounds.flatMap(r => r.combatants || []), ...(game.opening?.combatants || [])].find(c => c.id === sheet.id)
    const editable = entry.page === 'game' && current && (game.host === playerId || current.ownerId === playerId)
    const depth = sheet.depth - (sheet.review ? 1 : 0)
    return <>
      {sheet.review && <RoundReview room={game} showSheet={showSheet} onClose={back} />}
      {depth > 0 && <CombatantSheet key={sheet.id} combatantId={sheet.id} combatant={fallback}
      playerId={inRoom ? undefined : playerId} playerName={effectiveName} onViewCombatant={showSheet}
      onEdit={editable ? () => showSheet(current, 'edit', rounds.at(-1).id) : undefined}
      viewerId={playerId} onDraw={draw} onBack={back} depth={depth} onClose={() => window.history.go(-depth)} />}
    </>
  }

  let content = null
  if (inRoom && !room)
    content = <RestoreRoom entry={entry} playerId={playerId} onHome={goHome} onReady={(game, seat) => {
      if (!currentUser) setPlayerName(seat.name)
      setRoom(game)
    }} />
  else if (screen === 'superhost' && isSuperHost)
    content = <SuperHostScreen currentUser={currentUser} onBack={back} />
  else if (screen === 'workshop-login' && isGuest)
    content = <AuthScreen identity={identity} onLogin={login} onBack={back} />
  else if (screen === 'workshop' || screen === 'workshop-login' || screen === 'workshop-form')
    content = <WorkshopScreen key={screen + playerId} currentUser={currentUser}
      holding={holding} form={screen === 'workshop-form' ? entry : null} onSaved={finishForm}
      onDraw={draw} onOpenForm={(section, id) => open('workshop-form', id, undefined, { section })} onBack={screen === 'workshop-login' ? () => window.history.go(-2) : back} onLogin={goAuth} />
  else if (screen === 'lobbies')
    content = <MyLobbiesScreen lobbies={openLobbies} playerId={playerId} onBack={back} onEnter={resumeRoom} onAcceptInvitation={handleAcceptInvitation} onDeclineInvitation={handleDeclineInvitation} />
  else if (screen === 'profile')
    content = <PlayerProfile key={entry.id} profileId={entry.id} playerId={playerId} onBack={back} onViewCombatant={c => open('fighter', c.id, c)} onViewRoom={id => open('summary', id)} />
  else if (screen === 'players')
    content = <PlayersScreen playerId={playerId} onBack={back} onViewPlayer={id => open('profile', id)} />
  else if (screen === 'fighter' || screen === 'arena')
    content = <ArchiveDetail key={entry.page + entry.id} draw={draw} entry={entry} back={back} open={open} playerId={playerId} playerName={effectiveName} isSuperHost={isSuperHost} />
  else if (screen === 'archive')
    content = <ArchiveScreen playerId={playerId} isSuperHost={isSuperHost} onBack={back} onViewCombatant={c => open('fighter', c.id, c)} onViewArena={a => open('arena', a.id, a)} />
  else if (screen === 'seasons')
    content = <SeasonScreen playerId={playerId} onBack={back} onSelect={s => open('season', s.id, s)} onCreate={() => open('new-season')} />
  else if (screen === 'new-season')
    content = <CreateSeasonForm playerId={playerId} playerName={effectiveName} onBack={back} onCreate={s => replace('season', s.id)} />
  else if (screen === 'season' || (screen === 'create' && entry.id))
    content = <Destination key={entry.id} entry={entry} load={getSeason} back={back}>{season => {
      if (screen === 'create' && season.owner_id !== playerId) return null
      return screen === 'create' ? createRoom(season) :
        <SeasonDetail season={season} playerId={playerId} onBack={back} onStartSeries={s => open('create', s.id)} />
    }}</Destination>
  else if (screen === 'chronicles')
    content = <ChroniclesScreen onBack={back} onSelect={r => open('history-room', r.id, r)} playerId={playerId} onSeasons={() => open('seasons')} />
  else if (screen === 'help')
    content = <HelpModal onClose={back} />
  else if (['summary', 'history-room', 'history-fighter'].includes(screen))
    content = <Destination key={entry.page + entry.id + entry.filters?.fighterId} entry={entry} load={readRoom} back={back}>{game => {
      if (screen === 'summary') return <><GameSummaryScreen sheet={sheet} onCloseSheet={back} showSheet={showSheet} room={game} onClose={back} />{renderSheet(game)}</>
      if (isBracket(game)) {
        const isSeated = [...(game.players || []), ...(game.spectators || [])].some(p => p.id === playerId && !p.left)
        return <><BracketRecordScreen room={game} sheet={sheet} showSheet={showSheet} onCloseSheet={back} onBack={back}
          onReturn={isSeated && !game.cancelledAt ? () => returnToTable(game) : undefined} />{renderSheet(game)}</>
      }
      const view = c => open('history-fighter', game.id, undefined, { fighterId: c.id })
      if (screen === 'history-room')
        return <><ChroniclesRoomDetail showSheet={showSheet} room={game} onBack={back} setViewCombatant={view} playerId={playerId} onNextGame={handleHostNextGame} />{renderSheet(game)}</>
      const fighter = Object.values(revealedHistory(game).combatants || {}).flat().find(c => c.id === entry.filters?.fighterId)
      return fighter && <CombatantScreen key={fighter.id} room={game} combatant={fighter} playerId={playerId} onBack={back} onViewCombatant={view} />
    }}</Destination>
  else if (screen === 'auth')
    content = <AuthScreen identity={identity} onLogin={login} onBack={back} />
  else if (screen === 'admin')
    content = <AdminScreen key={entry.index} tab={entry.id || 'Games'} onTab={tab => open('admin', tab)} onBack={back} />
  else if (screen === 'home' || screen === 'superhost')
    content = <HomeScreen onCreate={() => open('create')} onJoin={() => open('join')} onChronicles={() => open('chronicles')} onArchive={() => open('archive')} onPlayers={() => open('players')} onWorkshop={() => open('workshop')} onSuperHost={() => open('superhost')} onDev={startDevMode} currentUser={currentUser} onLogin={goAuth} onAdmin={() => open('admin')} openLobbies={openLobbies} onLobbies={() => open('lobbies')} onHelp={() => open('help')} />
  else if (screen === 'create')
    content = createRoom()
  else if (screen === 'join')
    content = <JoinRoom playerId={playerId} playerName={effectiveName} setPlayerName={setPlayerName} lockedName={!isGuest} isGuest={isGuest} initialCode={entry.id || ''} spectateMode={!!entry.watching} onJoined={r => enterGame(r)} onSpectated={r => enterGame(r, true)} onViewSummary={r => open('summary', r.id, r)} onBack={back} onLogin={goAuth} openLobbies={openLobbies} onLobbies={() => open('lobbies')} />
  else if (inRoom && isBracket(room))
    content = <BracketsScreen key={room.id} room={room} playerId={playerId} setRoom={setRoom} spectating={screen === 'spectate'} isGuest={isGuest}
      holding={holding} sheet={sheet} showSheet={showSheet} onCloseSheet={back} manageRef={setManageSlot} onDraw={draw} onLogin={goAuth} onHome={goHome} onBack={leave}
      onViewPlayer={id => open('profile', id)} onChronicles={() => open('history-room', room.id)}
      onNextGame={() => open('create', undefined, undefined, { bracket: room.settings })} />
  else if (screen === 'spectate')
    content = <SpectateScreen review={review} showSheet={showSheet} room={room} playerId={playerId} setRoom={setRoom} onHome={goHome} />
  else if (screen === 'lobby')
    content = <LobbyScreen manageRef={setManageSlot} room={room} playerId={playerId} setRoom={setRoom} isGuest={isGuest} isAssistant={isAssistant} onLogin={goAuth} onStart={() => nav('draft')} onBack={back} onHome={goHome} onViewPlayer={id => open('profile', id)} />
  else if (screen === 'draft')
    content = <DraftScreen manageRef={setManageSlot} holding={holding} onDraw={draw} room={room} playerId={playerId} setRoom={setRoom} onDone={() => nav('round')} isGuest={isGuest} onLogin={goAuth} onBack={leave} onHome={goHome} onEndSeries={handleEndSeries} />
  else if (screen === 'round')
    content = <BattleScreen manageRef={setManageSlot} onDraw={draw} review={review} showSheet={showSheet} room={room} playerId={playerId} setRoom={setRoom} isAssistant={isAssistant} onVote={() => nav('vote')} onChronicles={() => open('chronicles')} onHome={goHome} onNextGame={handleHostNextGame} onRejoinNextGame={resumeRoom} />
  else if (screen === 'vote')
    content = <VoteScreen manageRef={setManageSlot} onDraw={draw} review={review} showSheet={showSheet} room={room} playerId={playerId} setRoom={setRoom} isAssistant={isAssistant} onResult={() => nav('round')} onViewPlayer={id => open('profile', id)} onHome={goHome} isGuest={isGuest} onLogin={goAuth} />

  return <PageHeader account={userPill}>{inRoom && <p className="sr-only" role="status">{announcement.text}</p>}{identityError && <div role="alert" style={{ padding: 12 }}><span>{identityError}</span> {retryRoom && <button onClick={() => linkSeat(retryRoom)}>Retry guest link</button>} <button onClick={() => setIdentityError('')}>Dismiss</button></div>}{room && ['lobby', 'draft', 'round', 'vote', 'bracket', 'spectate'].includes(screen) && <RoomAuthority key={room.id + playerId} room={room} playerId={playerId} setRoom={setRoom} spectating={screen === 'spectate'} manageSlot={manageSlot} onNavigate={setScreen} onLeave={goHome} onAuthorityChange={updateAssistance} />}<Suspense fallback={<p className="page-status" role="status">Loading...</p>}>{content}</Suspense>{inRoom && renderSheet(room)}
    <PortraitQueue playerId={playerId} room={room} />
    {sheet?.kind === 'draw' && <PortraitEditor key={sheet.id + sheet.depth} combatantId={sheet.id} name={sheet.combatant?.name} playerId={playerId} onClose={back} />}
    {sheet?.kind === 'hold' && !canHold && <CloseSheet onClose={back} />}</PageHeader>
}
