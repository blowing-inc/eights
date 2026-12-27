import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import AvatarWithHover from '../components/AvatarWithHover.jsx'
import ConnectionStatus from '../components/ConnectionStatus.jsx'
import Pill from '../components/Pill.jsx'
import ShareLinkButton from '../components/ShareLinkButton.jsx'
import SpectatorList from '../components/SpectatorList.jsx'
import { createRoomInvitation, deleteRoomInvitation, searchUsers } from '../supabase.js'
import { usePendingInvitations } from '../hooks/usePendingInvitations.js'
import { useUnsavedWork } from '../navigation.js'
import { Button, Confirm, Problem, count } from './Bits.jsx'
import { playlistProblem } from '../bracketRules.js'
import BracketsSettings, { SettingsSummary } from './BracketsSettings.jsx'
import { playerArenaSlots, shareLabel } from './bracketLayout.js'
import { useActions } from './useActions.js'

function Invitations({ view, playerId }) {
  const [pending, setPending] = usePendingInvitations(view.id, view.players, true)
  const [isOpen, setIsOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState(null)
  const [failure, setFailure] = useState(null) // 'send' | 'cancel' | null
  const [isSending, setIsSending] = useState(false)
  useEffect(() => {
    if (!query.trim()) return
    let active = true
    const timer = setTimeout(() => searchUsers({ query, pageSize: 8 }).then(({ items }) => { if (active) setFound(items) }), 300)
    return () => { active = false; clearTimeout(timer) }
  }, [query])
  const taken = new Set([...view.players.map(p => p.id), ...pending.map(p => p.invitee_id)])
  const options = (query.trim() && found || []).filter(user => !taken.has(user.id))

  async function invite(user) {
    setIsSending(true)
    const id = await createRoomInvitation(view.id, user.id, user.username, playerId)
    setIsSending(false)
    setFailure(id ? null : 'send')
    if (id) { setPending(known => [...known, { id, invitee_id: user.id, invitee_name: user.username }]); setQuery('') }
  }
  async function cancel(id) {
    const isCanceled = await deleteRoomInvitation(id)
    setFailure(isCanceled ? null : 'cancel')
    if (isCanceled) setPending(known => known.filter(p => p.id !== id))
  }

  return <>
    {pending.length > 0 && <ul className="bk-people">{pending.map(p => <li key={p.id}>
      <span className="bk-person">{p.invitee_name}</span><Pill>invited</Pill>
      <Button kind="quiet" aria-label={'Cancel the invitation for ' + p.invitee_name} onClick={() => cancel(p.id)}><X /></Button>
    </li>)}</ul>}
    {failure && <p role="alert" className="bk-error">Could not {failure} the invitation. Try again.</p>}
    {!isOpen ? <Button onClick={() => setIsOpen(true)}>Invite a player</Button> : <div className="bk-panel">
      <label className="bk-field">Registered player
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search by username…" autoFocus />
      </label>
      {query.trim() && found && !options.length && <p className="bk-note">No registered players found.</p>}
      {options.map(user => <Button key={user.id} disabled={isSending} onClick={() => invite(user)}>Invite {user.username}</Button>)}
      <div className="bk-row"><Button kind="quiet" onClick={() => { setIsOpen(false); setQuery('') }}>Done</Button></div>
    </div>}
  </>
}

function SettingsPanel({ view, api, run, busy }) {
  const [draft, setDraft] = useState(null)
  const isChanged = draft && JSON.stringify(draft) !== JSON.stringify(view.settings)
  useUnsavedWork(Boolean(isChanged))
  async function save() { if (await run('update_settings', { settings: draft })) setDraft(null) }
  if (!draft) return <section className="bk-panel" aria-label="Settings">
    <div className="bk-head"><h3>Settings</h3>{view.you.isHost && <button type="button" className="round-button" onClick={() => setDraft(view.settings)}>Change</button>}</div>
    <SettingsSummary settings={view.settings} />
  </section>
  return <section className="bk-panel" aria-label="Settings">
    <h3>Settings</h3>
    <BracketsSettings value={draft} onChange={setDraft} api={api} disabled={Boolean(busy)} />
    <div className="bk-row">
      <Button kind="primary" disabled={!isChanged || Boolean(busy)} onClick={save}>{busy === 'update_settings' ? 'Saving…' : 'Save settings'}</Button>
      <Button kind="quiet" onClick={() => setDraft(null)}>Cancel</Button>
    </div>
  </section>
}

// What everyone is about to be asked for, so nobody is surprised by the draft.
export function AssignmentForecast({ settings, players }) {
  const arenas = playerArenaSlots(settings)
  const combatants = shareLabel(settings.fieldSize, players, 'combatant')
  return <p className="bk-note">
    With {count(players, 'player')}, everyone gets {combatants}{arenas > 0 && ' and ' + shareLabel(arenas, players, 'arena')}.
    {' '}Extras are dealt at random. Everyone votes, whatever they are dealt.
  </p>
}

export default function BracketsLobby({ view, act, api, playerId, presentIds, isGuest, onLogin, onViewPlayer, manageRef }) {
  const { run, busy, problem, dismiss } = useActions(act)
  const { isHost, canHost, role } = view.you
  const missing = playlistProblem(view.settings)?.kind === 'missing'

  async function start() {
    await run('start_draft')
  }
  const tooSmall = problem?.code === 'playlist_small'

  return <div className="bk-page bk-lobby">
    <header className="bk-head"><h2>Room {view.code}</h2><SpectatorList spectators={view.spectators} />
      <p>Build the field together. The combatants compete and the table decides.</p></header>
    <div className="lobby">
    <div className="bk-stack">
    <div className="bk-code" aria-label={'Room code ' + view.code.split('').join(' ')}>{view.code}</div>
    <div className="share-links">
      <ShareLinkButton code={view.code} />
      {view.settings.spectatorsAllowed && <ShareLinkButton code={view.code} spectate />}
    </div>
    </div>
    <section className="bk-stack lobby-players" aria-label="Players">
      <h3>Players ({view.players.length})</h3>
      <ConnectionStatus players={view.players} presentIds={presentIds} isHost={isHost} roomCode={view.code} />
      <ul className="bk-people">{view.players.map(p => <li key={p.id} data-seat={p.id}>
        <AvatarWithHover player={p} onViewProfile={p.isBot ? null : onViewPlayer} />
        <span className="bk-person">{p.name}</span>
        {p.isBot && <Pill>bot</Pill>}
        {p.id === view.host && <Pill>host</Pill>}
        {isHost && p.id !== playerId && <Confirm kind="quiet" label={<><X /><span className="sr-only">Remove {p.name}</span></>} question={'Remove ' + p.name + '?'} yes="Remove"
          disabled={Boolean(busy)} onConfirm={() => run('remove_seat', { playerId: p.id })} />}
      </li>)}</ul>
      {isHost && <div className="bk-row"><Button disabled={Boolean(busy)} onClick={() => run('add_bot')}>Add a bot</Button></div>}
      {isHost && <Invitations view={view} playerId={playerId} />}
    </section>

    <div className="bk-stack">
    <SettingsPanel view={view} api={api} run={run} busy={busy} />
    <AssignmentForecast settings={view.settings} players={view.players.length} />

    {tooSmall ? <div className="round-notice" data-tone="warning" role="alert">
      <p>{problem.text}</p>
      <p>Choose Change in Settings to use fewer arenas, pick another Playlist or let players fill the gap. Nobody has been dealt anything yet.</p>
    </div> : <Problem problem={problem} onDismiss={dismiss} />}

    {canHost ? <div className="bk-stack">
      {isGuest && isHost && <p className="bk-note">You are hosting as a guest. Return in this browser to keep your seat, or <button type="button" className="bk-link" onClick={onLogin}>log in first</button>.</p>}
      {missing && <p role="status" className="bk-error">Choose an Arena Playlist in Settings before starting.</p>}
      <Button kind="primary" wide disabled={view.players.length < 2 || missing || Boolean(busy)} onClick={start}>{busy === 'start_draft' ? 'Dealing assignments…' : 'Start Draft'}</Button>
      {view.players.length < 2 && <p className="bk-note">Wait for one more player, or add a bot.</p>}
    </div> : role === 'player' ? <p role="status" className="bk-note">Waiting for the host to start the draft.</p>
      : <p role="status" className="bk-note">You are watching. The host has not started the draft yet.</p>}

    <div className="bk-row">
      {isHost && <Confirm label="Cancel room" question="Remove this room?" yes="Yes, cancel it" onConfirm={() => run('cancel_room')} />}
      {!isHost && role === 'player' && <Button disabled={Boolean(busy)} onClick={() => run('leave_lobby')}>Leave room</Button>}
    </div>
    <div className="round-manage" ref={manageRef} />
    </div>
    </div>
  </div>
}
