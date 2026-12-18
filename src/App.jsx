import { activeSeat, gameScreen, roomScreen } from './roomNavigation.js'
import { useCallback, useState, useEffect } from 'react'
import { getRoomsByIds, getActiveRoomsForPlayer, sget, sset, endSeriesDraft, continueSeries, getPendingInvitationsForPlayer, updateRoomInvitationStatus, updateSeason } from './supabase.js'
import { makeBots, makeBotCombatants, playerColor, prepareNextGame } from './gameLogic.js'

// Screens
import HomeScreen from './screens/HomeScreen.jsx'
import MyLobbiesScreen from './screens/MyLobbiesScreen.jsx'
import CreateRoom from './screens/CreateRoom.jsx'
import JoinRoom from './screens/JoinRoom.jsx'
import LobbyScreen from './screens/LobbyScreen.jsx'
import DraftScreen from './screens/DraftScreen.jsx'
import BattleScreen from './screens/BattleScreen.jsx'
import VoteScreen from './screens/VoteScreen.jsx'
import ChroniclesScreen from './screens/ChroniclesScreen.jsx'
import CombatantScreen from './screens/CombatantScreen.jsx'
import AuthScreen from './screens/AuthScreen.jsx'
import AdminScreen from './screens/AdminScreen.jsx'
import PlayersScreen from './screens/PlayersScreen.jsx'
import PlayerProfile from './screens/PlayerProfile.jsx'
import ArchiveScreen from './screens/ArchiveScreen.jsx'
import GlobalCombatantDetail from './screens/GlobalCombatantDetail.jsx'
import ArenaDetailScreen from './screens/ArenaDetailScreen.jsx'
import SpectateScreen from './screens/SpectateScreen.jsx'
import GameSummaryScreen from './screens/GameSummaryScreen.jsx'
import WorkshopScreen from './screens/WorkshopScreen.jsx'
import SuperHostScreen from './screens/SuperHostScreen.jsx'
import SeasonScreen from './screens/SeasonScreen.jsx'
import HelpModal from './components/HelpModal.jsx'
import RoomAuthority from './components/RoomAuthority.jsx'

