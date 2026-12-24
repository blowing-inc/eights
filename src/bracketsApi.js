// The Brackets data adapter: what this player may see, what they may ask for and
// when to look again. The database decides everything else. See docs/brackets.md.
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { playerColor, uid } from './gameLogic.js'
import { normalizeBracketSettings } from './bracketRules.js'
import { isCatchUp, markCatchUp } from './catchUp.js'
import { addPortraits } from './portraitStore.js'
import {
  getPlayerRecentCombatants, getPlayerStashedCombatants, getPlaylistPickerOptions, getPlaylistSizes, getWorkshopArenas,
  leaveLobby, searchCombatants, listPublishedArenas, sget, sset, subscribeToRoom, supabase,
} from './supabase.js'

const OFFLINE = 'Could not reach the game. Check your connection and try again.'

/** Refusals carry a sentence for the player and a code for the screen. */
export function bracketError(error) {
  const known = error?.details && /^[a-z_]+$/.test(error.details)
  const reason = new Error(known ? error.message : OFFLINE)
  reason.code = known ? error.details : 'offline'
  if (known && error.hint) try { Object.assign(reason, JSON.parse(error.hint)) } catch { /* the sentence is enough */ }
  return reason
}

// The lobby holds no secrets, so it uses the same saves as Classic.
const lobbyChanges = {
  update_settings: (room, { settings }) => ({ ...room, settings: normalizeBracketSettings(settings) }),
  add_bot(room) {
    const taken = new Set(room.players.map(p => p.name))
    const name = ['Bot Alpha', 'Bot Beta', 'Bot Gamma', 'Bot Delta'].find(n => !taken.has(n)) || 'Bot ' + (room.players.length + 1)
    return { ...room, players: [...room.players, { id: 'bot_' + uid(), name, color: playerColor(room.players.length), ready: true, isBot: true }] }
  },
  remove_seat: (room, { playerId }) => ({ ...room, players: room.players.filter(p => p.id !== playerId || p.id === room.host) }),
  cancel_room: room => ({ ...room, phase: 'ended', cancelledAt: Date.now() }),
}

async function send(room, action, { requestId = crypto.randomUUID(), ...payload }) {
  if (action === 'leave_lobby') return leaveLobby(room.id)
  if (lobbyChanges[action]) {
    const latest = await sget('room:' + room.id, { throwOnError: true })
    if (latest?.phase !== 'lobby') throw bracketError({ message: 'This room has left the lobby.', details: 'stale' })
    const next = lobbyChanges[action](latest, payload)
    await sset('room:' + room.id, next)
    return next
  }
  const isPreview = action === 'preview_correction'
  const { data, error } = await (isPreview
    ? supabase.rpc('eights_bracket_preview', { p_room_id: room.id, p_payload: payload })
    : supabase.rpc('eights_bracket_act', {
        p_room_id: room.id, p_action: action, p_payload: payload, p_request_id: requestId, p_expected_revision: room._revision,
      }))
  if (error) throw bracketError(error)
  return data
}

/** Join a bracket already under way, as someone who watches and reacts. */
export const spectateBracket = (room, name) => send(room, 'spectate', { name })

/** Every portrait inside a view. A secret combatant's images can be read nowhere else. */
export function portraitsIn(view) {
  const rows = new Map()
  const look = value => {
    if (!value || typeof value !== 'object') return
    if (value.portrait?.combatant_id) rows.set(value.portrait.id, value.portrait)
    Object.values(value).forEach(look)
  }
  look(view)
  return [...rows.values()]
}

// Anyone in a lobby can see all of it. Later phases get this from the server.
export function lobbyView(room, playerId) {
  if (room.you) return room
  const seat = room.players.some(p => p.id === playerId && !p.isBot)
  const isHost = room.host === playerId
  return { ...room, settings: normalizeBracketSettings(room.settings),
    you: { id: playerId, role: seat ? 'player' : room.spectators?.some(s => s.id === playerId) ? 'spectator' : null, isHost, canHost: isHost } }
}

/** A slow reply must never replace something newer that is already on screen. */
export const isCurrent = (next, shown) => Boolean(next) && (next._revision ?? 0) >= (shown?._revision ?? 0)

/**
 * Keeps one bracket current and sends this player's actions.
 * The public room row says that something changed. Each device then asks for its own
 * view, so private work never travels through Realtime.
 */
export function useBracket(room, playerId, setRoom) {
  const latest = useRef(room)
  useEffect(() => { latest.current = room }, [room])
  const reading = useRef(null)
  const catchingUp = useRef(false)
  // A slow reply must not bring back a game the player has already left.
  const isOpen = useRef(false)
  useEffect(() => {
    isOpen.current = true
    return () => { isOpen.current = false }
  }, [room.id])
  const show = useCallback(next => { if (isOpen.current) setRoom(next) }, [setRoom])

  const refresh = useCallback(() => {
    // Join the read already on its way. Anything that changes after it starts sends its own signal.
    reading.current ??= sget('room:' + latest.current.id).then(next => {
      reading.current = null
      // A read that also serves a reconnect counts as catching up.
      if (catchingUp.current) markCatchUp(next)
      catchingUp.current = false
      if (isCurrent(next, latest.current)) show(next)
      return next
    })
    return reading.current
  }, [show])

  useEffect(() => subscribeToRoom(latest.current, async row => {
    if (isCatchUp(row)) catchingUp.current = true
    const next = await refresh()
    // That read may have started before this change was saved.
    if (next && next._revision < row._revision) refresh()
  }), [room.id, refresh])

  useEffect(() => { addPortraits(portraitsIn(room)) }, [room])

  const act = useCallback(async (action, payload = {}) => {
    try {
      const result = await send(latest.current, action, payload)
      if (action !== 'preview_correction' && isCurrent(result, latest.current)) show(result)
      return result
    } catch (reason) {
      // Someone else got there first. Show what they did along with the reason.
      if (reason.code !== 'offline') await refresh()
      throw reason
    }
  }, [refresh, show])

  const api = useMemo(() => bracketLibrary(playerId), [playerId])
  const view = useMemo(() => room.phase === 'lobby' ? lobbyView(room, playerId) : room, [room, playerId])
  return { view, act, api }
}

const arenaChoice = arena => ({ id: arena.id, name: arena.name, description: arena.bio || '', houseRules: arena.rules || '', owner_name: arena.owner_name, status: arena.status })

/** Existing creations a player can bring, and Playlists a host can deal from. */
export const bracketLibrary = playerId => ({
  searchCombatants,
  recentCombatants: () => getPlayerRecentCombatants(playerId),
  stashedCombatants: () => getPlayerStashedCombatants(playerId),
  searchArenas: async query => (await listPublishedArenas({ query, pageSize: 8 })).items.map(arenaChoice),
  stashedArenas: async () => (await getWorkshopArenas(playerId)).filter(a => a.status === 'stashed').map(arenaChoice),
  async playlists() {
    const playlists = await getPlaylistPickerOptions(playerId)
    const sizes = await getPlaylistSizes(playlists.map(p => p.id))
    return playlists.map(p => ({ id: p.id, name: p.name, arenaCount: sizes[p.id] || 0 }))
  },
})