function UserPill({ currentUser, isGuest, effectiveName, onLogout, onLogin }) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [open])

  const label = isGuest ? `${effectiveName || 'guest'} (guest)` : `⚔ ${currentUser.username}`

  return (
    <div className="account-menu">
      <div
        onClick={e => { e.stopPropagation(); setOpen(o => !o) }}
        style={{ fontSize: 12, padding: '4px 10px', borderRadius: 99, background: 'var(--color-background-secondary)', border: '0.5px solid var(--color-border-tertiary)', color: isGuest ? 'var(--color-text-tertiary)' : 'var(--color-text-primary)', cursor: 'pointer', userSelect: 'none' }}
      >
        {label}
      </div>
      {open && (
        <div style={{ position: 'absolute', right: 0, top: 'calc(100% + 4px)', background: 'var(--color-background-secondary)', border: '0.5px solid var(--color-border-tertiary)', borderRadius: 'var(--border-radius-md)', padding: '4px 0', minWidth: 148, boxShadow: '0 4px 16px rgba(0,0,0,0.18)' }}>
          {isGuest ? (
            <button onClick={onLogin} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 14px', fontSize: 13, background: 'transparent', border: 'none', color: 'var(--color-text-primary)', cursor: 'pointer' }}>
              Log in / Register
            </button>
          ) : (
            <button onClick={onLogout} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 14px', fontSize: 13, background: 'transparent', border: 'none', color: 'var(--color-text-danger)', cursor: 'pointer' }}>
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

// Only these screens participate in Workshop history. Room and recovery
// links retain their own startup flow and never get copied into state.
function workshopPage(state) {
  const page = state?.eightsWorkshop
  return page === 'workshop' || page === 'workshop-login' ? page : null
}

export default function App({ initialActor, identity }) {
  const [requestedScreen, setScreen] = useState(() => _urlJoinCode || _urlSpectateCode || _urlCode ? 'join' : workshopPage(window.history.state) || 'home')

  const [guestId, setGuestId] = useState(initialActor.id)

  // Logged-in user persists via localStorage until explicit logout
  const [currentUser, setCurrentUser] = useState(initialActor.username ? initialActor : null)
  const [identityError, setIdentityError] = useState('')
  const [assistance, setAssistance] = useState(null)
  const playerId    = currentUser?.id   || guestId
  const isGuest     = !currentUser
  const [playerName, setPlayerName] = useState(() => sessionStorage.getItem('eights_pname') || '')
  const effectiveName = currentUser?.username || playerName

  const [openLobbies, setOpenLobbies] = useState([])
  const [viewLobbies, setViewLobbies] = useState(false)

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

  const [afterAuth, setAfterAuth] = useState(null)
  const [room, updateRoom] = useState(null)
  const screen = gameScreen(requestedScreen, room)
  // RoomAuthority depends on this callback. A new identity on every render
  // would restart its timer after each successful heartbeat.
  const setRoom = useCallback(value => {
    updateRoom(current => {
      const next = typeof value === 'function' ? value(current) : value
      return current && next && current.id === next.id && current._revision > next._revision ? current : next
    })
  }, [])
  const isAssistant = !!room && room.host !== playerId && assistance?.roomId === room.id && assistance.hostId === room.host && assistance.actingHostId === playerId
  const [viewCombatant, setViewCombatant] = useState(null)
  const [viewChronicles, setViewChronicles] = useState(false)
  const [viewArchive, setViewArchive] = useState(false)
  const [viewGlobalCombatant, setViewGlobalCombatant] = useState(null)
  const [viewArena, setViewArena] = useState(null)
  const [viewPlayers, setViewPlayers] = useState(false)
  const [viewPlayerProfile, setViewPlayerProfile] = useState(null)
  const [viewHelp, setViewHelp] = useState(false)
  const [viewSuperHost, setViewSuperHost] = useState(false)
  const [viewRoomSummary, setViewRoomSummary] = useState(null)
  const [viewSeasons, setViewSeasons] = useState(false)
  // When a season's "Start series" is tapped, store the season here so the created room
  // can carry the seasonId and series_played can increment after the room is created.
  const [pendingSeason, setPendingSeason] = useState(null)

  async function openRoomSummary(roomId) {
    const r = await sget('room:' + roomId)
    if (r) setViewRoomSummary(r)
  }

  // Open a shareable ?room=CODE link directly to the game summary overlay
  useEffect(() => {
    if (!_urlRoomCode) return
    openRoomSummary(_urlRoomCode)
  }, [])

  useEffect(() => {
    function onPopState(event) {
      const page = workshopPage(event.state)
      setScreen(current => {
        if (current === 'home') return page || current
        if (current === 'workshop' || current === 'workshop-login') return page || 'home'
        return current
      })
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  function openWorkshopPage(page) {
    window.history.pushState({ eightsWorkshop: page }, '')
    setScreen(page)
  }

  function leaveWorkshop() {
    // Forward can revisit the sign-in entry after login. Skip the duplicate
    // Workshop beneath it when using the on-screen Back button.
    window.history.go(screen === 'workshop-login' ? -2 : -1)
  }

  async function login(user) {
    localStorage.setItem('eights_user', JSON.stringify(user))
    setCurrentUser(user)
    setIdentityError('')
    setAfterAuth(null)
    if (screen === 'workshop-login') {
      if (workshopPage(window.history.state) === 'workshop-login') window.history.back()
      return
    }
    if (!room || !activeSeat(room, guestId)) {
      nav(afterAuth || 'home')
      return
    }
    await linkSeat()
  }

  // Keep the game unmounted until the verified account has a matching seat.
  // A failed link retains the previous credential in memory for a retry.
  const [retryRoom, setRetryRoom] = useState(null)
  async function linkSeat(game = room) {
    try {
      const latest = await sget('room:' + game.id)
      if (!activeSeat(latest, guestId)) throw new Error('Could not find your active guest seat.')
      const linked = await identity.linkRoom(latest.id, latest._revision)
      setRetryRoom(null)
      setIdentityError('')
      setRoom(linked)
      nav(roomScreen(linked.phase))
    } catch (error) {
      setRoom(null)
      nav('home')
      setRetryRoom(game)
      setIdentityError(error.message || 'Could not link your guest game.')
    }
  }

  async function logout() {
    const guest = await identity.logout()
    setRetryRoom(null)
    setOpenLobbies([])
    setGuestId(guest.id)
    localStorage.removeItem('eights_user')
    setCurrentUser(null)
    setRoom(null)
    if (screen !== 'workshop') nav('home')
  }

  const nav = s => setScreen(s)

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
    setRoom(newRoom)
    nav('draft')
  }

  // Single entry point for all login flows. Pass an explicit target screen to
  // return to after auth; omit to return to whatever screen is currently active.
  function goAuth(target) {
    if (screen === 'workshop') return openWorkshopPage('workshop-login')
    if (screen === 'workshop-login') return
    setAfterAuth(target ?? screen)
    nav('auth')
  }

  const userPill = <UserPill
    currentUser={currentUser}
    isGuest={isGuest}
    effectiveName={effectiveName}
    onLogout={logout}
    onLogin={() => goAuth(room ? screen : 'home')}
  />

  async function handleHostNextGame(completedRoom) {
    const roomCode = Math.random().toString(36).slice(2, 6).toUpperCase()
    const { newRoom } = prepareNextGame(completedRoom, { newRoomCode: roomCode, hostId: playerId })
    const savedRoom = await continueSeries(completedRoom.id, completedRoom._revision, newRoom)
    setRoom(savedRoom)
    nav('draft')
  }

  async function handleEndSeries() {
    if (!room) { goHome(); return }
    if (room.prevRoomId) await endSeriesDraft(room.id, room._revision)
    else await sset('room:' + room.id, { ...room, phase: 'ended', cancelledAt: Date.now() })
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
    setRoom(latest)
    setViewLobbies(false)
    nav(roomScreen(latest.phase))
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
    setRoom(updated)
    setViewLobbies(false)
    nav('lobby')
  }

  async function handleDeclineInvitation(invitation) {
    await updateRoomInvitationStatus(invitation.id, 'declined')
    await refreshLobbies()
  }

  function goHome() { setAssistance(null); setRoom(null); refreshLobbies(); nav('home') }

  function handleSeasonStartSeries(season) {
    setPendingSeason(season)
    setViewSeasons(false)
    nav('create')
  }

  async function handleSeasonRoomCreated(r) {
    setRoom(r)
    if (pendingSeason) {
      try {
        await updateSeason(pendingSeason.id, { series_played: pendingSeason.series_played + 1 })
      } catch (e) {
        console.error('updateSeason series_played failed', e)
      }
      setPendingSeason(null)
    }
    nav('lobby')
  }

  const isSuperHost = !!currentUser?.is_super_host

  let content = null
  if (viewSuperHost)
    content = <SuperHostScreen currentUser={currentUser} onBack={() => setViewSuperHost(false)} />
  else if (screen === 'workshop-login' && isGuest)
    content = <AuthScreen identity={identity} onLogin={login} onBack={() => window.history.back()} />
  else if (screen === 'workshop' || screen === 'workshop-login')
    content = <WorkshopScreen currentUser={currentUser} onBack={leaveWorkshop} onLogin={() => goAuth('workshop')} />
  else if (viewLobbies)
    content = <MyLobbiesScreen lobbies={openLobbies} playerId={playerId} onBack={() => { setViewLobbies(false); refreshLobbies() }} onEnter={resumeRoom} onAcceptInvitation={handleAcceptInvitation} onDeclineInvitation={handleDeclineInvitation} />
  else if (viewPlayers && viewPlayerProfile)
    content = <PlayerProfile profileId={viewPlayerProfile} playerId={playerId} onBack={() => setViewPlayerProfile(null)} onViewCombatant={c => setViewGlobalCombatant(c)} onViewRoom={openRoomSummary} />
  else if (viewPlayers)
    content = <PlayersScreen playerId={playerId} onBack={() => setViewPlayers(false)} onViewPlayer={id => setViewPlayerProfile(id)} />
  else if (viewGlobalCombatant)
    content = <GlobalCombatantDetail key={viewGlobalCombatant?.id} combatant={viewGlobalCombatant} playerId={playerId} playerName={effectiveName} isSuperHost={isSuperHost} onBack={() => setViewGlobalCombatant(null)} onViewCombatant={setViewGlobalCombatant} />
  else if (viewArena)
    content = <ArenaDetailScreen key={viewArena?.id} arena={viewArena} playerId={playerId} isSuperHost={isSuperHost} onBack={() => setViewArena(null)} onViewArena={setViewArena} />
  else if (viewArchive)
    content = <ArchiveScreen playerId={playerId} isSuperHost={isSuperHost} onBack={() => setViewArchive(false)} onViewCombatant={c => setViewGlobalCombatant(c)} onViewArena={a => setViewArena(a)} />
  else if (viewSeasons)
    content = <SeasonScreen playerId={playerId} playerName={effectiveName} onBack={() => setViewSeasons(false)} onStartSeries={handleSeasonStartSeries} />
  else if (viewChronicles)
    content = <ChroniclesScreen onBack={() => setViewChronicles(false)} setViewCombatant={c => { setViewCombatant(c); setViewChronicles(false) }} playerId={playerId} onNextGame={r => { setViewChronicles(false); handleHostNextGame(r) }} onSeasons={() => { setViewChronicles(false); setViewSeasons(true) }} />
  else if (viewCombatant)
    content = <CombatantScreen room={room} combatant={viewCombatant} playerId={playerId} onBack={() => setViewCombatant(null)} onViewCombatant={setViewCombatant} />
  else if (screen === 'auth')
    content = <AuthScreen identity={identity} onLogin={login} onBack={() => { nav(afterAuth || 'home'); setAfterAuth(null) }} />
  else if (screen === 'admin')
    content = <AdminScreen onBack={() => nav('home')} />
  else if (screen === 'home')
    content = <HomeScreen onCreate={() => nav('create')} onJoin={() => nav('join')} onChronicles={() => setViewChronicles(true)} onArchive={() => setViewArchive(true)} onPlayers={() => setViewPlayers(true)} onWorkshop={() => openWorkshopPage('workshop')} onSuperHost={() => setViewSuperHost(true)} onDev={startDevMode} currentUser={currentUser} onLogin={() => nav('auth')} onLogout={logout} onAdmin={() => nav('admin')} openLobbies={openLobbies} onLobbies={() => setViewLobbies(true)} onHelp={() => setViewHelp(true)} />
  else if (screen === 'create')
    content = <CreateRoom playerId={playerId} playerName={effectiveName} setPlayerName={setPlayerName} lockedName={!isGuest} isGuest={isGuest} onLogin={() => goAuth('create')} onCreated={pendingSeason ? handleSeasonRoomCreated : r => { setRoom(r); nav('lobby') }} onBack={pendingSeason ? () => { setPendingSeason(null); setViewSeasons(true) } : () => nav('home')} seasonId={pendingSeason?.id} />
  else if (screen === 'join')
    content = <JoinRoom playerId={playerId} playerName={effectiveName} setPlayerName={setPlayerName} lockedName={!isGuest} isGuest={isGuest} initialCode={_urlJoinCode || _urlSpectateCode || _urlCode} spectateMode={!!_urlSpectateCode} onJoined={r => { setRoom(r); nav(roomScreen(r.phase)) }} onSpectated={r => { setRoom(r); nav('spectate') }} onBack={() => nav('home')} onLogin={() => goAuth('join')} openLobbies={openLobbies} onLobbies={() => setViewLobbies(true)} />
  else if (screen === 'spectate')
    content = <SpectateScreen room={room} playerId={playerId} setRoom={setRoom} onHome={goHome} />
  else if (screen === 'lobby')
    content = <LobbyScreen room={room} playerId={playerId} setRoom={setRoom} isGuest={isGuest} isAssistant={isAssistant} onLogin={() => goAuth('lobby')} onStart={() => nav('draft')} onBack={goHome} onViewPlayer={setViewPlayerProfile} />
  else if (screen === 'draft')
    content = <DraftScreen room={room} playerId={playerId} setRoom={setRoom} onDone={() => nav('round')} isGuest={isGuest} onLogin={() => goAuth('draft')} onBack={goHome} onEndSeries={handleEndSeries} />
  else if (screen === 'round')
    content = <BattleScreen room={room} playerId={playerId} setRoom={setRoom} isAssistant={isAssistant} onVote={() => nav('vote')} onChronicles={() => setViewChronicles(true)} onHome={goHome} onNextGame={handleHostNextGame} onRejoinNextGame={resumeRoom} />
  else if (screen === 'vote')
    content = <VoteScreen room={room} playerId={playerId} setRoom={setRoom} isAssistant={isAssistant} onResult={() => nav('round')} onViewPlayer={setViewPlayerProfile} onHome={goHome} isGuest={isGuest} onLogin={() => goAuth('vote')} />

  return <>{userPill}{identityError && <div role="alert" style={{ padding: 12 }}><span>{identityError}</span> {retryRoom && <button onClick={() => linkSeat(retryRoom)}>Retry guest link</button>} <button onClick={() => setIdentityError('')}>Dismiss</button></div>}{room && ['lobby', 'draft', 'round', 'vote', 'spectate'].includes(screen) && <RoomAuthority key={room.id + playerId} room={room} playerId={playerId} setRoom={setRoom} spectating={screen === 'spectate'} onNavigate={setScreen} onLeave={goHome} onAuthorityChange={setAssistance} />}{content}{viewHelp && <HelpModal onClose={() => setViewHelp(false)} />}{viewRoomSummary && <GameSummaryScreen room={viewRoomSummary} onClose={() => setViewRoomSummary(null)} />}</>
}
