import { bracketHeadline, isBracket } from './bracketStory.js'
import { activeSeat, LIVE_PHASES } from './roomNavigation.js'
import { classicPlayerCareer, computeCombatantRivalries, computeCombatantStory, isNameTaken } from './gameLogic.js'
import { createClient } from '@supabase/supabase-js'
import { markCatchUp } from './catchUp.js'
import { listen } from './listen.js'
import { createSessionFetch } from './sessionFetch.js'
import { anyContaining, containing, matching } from './search.js'
import { readRoomPages } from './roomPages.js'
import { withoutUndoneForms } from './lineage.js'

const sortByUpdatedDesc = rows => [...rows].sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))

function fetchAllRoomRows(columns = 'id, data', applyFilter = q => q) {
  return readRoomPages((lastId, limit) => {
    let q = applyFilter(supabase.from('rooms').select(columns)).order('id', { ascending: true }).limit(limit)
    if (lastId !== null) q = q.gt('id', lastId)
    return q
  })
}

// Many combatants share a win count, and the database may order equals differently for each
// page. The id settles it, so no page repeats a row that another page then leaves out.
const inPages = (sorted, page, pageSize) =>
  sorted.order('id').range(page * pageSize, (page + 1) * pageSize - 1)

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!supabaseUrl || !supabaseKey) {
  console.error('⚠️  Missing Supabase env vars. Copy .env.example to .env and fill in your project credentials.')
}

// Keep module loading safe so the setup message in main.jsx can render.
// The application is not mounted when either value is missing.
const clientUrl = supabaseUrl || 'http://127.0.0.1:54321'
export const supabase = createClient(clientUrl, supabaseKey || 'missing-configuration',
  typeof window === 'undefined' ? {} : { global: { fetch: createSessionFetch(clientUrl, window.localStorage) } })

export async function issueGuestRecovery(roomId, guestId) {
  const { data, error } = await supabase.rpc('eights_issue_guest_recovery', {
    p_token: localStorage.getItem('eights_session_token'), p_room_id: roomId, p_guest_id: guestId,
  })
  if (error || data?.error) throw new Error(error?.message || data.error)
  return data.token
}

export async function revokeGuestRecovery(roomId, guestId) {
  const { data, error } = await supabase.rpc('eights_revoke_guest_recovery', {
    p_token: localStorage.getItem('eights_session_token'), p_room_id: roomId, p_guest_id: guestId,
  })
  if (error) throw new Error(error.message)
  return data
}

// ─── In-memory cache ──────────────────────────────────────────────────────────
const _cache = {}
const CACHE_TTL = 5 * 60 * 1000 // 5 minutes

function getCached(key) {
  const entry = _cache[key]
  if (!entry) return null
  if (Date.now() - entry.ts > CACHE_TTL) { delete _cache[key]; return null }
  return entry.data
}
function setCached(key, data) { _cache[key] = { data, ts: Date.now() } }
function bustCache(key) { delete _cache[key] }

export async function sget(key, { throwOnError = false } = {}) {
  try {
    const id = key.replace(/^room:/, '')
    const { data, error } = await supabase.from('rooms').select('data').eq('id', id).maybeSingle()
    if (error) throw error
    const room = data?.data ?? null
    // The stored row is what a stranger may know. Players get their own view of a bracket.
    if (room?.mode !== 'brackets' || room.phase === 'lobby' || room.cancelledAt) return room
    const own = await supabase.rpc('eights_bracket_view', { p_room_id: id })
    if (own.error) throw own.error
    return own.data
  } catch (e) {
    if (throwOnError) throw e
    console.error('sget exception', e)
    return null
  }
}

export async function sset(key, val, { quietOnCodes } = {}) {
  try {
    const id = key.replace(/^room:/, '')
    const { data: revision, error } = await supabase.rpc('eights_save_room_authorized', {
      p_id: id, p_data: val, p_expected_revision: val._revision ?? null,
    })
    if (error) throw error
    val._revision = revision
  } catch (error) {
    if (!quietOnCodes?.includes(error?.code)) console.error('sset error', error)
    if (typeof window !== 'undefined' && !quietOnCodes?.includes(error?.code)) {
      window.dispatchEvent(new Event('eights:room-save-failed'))
    }
    throw error
  }
}

const ROOM_CHANGED = '40001'
const SAVE_ATTEMPTS = 8

// Saves one person's change to a room that others are changing too. When someone else saved
// first, this reads the room again and applies the change to what is there now.
// `change` gets the latest room and returns the next one, or null when it no longer applies.
// Resolves to the saved room, or null if nothing was saved. Rejects when the room could not be
// read or saved. Only use it for changes that still make sense on top of anyone else's.
export async function updateRoom(id, change, { quietOnCodes = [] } = {}) {
  for (let attempt = 1; ; attempt++) {
    const room = await sget('room:' + id, { throwOnError: true })
    const next = room && await change(room)
    if (!next) return null
    const isLast = attempt === SAVE_ATTEMPTS
    try {
      await sset('room:' + id, next, { quietOnCodes: isLast ? quietOnCodes : [...quietOnCodes, ROOM_CHANGED] })
      return next
    } catch (error) {
      if (isLast || error?.code !== ROOM_CHANGED) throw error
    }
    // Random waits keep the same people from meeting again.
    await new Promise(resolve => setTimeout(resolve, Math.random() * 150 * attempt))
  }
}

export async function endSeriesDraft(roomId, revision) {
  try {
    const { error } = await supabase.rpc('eights_end_series_draft', {
      p_room_id: roomId, p_expected_revision: revision,
    })
    if (error) throw error
  } catch (error) {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('eights:room-save-failed'))
    throw error
  }
}

export async function continueSeries(previousId, revision, newRoom) {
  try {
    const { data, error } = await supabase.rpc('eights_continue_series', {
      p_previous_id: previousId, p_expected_revision: revision, p_new_room: newRoom,
    })
    if (error) throw error
    return data
  } catch (error) {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('eights:room-save-failed'))
    throw error
  }
}

export async function saveRoomVariant(room, variant) {
  try {
    const { data, error } = await supabase.rpc('eights_save_room_variant', {
      p_room_id: room.id, p_expected_revision: room._revision, p_data: room, p_variant: variant,
    })
    if (error) throw error
    room._revision = data
  } catch (error) {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('eights:room-save-failed'))
    throw error
  }
}

export async function saveArenaVariant(room, variant) {
  try {
    const { data, error } = await supabase.rpc('eights_save_arena_variant', {
      p_room_id: room.id, p_expected_revision: room._revision, p_data: room, p_variant: variant,
    })
    if (error) throw error
    room._revision = data
  } catch (error) {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('eights:room-save-failed'))
    throw error
  }
}

export async function removeDraftPlayer(roomId, playerId, revision) {
  try {
    const { data, error } = await supabase.rpc('eights_remove_draft_player', {
      p_room_id: roomId, p_player_id: playerId, p_expected_revision: revision,
    })
    if (error) throw error
    return data
  } catch (error) {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('eights:room-save-failed'))
    throw error
  }
}

export async function sdelete(roomId) {
  try {
    const id = roomId.replace(/^room:/, '')
    const { error } = await supabase.from('rooms').delete().eq('id', id)
    if (error) console.error('sdelete error', error)
  } catch (e) { console.error('sdelete exception', e) }
}

// Admin room delete — routes through admin-action Edge Function (service role key,
// bypasses RLS). Use this from admin UI instead of sdelete, which is anon-keyed
// and blocked by RLS.
export async function adminDeleteGame(roomId) {
  await callAdminAction('delete-game', { roomId: roomId.replace(/^room:/, '') })
}

export async function adminEndGame(roomId, revision) {
  await callAdminAction('end-game', { roomId: roomId.replace(/^room:/, ''), revision })
}

// Credit from a published championship is taken back until the host publishes again.
export async function adminReopenBracket(roomId) {
  await callAdminAction('reopen-bracket', { roomId })
}

// Fetch specific rooms by id array (for lobby tracking)
export async function getRoomsByIds(ids) {
  if (!ids.length) return []
  try {
    const { data, error } = await supabase.from('rooms').select('data').in('id', ids)
    if (error) { console.error('getRoomsByIds error', error); return [] }
    return (data || []).map(row => row.data).filter(Boolean)
  } catch (e) { console.error('getRoomsByIds exception', e); return [] }
}

// Fetch all rooms ordered by most recently updated
export async function slist() {
  try {
    const data = sortByUpdatedDesc(await fetchAllRoomRows('id, data, updated_at'))
    return data.map(row => row.data).filter(Boolean)
  } catch (e) { console.error('slist exception', e); return [] }
}

// Restored guests also need their seats on a device without saved codes.
export async function getActiveRoomsForPlayer(playerId) {
  if (!playerId) return []
  const data = sortByUpdatedDesc(await fetchAllRoomRows('id, data, updated_at', q => q
    .in('data->>phase', LIVE_PHASES)
    .contains('data', { players: [{ id: playerId }] })))
  return data.map(row => row.data).filter(r => !r.devMode && activeSeat(r, playerId))
}

export async function leaveLobby(roomId) {
  const { error } = await supabase.rpc('eights_leave_lobby', { p_room_id: roomId })
  if (error) throw error
}

// Public lobbies for the join screen browser.
// Only return playable public lobbies. Fetch familiar host IDs separately so
// a returning player never needs to download old rosters, votes and chat here.
export async function getPublicLobbies(playerId = null) {
  try {
    const data = sortByUpdatedDesc(await fetchAllRoomRows('id, data, updated_at', q => q
      .eq('data->>phase', 'lobby').eq('data->settings->>isPublic', 'true')))
    const hostFrequency = new Map()
    const publicLobbies = []
    for (const row of (data || [])) {
      const r = row.data
      if (!r || r.devMode) continue
      if (r.phase === 'lobby' && r.settings?.isPublic && !r.nextRoomId) {
        publicLobbies.push({
          code:        r.id,
          hostId:      r.host,
          hasSeat:     !!playerId && (r.players || []).some(p => !p.isBot && p.id === playerId),
          hostName:    (r.players || []).find(p => p.id === r.host)?.name || 'Unknown',
          playerCount: (r.players || []).filter(p => !p.isBot).length,
          createdAt:   r.createdAt,
          arenaMode:   r.settings?.arenaMode || 'none',
          mode:        r.mode || 'classic',
          fieldSize:   r.settings?.fieldSize,
        })
      }
    }
    if (playerId && publicLobbies.length) {
      try {
        const past = await fetchAllRoomRows('id,host:data->>host,dev:data->devMode', q => q
          .eq('data->>phase', 'ended').contains('data', { players: [{ id: playerId }] })
          .not('data', 'cs', JSON.stringify({ players: [{ id: playerId, isBot: true }] })))
        for (const { host, dev } of past) {
          if (!dev) hostFrequency.set(host, (hostFrequency.get(host) || 0) + 1)
        }
      } catch (historyError) {
        console.error('Could not rank familiar hosts', historyError)
      }
    }
    return publicLobbies
      .map(lobby => ({ ...lobby, timesPlayedWithHost: hostFrequency.get(lobby.hostId) || 0 }))
      .sort((a, b) =>
        b.timesPlayedWithHost - a.timesPlayedWithHost ||
        b.playerCount - a.playerCount ||
        b.createdAt - a.createdAt
      )
  } catch (e) { console.error('getPublicLobbies exception', e); return null }
}

// ─── Realtime ────────────────────────────────────────────────────────────────

// Subscribe to live updates for a single room row.
// onUpdate receives the full room data object whenever it changes.
// Returns an unsubscribe function — call it in your useEffect cleanup.
//
// Prerequisites: enable Realtime for the `rooms` table in the Supabase
// dashboard (Table Editor → rooms → Realtime toggle), and ensure row-level
// security allows SELECT for anon/authenticated as appropriate.
// onConfirm receives the server's copy when the first read finds the revision this
// device already has. The server adds serverResolvedAt to a result as it saves it,
// so the device that saved the result lacks it until then.
export function subscribeToRoom(room, onUpdate, onConfirm) {
  const roomId = room.id
  let revision = room._revision ?? -1
  let active = true
  // A previous round can arrive after the next screen mounts. Keep the
  // subscription and its reconnect read on the same revision timeline.
  function deliver(next) {
    if (!active || !Number.isInteger(next?._revision) || next._revision <= revision) return
    revision = next._revision
    onUpdate(next)
  }
  const channel = listen(supabase
    .channel('room-' + roomId)
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'rooms', filter: `id=eq.${roomId}` },
      payload => deliver(payload.new?.data)
    ), async () => {
      if (!active) return
      const read = await sget('room:' + roomId)
      if (active && read?._revision === revision) onConfirm?.(read)
      else { markCatchUp(read); deliver(read) }
    })
  return () => {
    active = false
    supabase.removeChannel(channel)
  }
}

// Track a user's presence in a room. Every participant calls this — the host
// with role:'host', others with role:'player'.
//
// callbacks can be a plain function (legacy: onHostStatusChange) or an object:
//   { onHostStatusChange, onPresenceChange }
//   onHostStatusChange(bool)     — fires when host online/offline status changes
//   onPresenceChange(string[])   — fires on every sync with all present userIds
//
// Returns an unsubscribe function for useEffect cleanup.
//
// Prerequisite: Realtime must be enabled on the Supabase project. Presence
// channels are ephemeral WebSocket state — they do not touch the DB.
export function trackRoomPresence(roomId, userId, role, callbacks) {
  const { onHostStatusChange, onPresenceChange } =
    typeof callbacks === 'function'
      ? { onHostStatusChange: callbacks, onPresenceChange: null }
      : (callbacks || {})

  let lastKnownHost = null
  const channel = supabase
    .channel('presence-' + roomId, { config: { presence: { key: userId } } })
    .on('presence', { event: 'sync' }, () => {
      const state = channel.presenceState()
      const flat  = Object.values(state).flat()
      const hostOnline = flat.some(p => p.role === 'host')
      if (hostOnline !== lastKnownHost) {
        lastKnownHost = hostOnline
        onHostStatusChange?.(hostOnline)
      }
      // Report all currently-present userIds so callers can show connection dots
      onPresenceChange?.(flat.map(p => p.userId).filter(Boolean))
    })
    .subscribe(async (status) => {
      if (status === 'SUBSCRIBED') {
        await channel.track({ role, userId })
      }
    })
  return () => supabase.removeChannel(channel)
}

// ─── User accounts ───────────────────────────────────────────────────────────

const USER_PAGE_SIZE = 1000

// Returns { id, username, needs_reset } or null — does NOT return pin
export async function lookupUser(username) {
  // A * in the username still matches other players, and there can be more of them than one
  // reply holds. Read every match in a fixed order until this exact name turns up.
  for (let lastId = null; ;) {
    let q = supabase.from('users').select('id, username, needs_reset')
      .ilike('username', matching(username)).order('id', { ascending: true }).limit(USER_PAGE_SIZE)
    if (lastId !== null) q = q.gt('id', lastId)
    const { data, error } = await q
    if (error) throw error
    const found = data.find(user => user.username.toLowerCase() === username.toLowerCase())
    if (found || !data.length) return found ?? null
    // Without this a reply that ignores the cursor would be read forever.
    if (data.at(-1).id === lastId) throw new Error('Username lookup did not advance')
    lastId = data.at(-1).id
  }
}

// Admin: assign a new PIN through the authenticated admin action.
export async function adminResetUser(username, pin) {
  try {
    await callAdminAction('reset-user-pin', { username, pin })
  } catch (e) { console.error('adminResetUser error', e); throw e }
}

// Admin: list all users (no pins)
export async function listUsers() {
  try {
    const { data, error } = await supabase
      .from('users').select('id, username, needs_reset, is_super_host, created_at')
      .order('username', { ascending: true })
    if (error) { console.error('listUsers error', error); return [] }
    return data || []
  } catch (e) { console.error('listUsers exception', e); return [] }
}

// Paginated/searchable players directory (no pins)
export async function searchUsers({ query = '', sort = 'username', ascending = true, page = 0, pageSize = 20 } = {}) {
  try {
    let q = supabase.from('users')
      .select('id, username, favorite_combatant_name, created_at', { count: 'exact' })
    if (query.trim()) q = q.ilike('username', containing(query.trim()))
    const { data, error, count } = await inPages(q.order(sort, { ascending }), page, pageSize)
    if (error) { console.error('searchUsers error', error); return { items: [], total: 0 } }
    return { items: data || [], total: count || 0 }
  } catch (e) { console.error('searchUsers exception', e); return { items: [], total: 0 } }
}

// Full user profile row (no pin)
export async function getUserProfile(id) {
  try {
    const { data, error } = await supabase
      .from('users').select('id, username, favorite_combatant_id, favorite_combatant_name, created_at')
      .eq('id', id).maybeSingle()
    if (error) { console.error('getUserProfile error', error); return null }
    return data ?? null
  } catch (e) { console.error('getUserProfile exception', e); return null }
}

// Save favorite combatant on user profile
export async function setFavoriteCombatant(userId, combatantId, combatantName) {
  try {
    const { error } = await supabase.from('users')
      .update({ favorite_combatant_id: combatantId, favorite_combatant_name: combatantName, updated_at: new Date().toISOString() })
      .eq('id', userId)
    if (error) console.error('setFavoriteCombatant error', error)
  } catch (e) { console.error('setFavoriteCombatant exception', e) }
}

// Admin: grant or revoke Super Host role through the authenticated admin action.
export async function adminSetSuperHost(userId, isSuperHost) {
  try {
    await callAdminAction('set-super-host', { userId, isSuperHost })
  } catch (e) { console.error('adminSetSuperHost error', e); throw e }
}

// ─── Super Host ───────────────────────────────────────────────────────────────
// All functions below require the caller to be a Super Host (enforced at call
// sites by checking currentUser.is_super_host — no DB enforcement).

// Update tags on any published combatant, arena, or group.
// type: 'combatants' | 'arenas' | 'groups'
export async function superHostSetEntityTags(type, id, tags) {
  try {
    const { error } = type === 'arenas'
      ? await supabase.rpc('eights_superhost_arena_metadata', { p_id: id, p_tags: tags })
      : type === 'combatants'
        ? await supabase.rpc('eights_superhost_combatant_action', { p_id: id, p_action: 'tags', p_tags: tags })
        : await supabase.from(type).update({ tags, updated_at: new Date().toISOString() }).eq('id', id)
    if (error) throw error
    bustCache('all_distinct_tags'); bustCache('published_groups')
  } catch (error) {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('eights:room-save-failed'))
    throw error
  }
}

// Update arena pool membership. pools: string[] of 'standard' | 'wacky' | 'league'
export async function superHostSetArenaPools(arenaId, pools) {
  try {
    const { error } = await supabase.rpc('eights_superhost_arena_metadata', { p_id: arenaId, p_pools: pools })
    if (error) throw error
  } catch (error) {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('eights:room-save-failed'))
    throw error
  }
}

// Induct a combatant into the Hall of Fame.
export async function superHostInductHoF(combatantId, _inductedBy, note = '') {
  try {
    const { error } = await supabase.rpc('eights_superhost_combatant_action', { p_id: combatantId, p_action: 'induct', p_note: note })
    if (error) console.error('superHostInductHoF error', error)
    return !error
  } catch (e) { console.error('superHostInductHoF exception', e); return false }
}

// Remove a combatant from the Hall of Fame. Preserves induction record.
export async function superHostRemoveHoF(combatantId, _removedBy) {
  try {
    const { error } = await supabase.rpc('eights_superhost_combatant_action', { p_id: combatantId, p_action: 'remove' })
    if (error) console.error('superHostRemoveHoF error', error)
    return !error
  } catch (e) { console.error('superHostRemoveHoF exception', e); return false }
}

// Update the induction note only — does not alter inducted_at, inducted_by, or hall_of_fame status.
export async function superHostEditHofNote(combatantId, note) {
  try {
    const { error } = await supabase.rpc('eights_superhost_combatant_action', { p_id: combatantId, p_action: 'note', p_note: note })
    if (error) console.error('superHostEditHofNote error', error)
    return !error
  } catch (e) { console.error('superHostEditHofNote exception', e); return false }
}

// All currently inducted Hall of Fame combatants, sorted by inducted_at desc.
export async function listHofCombatants() {
  try {
    const { data, error } = await supabase.from('combatants')
      .select('id, name, bio, owner_name, wins, losses, draws, reactions_heart, reactions_angry, reactions_cry, lineage, tags, inducted_at, inducted_by, induction_note')
      .eq('status', 'published')
      .eq('hall_of_fame', true)
      .order('inducted_at', { ascending: false })
    if (error) { console.error('listHofCombatants error', error); return [] }
    return data || []
  } catch (e) { console.error('listHofCombatants exception', e); return [] }
}

// Paginated combatants by owner, published only
export async function getPlayerCombatants({ ownerId, query = '', sort = 'wins', ascending = false, page = 0, pageSize = 20 } = {}) {
  try {
    let q = supabase.from('combatants')
      .select('id, name, bio, wins, losses, reactions_heart, reactions_angry, reactions_cry', { count: 'exact' })
      .eq('owner_id', ownerId).eq('status', 'published')
    if (query.trim()) q = q.ilike('name', containing(query.trim()))
    const { data, error, count } = await inPages(q.order(sort, { ascending }), page, pageSize)
    if (error) { console.error('getPlayerCombatants error', error); return { items: [], total: 0 } }
    return { items: data || [], total: count || 0 }
  } catch (e) { console.error('getPlayerCombatants exception', e); return { items: [], total: 0 } }
}

// Every bracket with a published championship. Anything else gives no credit yet.
export async function getPublishedBrackets() {
  try {
    const data = await fetchAllRoomRows('id, data', q => q
      .eq('data->>mode', 'brackets').eq('data->>phase', 'ended').eq('data->>endedReason', 'published'))
    return data.map(row => row.data).filter(room => !room.devMode)
  } catch (error) { console.error('getPublishedBrackets error', error); return [] }
}

// A global combatant's head-to-head records (most matchups first) and its story, from one read of every room.
// Returns null when the read fails, which is not the same as having no history.
export async function getCombatantRecord(combatantId) {
  try {
    const rooms = (await fetchAllRoomRows('id, data')).map(row => row.data)
    return { rivalries: computeCombatantRivalries(rooms, combatantId), story: computeCombatantStory(rooms, combatantId) }
  } catch (e) { console.error('getCombatantRecord exception', e); return null }
}

export async function getCombatantRoundHistory(combatantId) {
  return (await getCombatantRecord(combatantId))?.rivalries ?? []
}

// Aggregate stats for a player from all rooms they participated in.
// NOTE: Full table scan — fine for hundreds of rooms, revisit if rooms table exceeds ~10k rows.
export async function getPlayerRoomStats(playerId) {
  try {
    const data = await fetchAllRoomRows('id, data')
    const rooms = data.map(row => row.data)
    const { games, wins, losses, draws, trapsSet, trapsTriggered } = classicPlayerCareer(rooms, playerId)
    const { playerBracketCareer } = await import('./bracketRules.js')
    const brackets = playerBracketCareer(rooms, playerId)
    return {
      games: games + brackets.entered, wins: wins + brackets.wins, losses: losses + brackets.losses, draws: draws + brackets.draws,
      classic: { games, wins, losses, draws }, brackets, trapsSet, trapsTriggered,
    }
  } catch (e) { console.error('getPlayerRoomStats exception', e); return null }
}

// ─── Global combatants (The Cast) ────────────────────────────────────────────

// Create or update name/bio only — never clobbers stats
export async function upsertGlobalCombatant({ id, name, bio, ownerId, ownerName }) {
  try {
    const { data, error } = await supabase.rpc('eights_upsert_own_draft_combatant', {
      p_id: id, p_name: name, p_bio: bio || '', p_owner_id: ownerId, p_owner_name: ownerName || '',
    })
    if (error) throw error
    return data
  } catch (error) {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('eights:room-save-failed'))
    throw error
  }
}

export const STALE_COMBATANT = 'This combatant changed since you opened it. Copy your words, then open it again.'

// Full update (for bio edits + bio_history from GlobalCombatantDetail).
// `version` is the text_version the edit started from. If the text has changed since,
// nothing is saved and the error carries the code 'stale'.
export async function updateGlobalCombatant(id, updates, version) {
  try {
    const { data, error } = await supabase.from('combatants').update({ ...updates, updated_at: new Date().toISOString() })
      .eq('id', id).eq('text_version', version).select('id')
    if (error) throw error
    if (!data?.length) {
      const now = await getCombatant(id)
      if (now && now.text_version !== version) throw Object.assign(new Error(STALE_COMBATANT), { code: 'stale' })
      throw new Error('Combatant could not be saved')
    }
  } catch (error) {
    if (error.code === 'stale') throw error
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('eights:room-save-failed'))
    throw error
  }
}

// null means no such combatant or, without throwOnError, that it could not be read.
export async function getCombatant(id, { throwOnError = false } = {}) {
  try {
    const { data, error } = await supabase.from('combatants').select('*').eq('id', id).maybeSingle()
    if (error) throw error
    return data ?? null
  } catch (e) {
    if (throwOnError) throw e
    console.error('getCombatant error', e)
    return null
  }
}

// Name search for DraftScreen autocomplete — only published (game-complete) fighters
export async function searchCombatants(query, limit = 8) {
  try {
    const { data, error } = await supabase
      .from('combatants').select('id, name, bio, wins, losses, owner_name')
      .ilike('name', containing(query))
      .eq('status', 'published')
      .order('wins', { ascending: false })
      .limit(limit)
    if (error) { console.error('searchCombatants error', error); return [] }
    return data || []
  } catch (e) { console.error('searchCombatants exception', e); return [] }
}

// Player's recent fighters — shown on autocomplete focus, published only
export async function getPlayerRecentCombatants(ownerId, limit = 8) {
  try {
    const { data, error } = await supabase
      .from('combatants').select('id, name, bio, wins, losses, owner_name')
      .eq('owner_id', ownerId)
      .eq('status', 'published')
      .order('updated_at', { ascending: false })
      .limit(limit)
    if (error) { console.error('getPlayerRecentCombatants error', error); return [] }
    return data || []
  } catch (e) { console.error('getPlayerRecentCombatants exception', e); return [] }
}

// Made in The Workshop, or written for a bracket draft.
const STASH_SOURCES = ['created', 'bracket']

// Player's stashed Workshop combatants — shown only to the owner in their own draft autocomplete.
// Classic picks and evolved forms (source 'game') also wait as 'stashed' until their game
// completes, so they are left out. The picker filters this list itself and needs all of it.
export async function getPlayerStashedCombatants(ownerId) {
  try {
    const { data, error } = await supabase
      .from('combatants').select('id, name, bio, wins, losses, owner_name')
      .eq('owner_id', ownerId)
      .eq('status', 'stashed')
      .in('source', STASH_SOURCES)
      .order('updated_at', { ascending: false })
    if (error) { console.error('getPlayerStashedCombatants error', error); return [] }
    return data || []
  } catch (e) { console.error('getPlayerStashedCombatants exception', e); return [] }
}

// ─── Lineage / variant combatants ────────────────────────────────────────────

// Insert a new variant combatant. lineage = { rootId, parentId, generation, bornFrom }.
// bornFrom is required — it's the lineage link that powers buildChainEvolutionStory.
// Status starts 'stashed' — same lifecycle as any new combatant.
export async function createVariantCombatant({ id, name, bio, ownerId, ownerName, lineage }) {
  try {
    const { error } = await supabase.from('combatants').insert({
      id, name, bio: bio || '', owner_id: ownerId, owner_name: ownerName,
      lineage, status: 'stashed', updated_at: new Date().toISOString(),
    })
    if (error) throw error
  } catch (error) {
    console.error('createVariantCombatant error', error)
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('eights:room-save-failed'))
    throw error
  }
}

// Returns the full lineage tree for a character: root + all variants, oldest first.
// Includes stashed — lineage display shouldn't hide in-progress forms. Leaves out forms whose round was undone.
export async function getLineageTree(rootId) {
  try {
    const { data, error } = await supabase
      .from('combatants')
      .select('id, name, bio, wins, losses, reactions_heart, reactions_angry, reactions_cry, lineage, owner_id, owner_name, status')
      .or(`id.eq.${rootId},lineage->>rootId.eq.${rootId}`)
      .order('created_at', { ascending: true })
    if (error) { console.error('getLineageTree error', error); return [] }
    return await leaveOutUndone(data || [])
  } catch (e) { console.error('getLineageTree exception', e); return [] }
}

// Undoing a round keeps the form it made as a stashed record. Only the game can tell it from a form in play.
async function leaveOutUndone(tree) {
  const codes = [...new Set(tree.filter(c => c.status === 'stashed').map(c => c.lineage?.bornFrom?.gameCode).filter(Boolean))]
  if (!codes.length) return tree
  const { data, error } = await supabase.from('rooms').select('id, rounds:data->rounds').in('id', codes)
  if (error) { console.error('getLineageTree rooms error', error); return tree }
  return withoutUndoneForms(tree, data || [])
}

// All published combatants owned by a player — base version for autocomplete.
// Heritage-chain filtering (buildActiveFormMap) is applied in DraftScreen (Tier 3).
export async function getEligibleCombatants(ownerId) {
  try {
    const { data, error } = await supabase
      .from('combatants')
      .select('id, name, bio, wins, losses, lineage, owner_name')
      .eq('owner_id', ownerId)
      .eq('status', 'published')
      .order('updated_at', { ascending: false })
    if (error) { console.error('getEligibleCombatants error', error); return [] }
    return data || []
  } catch (e) { console.error('getEligibleCombatants exception', e); return [] }
}

// Returns true if another combatant already has this name. Case-insensitive.
// Used to enforce the novel-entry constraint on evolutions and merges in this room.
export async function checkCombatantNameExists(name, room) {
  // Check all combatants, not just published — an unpublished name in a running game
  // must not be reused as an evolution target (both would publish with the same name).
  try {
    const { data, error } = await supabase
      .from('combatants')
      .select('id, name, status, lineage')
      .ilike('name', name.trim())
    if (error) { console.error('checkCombatantNameExists error', error); return false }
    return isNameTaken(name, data, room)
  } catch (e) { console.error('checkCombatantNameExists exception', e); return false }
}

// Fetch a specific set of combatants by id — used to resolve variant data for
// heritage-game substitutions without relying on room.combatants snapshots.
export async function getCombatantsByIds(ids) {
  if (!ids.length) return []
  try {
    const { data, error } = await supabase
      .from('combatants').select('id, name, bio, wins, losses, owner_id, owner_name')
      .in('id', ids)
    if (error) { console.error('getCombatantsByIds error', error); return [] }
    return data || []
  } catch (e) { console.error('getCombatantsByIds exception', e); return [] }
}

// Walks the heritage chain from startRoomId, returning all rooms oldest-first.
// Used in DraftScreen to build the active-form substitution map for heritage games.
//
// Fast path: if the start room has a seriesId, fetches all series rooms in one
// query and sorts by seriesIndex. Falls back to sequential prevRoomId walking
// for legacy rooms created before seriesId was introduced.
export async function getHeritageChain(startRoomId) {
  const startRoom = await sget('room:' + startRoomId)
  if (!startRoom) return []

  if (startRoom.seriesId) {
    try {
      const { data, error } = await supabase
        .from('rooms')
        .select('data')
        .filter('data->>seriesId', 'eq', startRoom.seriesId)
      if (!error && data?.length) {
        return data
          .map(r => r.data)
          .filter(Boolean)
          .sort((a, b) => (a.seriesIndex || 0) - (b.seriesIndex || 0))
      }
    } catch { /* fall through to sequential walk */ }
  }

  // Legacy fallback: walk prevRoomId chain sequentially.
  const rooms = [startRoom]
  let currentId = startRoom.prevRoomId
  while (currentId) {
    const room = await sget('room:' + currentId)
    if (!room) break
    rooms.unshift(room)
    currentId = room.prevRoomId || null
  }
  return rooms
}

// ─── Room invitations ─────────────────────────────────────────────────────────

// Send an invitation from host to a registered user. Returns the new invitation id or null.
export async function createRoomInvitation(roomId, inviteeId, inviteeName, invitedBy) {
  try {
    const { data, error } = await supabase
      .from('room_invitations')
      .insert({ room_id: roomId, invitee_id: inviteeId, invitee_name: inviteeName, invited_by: invitedBy })
      .select('id')
      .single()
    if (error) { console.error('createRoomInvitation error', error); return null }
    return data?.id ?? null
  } catch (e) { console.error('createRoomInvitation exception', e); return null }
}

// Cancel a pending invitation (host action). Hard delete — no record needed.
export async function deleteRoomInvitation(invitationId) {
  try {
    const { error } = await supabase.from('room_invitations').delete().eq('id', invitationId)
    if (error) console.error('deleteRoomInvitation error', error)
    return !error
  } catch (e) { console.error('deleteRoomInvitation exception', e); return false }
}

// Update invitation status — 'accepted' or 'declined'.
export async function updateRoomInvitationStatus(invitationId, status) {
  try {
    const { error } = await supabase.from('room_invitations').update({ status }).eq('id', invitationId)
    if (error) console.error('updateRoomInvitationStatus error', error)
    return !error
  } catch (e) { console.error('updateRoomInvitationStatus exception', e); return false }
}

// One invitation's status, or null when the host has canceled it. Rejects when it could not be read.
export async function getInvitationStatus(invitationId) {
  const { data, error } = await supabase.from('room_invitations').select('status').eq('id', invitationId).maybeSingle()
  if (error) throw error
  return data?.status ?? null
}

// A player who sits down has answered every invitation to that room, whichever way they came in.
// Left open, the invitation would come back if they were removed.
export async function settleRoomInvitations(roomId, playerId) {
  try {
    const { error } = await supabase.from('room_invitations').update({ status: 'accepted' })
      .eq('room_id', roomId).eq('invitee_id', playerId).eq('status', 'pending')
    if (error) console.error('settleRoomInvitations error', error)
  } catch (e) { console.error('settleRoomInvitations exception', e) }
}

// Pending invitations for a room — for the host's lobby view. Null when they could not be read.
export async function getRoomInvitations(roomId) {
  try {
    const { data, error } = await supabase
      .from('room_invitations')
      .select('id, invitee_id, invitee_name, invited_at')
      .eq('room_id', roomId)
      .eq('status', 'pending')
      .order('invited_at', { ascending: true })
    if (error) { console.error('getRoomInvitations error', error); return null }
    return data || []
  } catch (e) { console.error('getRoomInvitations exception', e); return null }
}

// Pending invitations for a player — drives the "Invited" entries in My Open Lobbies.
export async function getPendingInvitationsForPlayer(playerId) {
  try {
    const { data, error } = await supabase
      .from('room_invitations')
      .select('id, room_id, invitee_name, invited_by, invited_at')
      .eq('invitee_id', playerId)
      .eq('status', 'pending')
      .order('invited_at', { ascending: false })
    if (error) { console.error('getPendingInvitationsForPlayer error', error); return [] }
    return data || []
  } catch (e) { console.error('getPendingInvitationsForPlayer exception', e); return [] }
}

// ─── Admin action dispatcher ─────────────────────────────────────────────────
//
// Routes admin write operations through the admin-action Edge Function, which
// verifies the session token and executes with the service role key (bypasses
// RLS, enabling deletes that the anon key cannot perform).
//
// The session token is read from sessionStorage on every call so it's always
// current without needing an explicit setter.

async function callAdminAction(action, params) {
  const token = sessionStorage.getItem('adminSession')
  if (!token) throw new Error('No admin session.')
  const { data, error } = await supabase.functions.invoke('admin-action', {
    body: { action, token, params },
  })
  if (error) throw new Error(error.message)
  return data
}

// ─── Admin combatant operations ──────────────────────────────────────────────

// Search all combatants including stashed — admin only
export async function adminSearchAllCombatants(query = '') {
  try {
    let q = supabase.from('combatants')
      .select('id, name, bio, wins, losses, reactions_heart, reactions_angry, reactions_cry, owner_id, owner_name, status')
      .order('updated_at', { ascending: false })
      .limit(50)
    if (query.trim()) q = q.ilike('name', containing(query.trim()))
    const { data, error } = await q
    if (error) { console.error('adminSearchAllCombatants error', error); return [] }
    return data || []
  } catch (e) { console.error('adminSearchAllCombatants exception', e); return [] }
}

export async function adminDeleteCombatant(id) {
  try {
    await callAdminAction('delete-combatant', { id })
  } catch (e) { console.error('adminDeleteCombatant error', e) }
}

export async function adminRemovePortrait(id) {
  await callAdminAction('remove-portrait', { id })
}

export async function adminUpdateCombatant(id, updates) {
  await callAdminAction('update-combatant', { id, updates })
}

// A partial read would turn unseen games into apparent losses of history.
async function readStatsRows(table, columns) {
  const rows = []
  let total
  do {
    const { data, count, error } = await supabase.from(table).select(columns, { count: 'exact' })
      .order('id').range(rows.length, rows.length + 199)
    if (error) throw error
    if (count == null || (total != null && count !== total) || (!data.length && count)) {
      throw new Error('History changed during the scan. Check again.')
    }
    total = count
    rows.push(...data)
  } while (rows.length < total)
  return rows
}

export async function adminStatsSource() {
  const [games, combatants] = await Promise.all([
    readStatsRows('rooms', 'data'),
    readStatsRows('combatants', 'id,name,wins,losses,draws,reactions_heart,reactions_angry,reactions_cry'),
  ])
  return { rooms: games.map(row => row.data), combatants }
}

export async function adminSetCombatantStats({ id, diffs }) {
  await callAdminAction('set-combatant-stats', { id, diffs })
}

// ─── Admin user operations ────────────────────────────────────────────────────

// Transfer all room references from dropId → keepId, then delete the drop user.
// Relies on applyMergeToRoom (pure) from adminLogic.js for the room transforms.
// The database rebuilds each room from its own locked row and only checks these copies are
// current. They stay complete because a database without that migration still saves them.
export async function adminMergeUsers(keepId, dropId, rooms, applyMergeToRoomFn) {
  const affected = rooms.filter(r => (r.players || []).some(p => p.id === dropId))
  const roomUpdates = affected.map(room => ({
    id: room.id,
    data: applyMergeToRoomFn(room, dropId, keepId),
  }))
  await callAdminAction('merge-users', { roomUpdates, dropUserId: dropId, keepId })
}

// Fetch all combatants (stashed or published) belonging to a specific owner_id.
// Used by the admin guest re-attribution tool to preview what will be moved.
export async function getCombatantsByOwnerId(ownerId) {
  try {
    const { data, error } = await supabase
      .from('combatants').select('id, name, status').eq('owner_id', ownerId)
    if (error) { console.error('getCombatantsByOwnerId error', error); return [] }
    return data || []
  } catch (e) { console.error('getCombatantsByOwnerId exception', e); return [] }
}

// Re-attribute all history from a guest ID to a registered user account.
// Parallel to adminMergeUsers but the source is a raw guest ID (no user row to delete).
export async function guestHistoryRooms(guestId) {
  const { data, error, count } = await supabase.from('rooms').select('id,revision', { count: 'exact' })
    .contains('data', { players: [{ id: guestId }] })
  if (error) throw error
  if (data.length !== count) throw new Error('The room preview is incomplete. No changes were made.')
  return data
}

// The database rebuilds the history from locked room rows.
export async function adminLinkGuestToUser(guestId, userId, ownerName, rooms) {
  const roomUpdates = rooms.map(room => ({
    id: room.id,
    data: { id: room.id, _revision: room.revision },
  }))
  await callAdminAction('link-guest', { roomUpdates, guestId, userId, ownerName })
}

// The admin backup: every room, combatant and player. The server reads every row, including
// creations a bracket keeps hidden from players, past the API's row cap. A failure throws: a
// partial backup must never look complete.
export async function adminExportData() {
  const { rooms, combatants, users } = await callAdminAction('export', {}) ?? {}
  if (![rooms, combatants, users].every(Array.isArray)) throw new Error('The server sent an incomplete backup.')
  return { rooms, combatants, users }
}

// Paginated Cast list — published only.
// baseOnly: when true, excludes variants (lineage IS NULL) so pagination is accurate
// for the "characters" view in ArchiveScreen.
// tag: when set, filters to combatants whose tags array contains this exact tag.
export async function listCombatants({ sort = 'wins', ascending = false, page = 0, pageSize = 20, baseOnly = false, tag = null } = {}) {
  try {
    let q = supabase.from('combatants').select('*', { count: 'exact' }).eq('status', 'published')
    if (baseOnly) q = q.is('lineage', null)
    if (tag)      q = q.contains('tags', [tag])
    const { data, error, count } = await inPages(q.order(sort, { ascending }), page, pageSize)
    if (error) { console.error('listCombatants error', error); return { items: [], total: 0 } }
    return { items: data || [], total: count || 0 }
  } catch (e) { console.error('listCombatants exception', e); return { items: [], total: 0 } }
}

// Full-field name/bio search across published combatants — used by ArchiveScreen.
// baseOnly: same as listCombatants — filters variants server-side for accurate pagination.
// tag: when set, additionally filters to combatants carrying this tag.
export async function searchCast(query, { sort = 'wins', ascending = false, page = 0, pageSize = 20, baseOnly = false, tag = null } = {}) {
  try {
    let q = supabase.from('combatants').select('*', { count: 'exact' })
      .eq('status', 'published')
      .or(anyContaining(['name', 'bio', 'owner_name'], query))
    if (baseOnly) q = q.is('lineage', null)
    if (tag)      q = q.contains('tags', [tag])
    const { data, error, count } = await inPages(q.order(sort, { ascending }), page, pageSize)
    if (error) { console.error('searchCast error', error); return { items: [], total: 0 } }
    return { items: data || [], total: count || 0 }
  } catch (e) { console.error('searchCast exception', e); return { items: [], total: 0 } }
}

// Tag autocomplete — returns distinct tags from published combatants matching the prefix.
// Backed by the get_tag_suggestions SQL function (migration 20260416).
export async function getTagSuggestions(prefix = '') {
  try {
    const { data, error } = await supabase.rpc('get_tag_suggestions', { prefix, limit_n: 10 })
    if (error) { console.error('getTagSuggestions error', error); return [] }
    return data || []
  } catch (e) { console.error('getTagSuggestions exception', e); return [] }
}

// Merge one tag into another across all combatants.
// Replaces old_tag with new_tag on every row that carries it.
// If a row already has new_tag, old_tag is simply removed to avoid duplicates.
// Returns the count of affected rows (0 on error).
// Backed by the merge_tags SQL function (migration 20260416).
export async function mergeTagsGlobal(oldTag, newTag) {
  try {
    const { data, error } = await supabase.rpc('merge_tags', { old_tag: oldTag, new_tag: newTag })
    if (error) { console.error('mergeTagsGlobal error', error); return 0 }
    bustCache('all_distinct_tags')
    return data || 0
  } catch (e) { console.error('mergeTagsGlobal exception', e); return 0 }
}

export async function adminMergeTagsGlobal(oldTag, newTag) {
  const result = await callAdminAction('merge-tags', { oldTag, newTag })
  bustCache('all_distinct_tags'); bustCache('published_groups')
  return result.count
}

// Past games for a player — used on the profile screen to show game history.
// Returns a summarized record per room rather than the full blob.
// NOTE: Full table scan — see getPlayerRoomStats note for scale caveat.
export async function getPlayerRooms(playerId) {
  try {
    const data = await fetchAllRoomRows('id, data')
    return data
      .map(row => row.data)
      .filter(r =>
        r && !r.devMode &&
        (r.rounds || []).some(rd => rd.winner || rd.draw) &&
        (!isBracket(r) || r.phase === 'ended') &&
        (r.players || []).some(p => p.id === playerId && !p.isBot)
      )
      .map(r => {
        const myCombatants  = r.combatants?.[playerId] || []
        const roundWins     = myCombatants.reduce((n, c) => n + (c.wins   || 0), 0)
        const roundLosses   = myCombatants.reduce((n, c) => n + (c.losses || 0), 0)
        const otherPlayers  = (r.players || []).filter(p => p.id !== playerId && !p.isBot).map(p => p.name)
        // The table made a bracket together, so it reads as a story instead of a score.
        if (isBracket(r)) return { id: r.id, code: r.code, createdAt: r.createdAt, otherPlayers, headline: bracketHeadline(r) }
        return {
          id: r.id, code: r.code, createdAt: r.createdAt,
          seriesId: r.seriesId || null, seriesIndex: r.seriesIndex || null,
          otherPlayers, roundWins, roundLosses,
        }
      })
      .sort((a, b) => b.createdAt - a.createdAt)
  } catch (e) { console.error('getPlayerRooms exception', e); return [] }
}

// ─── Workshop operations ──────────────────────────────────────────────────────
// Workshop combatants have a source in STASH_SOURCES. Visibility is enforced at the
// query layer: stashed rows are only fetched when querying with the owner's userId.
// (See auth note in backlog.md — RLS policies can't use auth.uid() with PIN auth.)

// ─── Group helpers (used by Create-a-Combatant group picker) ─────────────────

// Fetch all groups available to a user for the group picker:
// their own groups (any status) plus any published groups not already included.
// Returns array of { id, name, owner_id }.
export async function getGroupsForPicker(ownerId) {
  try {
    const { data, error } = await supabase
      .from('groups')
      .select('id, name, owner_id, status')
      .or(`owner_id.eq.${ownerId},status.eq.published`)
      .order('name', { ascending: true })
    if (error) { console.error('getGroupsForPicker error', error); return [] }
    // Dedupe by id (owner's stashed groups may also be published)
    const seen = new Set()
    return (data || []).filter(g => { if (seen.has(g.id)) return false; seen.add(g.id); return true })
  } catch (e) { console.error('getGroupsForPicker exception', e); return [] }
}

// Fetch group_ids for a combatant, for an editor that will replace the whole set.
// null means the read failed. An empty list means the combatant has no groups.
export async function getCombatantGroupIds(combatantId) {
  try {
    const { data, error } = await supabase
      .from('combatant_groups')
      .select('group_id')
      .eq('combatant_id', combatantId)
    if (error) { console.error('getCombatantGroupIds error', error); return null }
    return (data || []).map(r => r.group_id)
  } catch (e) { console.error('getCombatantGroupIds exception', e); return null }
}

// Replace all group memberships for a combatant.
// Deletes existing rows, then inserts the new set. addedBy is the userId.
export async function setCombatantGroups(combatantId, groupIds) {
  try {
    const { error } = await supabase.rpc('eights_replace_combatant_groups', { p_combatant_id: combatantId, p_group_ids: groupIds })
    if (error) console.error('setCombatantGroups error', error)
    bustCache('published_groups')
    return !error
  } catch (e) { console.error('setCombatantGroups exception', e); return false }
}

// Fetch published group memberships for multiple combatants at once.
// Returns { [combatantId]: [{ id, name }] } — only published groups are included.
// Stashed groups owned by others are invisible; only published groups appear here.
export async function getGroupsForCombatants(combatantIds) {
  if (!combatantIds?.length) return {}
  try {
    const { data: memberships, error: mErr } = await supabase
      .from('combatant_groups')
      .select('combatant_id, group_id')
      .in('combatant_id', combatantIds)
    if (mErr) { console.error('getGroupsForCombatants memberships error', mErr); return {} }
    const groupIds = [...new Set((memberships || []).map(m => m.group_id))]
    if (!groupIds.length) return {}
    const { data: groups, error: gErr } = await supabase
      .from('groups')
      .select('id, name')
      .in('id', groupIds)
      .eq('status', 'published')
    if (gErr) { console.error('getGroupsForCombatants groups error', gErr); return {} }
    const groupMap = Object.fromEntries((groups || []).map(g => [g.id, g]))
    const result = {}
    for (const m of memberships || []) {
      if (!groupMap[m.group_id]) continue
      if (!result[m.combatant_id]) result[m.combatant_id] = []
      result[m.combatant_id].push(groupMap[m.group_id])
    }
    return result
  } catch (e) { console.error('getGroupsForCombatants exception', e); return {} }
}

// ─── Group Workshop operations ────────────────────────────────────────────────

export async function createWorkshopGroup({ id, name, description, tags = [], ownerId, ownerName, status = 'stashed' }) {
  try {
    const { error } = await supabase.from('groups').insert({
      id, name, description: description || '', tags,
      owner_id: ownerId, owner_name: ownerName,
      status, updated_at: new Date().toISOString(),
    })
    if (error) console.error('createWorkshopGroup error', error)
    return !error
  } catch (e) { console.error('createWorkshopGroup exception', e); return false }
}

// Fetch all groups for a Workshop owner — stashed and published — with member_count.
export async function getWorkshopGroups(ownerId) {
  try {
    const { data, error } = await supabase
      .from('groups')
      .select('id, name, description, tags, status, owner_id, owner_name, created_at, updated_at')
      .eq('owner_id', ownerId)
      .order('updated_at', { ascending: false })
    if (error) { console.error('getWorkshopGroups error', error); return [] }
    const rows = data || []
    if (!rows.length) return rows
    const ids = rows.map(g => g.id)
    const { data: memberships } = await supabase.from('combatant_groups').select('group_id').in('group_id', ids)
    const countMap = {}
    for (const m of (memberships || [])) countMap[m.group_id] = (countMap[m.group_id] || 0) + 1
    return rows.map(g => ({ ...g, member_count: countMap[g.id] || 0 }))
  } catch (e) { console.error('getWorkshopGroups exception', e); return [] }
}

export async function updateWorkshopGroup(id, { name, description, tags }) {
  try {
    const { error } = await supabase.from('groups').update({
      name, description: description || '', tags,
      updated_at: new Date().toISOString(),
    }).eq('id', id)
    if (error) console.error('updateWorkshopGroup error', error)
    bustCache('published_groups')
    return !error
  } catch (e) { console.error('updateWorkshopGroup exception', e); return false }
}

export async function setWorkshopGroupStatus(id, status) {
  try {
    const { error } = await supabase.from('groups')
      .update({ status, updated_at: new Date().toISOString() }).eq('id', id)
    if (error) console.error('setWorkshopGroupStatus error', error)
    bustCache('published_groups')
    return !error
  } catch (e) { console.error('setWorkshopGroupStatus exception', e); return false }
}

// Only valid for stashed groups. Removes combatant_groups rows for this group first.
export async function deleteWorkshopGroup(id) {
  try {
    const { data, error } = await supabase.rpc('eights_delete_stashed_group', { p_id: id })
    if (error) console.error('deleteWorkshopGroup error', error)
    bustCache('published_groups')
    return !error && data === true
  } catch (e) { console.error('deleteWorkshopGroup exception', e); return false }
}

// Replace all combatant memberships for a group (from the group side).
// Mirrors setCombatantGroups but keyed on group_id instead of combatant_id.
export async function setGroupCombatants(groupId, combatantIds) {
  try {
    const { error } = await supabase.rpc('eights_replace_group_combatants', { p_group_id: groupId, p_combatant_ids: combatantIds })
    if (error) console.error('setGroupCombatants error', error)
    bustCache('published_groups')
    return !error
  } catch (e) { console.error('setGroupCombatants exception', e); return false }
}

// Fetch combatant IDs belonging to a group, for an editor that will replace the whole set.
// null means the read failed. An empty list means the group has no members.
export async function getGroupCombatantIds(groupId) {
  try {
    const { data, error } = await supabase
      .from('combatant_groups')
      .select('combatant_id')
      .eq('group_id', groupId)
    if (error) { console.error('getGroupCombatantIds error', error); return null }
    return (data || []).map(r => r.combatant_id)
  } catch (e) { console.error('getGroupCombatantIds exception', e); return null }
}

// Returns combatants available to add to a group: the owner's own combatants (any status)
// plus all published combatants from any owner. Deduped and sorted by name.
export async function getCombatantPickerOptions(ownerId) {
  try {
    const { data, error } = await supabase
      .from('combatants')
      .select('id, name, bio, status, owner_id')
      .or(`owner_id.eq.${ownerId},status.eq.published`)
      .order('name', { ascending: true })
    if (error) { console.error('getCombatantPickerOptions error', error); return [] }
    const seen = new Set()
    return (data || []).filter(c => { if (seen.has(c.id)) return false; seen.add(c.id); return true })
  } catch (e) { console.error('getCombatantPickerOptions exception', e); return [] }
}

// Create a new combatant from The Workshop.
// Status defaults to 'stashed' unless the caller explicitly passes 'published'.
// Safe to repeat with the same ID. An earlier try may have been saved although its
// reply was lost, so it is brought up to date and never created twice.
export async function createWorkshopCombatant({ id, name, bio, ownerId, tags = [], groupIds = [], status = 'stashed' }) {
  try {
    const { error } = await supabase.rpc('eights_save_workshop_combatant', {
      p_id: id, p_name: name, p_bio: bio || '', p_tags: tags, p_group_ids: groupIds,
      p_create: true, p_status: status, p_bio_history: [],
    })
    if (!error) return true
    const saved = await getCombatant(id)
    if (saved?.owner_id !== ownerId) { console.error('createWorkshopCombatant error', error); return false }
    const isRenamed = saved.name !== name || (saved.bio || '') !== (bio || '')
    const { error: updateError } = await supabase.rpc('eights_save_workshop_combatant', {
      p_id: id, p_name: name, p_bio: bio || '', p_tags: tags, p_group_ids: groupIds, p_create: false, p_status: 'stashed',
      p_expected_version: saved.text_version,
      p_bio_history: [...(saved.bio_history || []), ...(isRenamed
        ? [{ name: saved.name, bio: saved.bio || '', updatedAt: new Date().toISOString(), updatedBy: saved.owner_name }] : [])],
    })
    if (updateError) { console.error('createWorkshopCombatant error', updateError); return false }
    return saved.status === status || setWorkshopCombatantStatus(id, status)
  } catch (e) { console.error('createWorkshopCombatant exception', e); return false }
}

// Stash a set of combatants into a player's Workshop after a kick.
// The combatants already exist in global_combatants (upserted on draft submit);
// we flip source to 'created' and status to 'stashed' so they appear in the Workshop.
export async function stashKickedCombatants(combatants) {
  if (!combatants?.length) return
  try {
    const rows = combatants.map(c => ({
      id: c.id,
      name: c.name,
      bio: c.bio || '',
      owner_id: c.ownerId || '',
      owner_name: c.ownerName || '',
      source: 'created',
      status: 'stashed',
      updated_at: new Date().toISOString(),
    }))
    const { error } = await supabase.from('combatants').upsert(rows, { onConflict: 'id', ignoreDuplicates: false })
    if (error) console.error('stashKickedCombatants error', error)
  } catch (e) { console.error('stashKickedCombatants exception', e) }
}

// Fetch all combatants for a Workshop owner — stashed and published.
// Scope the Workshop list to its owner; the current read policy is public.
export async function getWorkshopCombatants(ownerId) {
  try {
    const { data, error } = await supabase
      .from('combatants')
      .select('id, name, bio, bio_history, text_version, tags, wins, losses, draws, status, source, lineage, created_at, updated_at')
      .eq('owner_id', ownerId)
      .in('source', STASH_SOURCES)
      .order('updated_at', { ascending: false })
    if (error) { console.error('getWorkshopCombatants error', error); return [] }
    return data || []
  } catch (e) { console.error('getWorkshopCombatants exception', e); return [] }
}

// Update a Workshop combatant's name, bio, and tags.
// Appends the previous bio to bio_history before saving the new one.
// bioHistoryEntry: { name, bio, updatedAt, updatedBy } — the snapshot before this edit.
// version: the text_version this edit started from. Resolves to { ok, isStale }.
export async function updateWorkshopCombatant(id, { name, bio, tags, groupIds }, bioHistoryEntry, prevBioHistory, version) {
  try {
    const newHistory = [...(prevBioHistory || []), bioHistoryEntry].slice(-20)
    const { error } = await supabase.rpc('eights_save_workshop_combatant', {
      p_id: id, p_name: name, p_bio: bio || '', p_tags: tags, p_group_ids: groupIds,
      p_create: false, p_status: 'stashed', p_bio_history: newHistory, p_expected_version: version,
    })
    if (error) console.error('updateWorkshopCombatant error', error)
    return { ok: !error, isStale: error?.details === 'stale' }
  } catch (e) { console.error('updateWorkshopCombatant exception', e); return { ok: false, isStale: false } }
}

// Flip a Workshop combatant between 'stashed' and 'published'.
// Un-publishing does not erase history.
export async function setWorkshopCombatantStatus(id, status) {
  try {
    const { data, error } = await supabase.from('combatants')
      .update({ status, updated_at: new Date().toISOString() }).eq('id', id).select('id')
    if (error || !data?.length) throw error || new Error('Combatant status was not saved')
    return true
  } catch (e) {
    console.error('setWorkshopCombatantStatus error', e)
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('eights:room-save-failed'))
    return false
  }
}

// Delete a Workshop combatant. Only valid for stashed items — callers must
// verify status === 'stashed' before calling. Published combatants are permanent.
// The server checks ownership and removes memberships in the same transaction.
export async function deleteWorkshopCombatant(id) {
  try {
    const { data, error } = await supabase.rpc('eights_delete_stashed_combatant', { p_id: id })
    if (error || data !== true) throw error || new Error('Combatant could not be deleted')
    // The records are gone. Ask the server to delete any portrait files now.
    supabase.functions.invoke('portraits', { body: { action: 'cleanup' } }).catch(() => {})
    return true
  } catch (e) {
    console.error('deleteWorkshopCombatant error', e)
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('eights:room-save-failed'))
    return false
  }
}

// ─── Arena config ─────────────────────────────────────────────────────────────

// Arena suppression threshold: an arena is excluded from the weighted-liked pool
// when its dislike count exceeds its like count by this ratio.
// Applies in: listPublishedArenas (pool filter), getRandomArenaFromPool,
// and the computed pool badge in ArenaDetailScreen.
export const ARENA_DISLIKE_RATIO = 3

// ─── Arena Workshop operations ────────────────────────────────────────────────

// Insert a new variant arena. Lineage fields (rootId, parentId, generation, bornFrom) are required.
// bornFrom shape: { gameCode, roundNumber, seriesId } — seriesId is nullable.
// Status starts 'stashed' — publish-on-game-completion applies at room close.
export async function createArenaVariant({ id, name, bio, rules, tags = [], ownerId, ownerName, rootId, parentId, generation, bornFrom }) {
  try {
    const { error } = await supabase.from('arenas').insert({
      id, name, bio: bio || '', rules: rules || '', tags,
      owner_id: ownerId, owner_name: ownerName,
      root_id: rootId, parent_id: parentId, generation, born_from: bornFrom,
      status: 'stashed', updated_at: new Date().toISOString(),
    })
    if (error) throw error
  } catch (error) {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('eights:room-save-failed'))
    throw error
  }
}

export async function createWorkshopArena({ id, name, bio, rules, tags = [], ownerId, ownerName, status = 'stashed' }) {
  try {
    const { error } = await supabase.from('arenas').insert({
      id, name, bio: bio || '', rules: rules || '', tags,
      owner_id: ownerId, owner_name: ownerName,
      status, updated_at: new Date().toISOString(),
    })
    if (error) console.error('createWorkshopArena error', error)
    return !error
  } catch (e) { console.error('createWorkshopArena exception', e); return false }
}

export async function getWorkshopArenas(ownerId) {
  try {
    const { data, error } = await supabase
      .from('arenas')
      .select('id, name, bio, bio_history, rules, tags, status, owner_id, owner_name, created_at, updated_at')
      .eq('owner_id', ownerId)
      .order('updated_at', { ascending: false })
    if (error) { console.error('getWorkshopArenas error', error); return [] }
    return data || []
  } catch (e) { console.error('getWorkshopArenas exception', e); return [] }
}

// Update an arena's name, bio, rules, and tags.
// Appends the previous bio snapshot to bio_history before saving.
// bioHistoryEntry: { name, bio, updatedAt, updatedBy }
export async function updateWorkshopArena(id, { name, bio, rules, tags }, bioHistoryEntry, prevBioHistory = []) {
  try {
    const newHistory = [...prevBioHistory, bioHistoryEntry].slice(-20)
    const { error } = await supabase.from('arenas').update({
      name, bio: bio || '', rules: rules || '', tags,
      bio_history: newHistory,
      updated_at: new Date().toISOString(),
    }).eq('id', id)
    if (error) console.error('updateWorkshopArena error', error)
    return !error
  } catch (e) { console.error('updateWorkshopArena exception', e); return false }
}

export async function setWorkshopArenaStatus(id, status) {
  try {
    const { error } = await supabase.from('arenas')
      .update({ status, updated_at: new Date().toISOString() }).eq('id', id)
    if (error) console.error('setWorkshopArenaStatus error', error)
    return !error
  } catch (e) { console.error('setWorkshopArenaStatus exception', e); return false }
}

// Only valid for stashed arenas — callers must verify status === 'stashed'.
export async function deleteWorkshopArena(id) {
  try {
    const { error } = await supabase.from('arenas').delete().eq('id', id)
    if (error) console.error('deleteWorkshopArena error', error)
    return !error
  } catch (e) { console.error('deleteWorkshopArena exception', e); return false }
}

// Returns a random arena snapshot for random-pool delivery mode.
// pool: 'standard' | 'wacky' | 'league' | 'weighted-liked'
// excludeArenaIds: arena IDs to exclude (e.g. already played in the series)
export async function getRandomArenaFromPool(pool, excludeArenaIds = []) {
  try {
    let q = supabase
      .from('arenas')
      .select('id, name, bio, rules, tags, likes, dislikes')
      .eq('status', 'published')
    if (pool !== 'weighted-liked') q = q.contains('pools', [pool])
    const { data, error } = await q
    if (error || !data?.length) return null

    let eligible = data
    if (pool === 'weighted-liked') {
      eligible = eligible.filter(a => (a.dislikes || 0) <= (a.likes || 0) * ARENA_DISLIKE_RATIO)
    }
    if (excludeArenaIds.length) {
      const filtered = eligible.filter(a => !excludeArenaIds.includes(a.id))
      // fall back to full eligible set if all are excluded
      if (filtered.length) eligible = filtered
    }
    if (!eligible.length) return null

    const arena = eligible[Math.floor(Math.random() * eligible.length)]
    return {
      id:          arena.id,
      name:        arena.name,
      description: arena.bio   || '',
      houseRules:  arena.rules || null,
      tags:        arena.tags  || [],
    }
  } catch (e) { console.error('getRandomArenaFromPool exception', e); return null }
}

// Returns arenas visible to a host in the lobby arena picker:
// all published arenas + the host's own stashed arenas.
export async function getArenaPickerOptions(ownerId) {
  try {
    const { data, error } = await supabase
      .from('arenas')
      .select('id, name, bio, rules, tags, status, owner_id')
      .or(`status.eq.published,owner_id.eq.${ownerId}`)
      .order('name', { ascending: true })
    if (error) { console.error('getArenaPickerOptions error', error); return [] }
    // Dedupe (owner's arenas appear in both halves of the OR when published)
    const seen = new Set()
    return (data || []).filter(a => { if (seen.has(a.id)) return false; seen.add(a.id); return true })
  } catch (e) { console.error('getArenaPickerOptions exception', e); return [] }
}

// ─── Playlist Workshop operations ─────────────────────────────────────────────

// Returns the new playlist id, or null on failure.
export async function createWorkshopPlaylist({ name, tags = [], ownerId, ownerName, status = 'stashed' }) {
  try {
    const { data, error } = await supabase.from('arena_playlists').insert({
      name, tags, owner_id: ownerId, owner_name: ownerName,
      status, updated_at: new Date().toISOString(),
    }).select('id').single()
    if (error) console.error('createWorkshopPlaylist error', error)
    return data?.id || null
  } catch (e) { console.error('createWorkshopPlaylist exception', e); return null }
}

// Returns playlists owned by ownerId, each with a slot_count field.
export async function getWorkshopPlaylists(ownerId) {
  try {
    const { data, error } = await supabase
      .from('arena_playlists')
      .select('id, name, tags, status, owner_id, owner_name, created_at, updated_at')
      .eq('owner_id', ownerId)
      .order('updated_at', { ascending: false })
    if (error) { console.error('getWorkshopPlaylists error', error); return [] }
    const rows = data || []
    if (!rows.length) return rows
    const ids = rows.map(p => p.id)
    const { data: slots } = await supabase.from('arena_playlist_slots').select('playlist_id').in('playlist_id', ids)
    const countMap = {}
    for (const s of (slots || [])) countMap[s.playlist_id] = (countMap[s.playlist_id] || 0) + 1
    return rows.map(p => ({ ...p, slot_count: countMap[p.id] || 0 }))
  } catch (e) { console.error('getWorkshopPlaylists exception', e); return [] }
}

export async function updateWorkshopPlaylist(id, { name, tags }) {
  try {
    const { error } = await supabase.from('arena_playlists')
      .update({ name, tags, updated_at: new Date().toISOString() }).eq('id', id)
    if (error) console.error('updateWorkshopPlaylist error', error)
    return !error
  } catch (e) { console.error('updateWorkshopPlaylist exception', e); return false }
}

export async function setWorkshopPlaylistStatus(id, status) {
  try {
    const { error } = await supabase.from('arena_playlists')
      .update({ status, updated_at: new Date().toISOString() }).eq('id', id)
    if (error) console.error('setWorkshopPlaylistStatus error', error)
    return !error
  } catch (e) { console.error('setWorkshopPlaylistStatus exception', e); return false }
}

// Only valid for stashed playlists — callers must verify status === 'stashed'.
// Deletes slots first (no cascade in schema).
export async function deleteWorkshopPlaylist(id) {
  try {
    const { data, error } = await supabase.rpc('eights_delete_stashed_playlist', { p_id: id })
    if (error) console.error('deleteWorkshopPlaylist error', error)
    return !error && data === true
  } catch (e) { console.error('deleteWorkshopPlaylist exception', e); return false }
}

// Returns a playlist row with its slots joined to arena metadata for the edit form.
// slots: [{ id, position, arena_id, arenaName, arenaBio, arenaStatus }] ordered by position.
// null means the playlist or its slots could not be read. The form replaces every slot on save.
export async function getPlaylistWithSlots(playlistId) {
  try {
    const [playlistRes, slotsRes] = await Promise.all([
      supabase.from('arena_playlists').select('*').eq('id', playlistId).single(),
      supabase.from('arena_playlist_slots').select('id, position, arena_id').eq('playlist_id', playlistId).order('position'),
    ])
    const error = playlistRes.error || slotsRes.error
    if (error) { console.error('getPlaylistWithSlots error', error); return null }
    const slots = slotsRes.data || []
    if (!slots.length) return { ...playlistRes.data, slots: [] }
    const { data: arenas } = await supabase.from('arenas').select('id, name, bio, status').in('id', slots.map(s => s.arena_id))
    const arenaMap = Object.fromEntries((arenas || []).map(a => [a.id, a]))
    return {
      ...playlistRes.data,
      slots: slots.map(s => ({
        id:          s.id,
        position:    s.position,
        arena_id:    s.arena_id,
        arenaName:   arenaMap[s.arena_id]?.name   || 'Unknown arena',
        arenaBio:    arenaMap[s.arena_id]?.bio     || '',
        arenaStatus: arenaMap[s.arena_id]?.status  || 'published',
      })),
    }
  } catch (e) { console.error('getPlaylistWithSlots exception', e); return null }
}

// Replaces all slots for a playlist with the given ordered arenaIds (1-based positions).
export async function setPlaylistSlots(playlistId, arenaIds) {
  try {
    const { error } = await supabase.rpc('eights_replace_playlist_slots', { p_playlist_id: playlistId, p_arena_ids: arenaIds })
    if (error) console.error('setPlaylistSlots error', error)
    return !error
  } catch (e) { console.error('setPlaylistSlots exception', e); return false }
}

// Returns published + owner's stashed playlists for the lobby picker.
export async function getPlaylistPickerOptions(ownerId) {
  try {
    const { data, error } = await supabase
      .from('arena_playlists')
      .select('id, name, tags, status, owner_id')
      .or(`status.eq.published,owner_id.eq.${ownerId}`)
      .order('name', { ascending: true })
    if (error) { console.error('getPlaylistPickerOptions error', error); return [] }
    const seen = new Set()
    return (data || []).filter(p => { if (seen.has(p.id)) return false; seen.add(p.id); return true })
  } catch (e) { console.error('getPlaylistPickerOptions exception', e); return [] }
}

// How many different arenas each playlist holds. A repeated arena fills one place.
export async function getPlaylistSizes(ids) {
  if (!ids.length) return {}
  const { data, error } = await supabase.from('arena_playlist_slots').select('playlist_id, arena_id').in('playlist_id', ids)
  if (error) throw error
  const arenas = {}
  for (const slot of data) (arenas[slot.playlist_id] ||= new Set()).add(slot.arena_id)
  return Object.fromEntries(Object.entries(arenas).map(([id, found]) => [id, found.size]))
}

// Returns ordered arena snapshots for playlist delivery at round-open time.
// Shape matches round.arena: { id, name, description, houseRules, tags }.
export async function getPlaylistForDelivery(playlistId) {
  try {
    const { data: slots, error } = await supabase
      .from('arena_playlist_slots')
      .select('position, arena_id')
      .eq('playlist_id', playlistId)
      .order('position')
    if (error || !slots?.length) return []
    const { data: arenas } = await supabase
      .from('arenas')
      .select('id, name, bio, rules, tags')
      .in('id', slots.map(s => s.arena_id))
    const arenaMap = Object.fromEntries((arenas || []).map(a => [a.id, a]))
    return slots.map(s => {
      const a = arenaMap[s.arena_id]
      if (!a) return null
      return { id: a.id, name: a.name, description: a.bio || '', houseRules: a.rules || null, tags: a.tags || [] }
    }).filter(Boolean)
  } catch (e) { console.error('getPlaylistForDelivery exception', e); return [] }
}

// ─── Archive listing functions ────────────────────────────────────────────────

// Published groups with aggregated member count, combined W/L, and most-decorated
// member name. Three queries aggregated client-side (acceptable at expected scale).
export async function listPublishedGroups({ query = '', tag = null } = {}) {
  try {
    let groups = getCached('published_groups')
    if (!groups) {
      const [groupsRes, membershipsRes, combatantsRes] = await Promise.all([
        supabase.from('groups').select('id, name, description, owner_name, tags').eq('status', 'published'),
        supabase.from('combatant_groups').select('combatant_id, group_id'),
        supabase.from('combatants').select('id, name, wins, losses, reactions_heart, reactions_angry, reactions_cry').eq('status', 'published'),
      ])
      if (groupsRes.error || membershipsRes.error || combatantsRes.error) return []

      const combatantMap = Object.fromEntries((combatantsRes.data || []).map(c => [c.id, c]))
      const membersByGroup = {}
      for (const row of (membershipsRes.data || [])) {
        if (!membersByGroup[row.group_id]) membersByGroup[row.group_id] = []
        if (combatantMap[row.combatant_id]) membersByGroup[row.group_id].push(combatantMap[row.combatant_id])
      }

      groups = (groupsRes.data || []).map(g => {
        const members = membersByGroup[g.id] || []
        const wins   = members.reduce((s, c) => s + (c.wins   || 0), 0)
        const losses = members.reduce((s, c) => s + (c.losses || 0), 0)
        const mostDecorated = members.reduce((best, c) => {
          const score     = (c.wins || 0) * 3 + (c.reactions_heart || 0) + (c.reactions_angry || 0) + (c.reactions_cry || 0)
          const bestScore = best ? (best.wins || 0) * 3 + (best.reactions_heart || 0) + (best.reactions_angry || 0) + (best.reactions_cry || 0) : -1
          return score > bestScore ? c : best
        }, null)
        return { ...g, member_count: members.length, wins, losses, most_decorated: mostDecorated?.name ?? null }
      }).sort((a, b) => b.wins - a.wins || a.name.localeCompare(b.name))
      setCached('published_groups', groups)
    }

    let filtered = groups
    if (tag)         filtered = filtered.filter(g => (g.tags || []).includes(tag))
    if (query.trim()) {
      const q = query.trim().toLowerCase()
      filtered = filtered.filter(g => g.name.toLowerCase().includes(q) || g.description.toLowerCase().includes(q))
    }

    return filtered
  } catch (e) { console.error('listPublishedGroups exception', e); return [] }
}

// Published arenas with pagination and optional name/bio search + tag/pool filter.
// Default sort: most recently played first (last_played_at desc nulls last), then newest created.
// pool: 'standard' | 'wacky' | 'league' | 'weighted-liked' | null
export async function listPublishedArenas({ query = '', tag = null, pool = null, page = 0, pageSize = 20 } = {}) {
  try {
    let q = supabase
      .from('arenas')
      .select('id, name, bio, rules, tags, pools, likes, dislikes, owner_name, last_played_at', { count: 'exact' })
      .eq('status', 'published')
    if (tag)          q = q.contains('tags', [tag])
    if (pool && pool !== 'weighted-liked') q = q.contains('pools', [pool])
    if (query.trim()) q = q.or(anyContaining(['name', 'bio'], query.trim()))
    q = q
      .order('last_played_at', { ascending: false, nullsFirst: false })
      .order('created_at',     { ascending: false })
    const { data, count, error } = await inPages(q, page, pageSize)
    if (error) { console.error('listPublishedArenas error', error); return { items: [], total: 0 } }
    let items = data || []
    // weighted-liked is computed: filter out arenas with dislikes > likes × ARENA_DISLIKE_RATIO
    if (pool === 'weighted-liked') items = items.filter(a => (a.dislikes || 0) <= (a.likes || 0) * ARENA_DISLIKE_RATIO)
    return { items, total: count || 0 }
  } catch (e) { console.error('listPublishedArenas exception', e); return { items: [], total: 0 } }
}

// Fetch a single published arena by id (full row for detail page).
// null means no such arena or, without throwOnError, that it could not be read.
export async function getArena(id, { throwOnError = false } = {}) {
  try {
    const { data, error } = await supabase
      .from('arenas')
      .select('id, name, bio, bio_history, rules, tags, pools, likes, dislikes, owner_id, owner_name, status, root_id, parent_id, generation, born_from, created_at, updated_at')
      .eq('id', id)
      .maybeSingle()
    if (error) throw error
    return data ?? null
  } catch (e) {
    if (throwOnError) throw e
    console.error('getArena error', e)
    return null
  }
}

// Returns the full lineage tree for an arena: root + all variants, oldest first.
// rootId: the root_id of the family (the original arena's id).
export async function getArenaLineageTree(rootId) {
  try {
    const { data, error } = await supabase
      .from('arenas')
      .select('id, name, bio, rules, tags, pools, likes, dislikes, root_id, parent_id, generation, born_from, owner_id, owner_name, status, created_at')
      .or(`id.eq.${rootId},root_id.eq.${rootId}`)
      .order('created_at', { ascending: true })
    if (error) { console.error('getArenaLineageTree error', error); return [] }
    return data || []
  } catch (e) { console.error('getArenaLineageTree exception', e); return [] }
}

// Get the current user's reaction ('like' | 'dislike') for an arena, or null if none.
export async function getArenaReaction(arenaId, userId) {
  if (!userId) return null
  try {
    const { data, error } = await supabase
      .from('arena_reactions')
      .select('reaction')
      .eq('arena_id', arenaId)
      .eq('user_id', userId)
      .maybeSingle()
    if (error) { console.error('getArenaReaction error', error); return null }
    return data?.reaction ?? null
  } catch (e) { console.error('getArenaReaction exception', e); return null }
}

// Set or change a reaction. Upserts on (arena_id, user_id).
// Returns the updated {likes, dislikes} counts after the trigger fires.
export async function upsertArenaReaction(arenaId, userId, reaction) {
  try {
    const { error } = await supabase
      .from('arena_reactions')
      .upsert({ arena_id: arenaId, user_id: userId, reaction }, { onConflict: 'arena_id,user_id' })
    if (error) { console.error('upsertArenaReaction error', error); return null }
    const { data } = await supabase.from('arenas').select('likes, dislikes').eq('id', arenaId).maybeSingle()
    return data ? { likes: data.likes, dislikes: data.dislikes } : null
  } catch (e) { console.error('upsertArenaReaction exception', e); return null }
}

// Clear a player's reaction for an arena.
export async function deleteArenaReaction(arenaId, userId) {
  try {
    const { error } = await supabase
      .from('arena_reactions')
      .delete()
      .eq('arena_id', arenaId)
      .eq('user_id', userId)
    if (error) { console.error('deleteArenaReaction error', error); return null }
    const { data } = await supabase.from('arenas').select('likes, dislikes').eq('id', arenaId).maybeSingle()
    return data ? { likes: data.likes, dislikes: data.dislikes } : null
  } catch (e) { console.error('deleteArenaReaction exception', e); return null }
}

// Scan all rooms for rounds where the arena (or any of its variants) appeared.
// arenaIds: array of arena IDs to search (include variants for full coverage).
// Returns [{gameCode, roundNumber, roomData}] most-recent-room first.
export async function getArenaAppearances(arenaIds) {
  if (!arenaIds.length) return []
  try {
    const idSet = new Set(arenaIds)
    const data = sortByUpdatedDesc(await fetchAllRoomRows('id, data, updated_at'))
    const appearances = []
    for (const row of data) {
      const r = row.data
      if (!r || r.devMode) continue
      for (const round of (r.rounds || [])) {
        if (round.arena?.id && idSet.has(round.arena.id)) {
          appearances.push({ gameCode: r.id, roundNumber: round.number, roomData: r })
        }
      }
    }
    return appearances
  } catch (e) { console.error('getArenaAppearances exception', e); return [] }
}

// Returns true if the given player participated in any game that used this arena.
// Used to gate the like/dislike action on the arena detail page in The Archive.
export async function hasPlayerEncounteredArena(arenaId, playerId) {
  if (!arenaId || !playerId) return false
  try {
    const data = await fetchAllRoomRows('id, data')
    if (!data.length) return false
    return data.some(row => {
      const r = row.data
      if (!r || r.devMode) return false
      if (!(r.players || []).some(p => p.id === playerId)) return false
      return (r.rounds || []).some(rd => rd.arena?.id === arenaId)
    })
  } catch (e) { console.error('hasPlayerEncounteredArena exception', e); return false }
}

// ─── Seasons ──────────────────────────────────────────────────────────────────

export async function createSeason(season) {
  const { data, error } = await supabase.from('seasons').insert(season).select().single()
  if (error) throw error
  return data
}

export async function getSeasons(playerId) {
  try {
    const { data: ownedData, error } = await supabase.from('seasons').select('*').eq('owner_id', playerId).order('created_at', { ascending: false })
    if (error) { console.error('getSeasons error', error); return [] }
    const owned = ownedData || []
    const ownedIds = new Set(owned.map(s => s.id))
    let participantIds = []
    try {
      const roomsData = await fetchAllRoomRows('id,data', q => q.contains('data', { players: [{ id: playerId }] }))
      participantIds = [...new Set(roomsData
        .map(row => row.data)
        .filter(r => r && !r.devMode && r.seasonId && !ownedIds.has(r.seasonId)
          && (r.players || []).some(p => p.id === playerId && !p.isBot && !p.left))
        .map(r => r.seasonId))]
    } catch (e) { console.error('getSeasons rooms lookup exception', e) }
    if (!participantIds.length) return owned
    const { data: joinedData, error: joinedError } = await supabase.from('seasons').select('*').in('id', participantIds)
    if (joinedError) { console.error('getSeasons participant lookup error', joinedError); return owned }
    return [...owned, ...(joinedData || [])].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
  } catch (e) { console.error('getSeasons exception', e); return [] }
}

export async function getSeason(id) {
  const { data, error } = await supabase.from('seasons').select('*').eq('id', id).single()
  if (error) { console.error('getSeason error', error); return null }
  return data
}

// The name shown beside a season. A missing league never holds up the round.
export async function getLeagueName(id) {
  const { data, error } = await supabase.from('leagues').select('name').eq('id', id).maybeSingle()
  if (error) { console.error('getLeagueName error', error); return null }
  return data?.name ?? null
}

export async function updateSeason(id, changes) {
  const { data, error } = await supabase.from('seasons').update({ ...changes, updated_at: new Date().toISOString() }).eq('id', id).select().single()
  if (error) throw error
  return data
}

// Filter all rooms by seasonId — used to build season standings and series list.
export async function getSeasonRooms(seasonId) {
  const all = await slist()
  return all.filter(r => r.seasonId === seasonId)
}

// ─── Awards & votes ───────────────────────────────────────────────────────────

export async function pickRound(roomId, roundId, fighterId) {
  const { data, error } = await supabase.rpc('eights_pick_round', {
    p_room_id: roomId, p_round_id: roundId, p_fighter_id: fighterId,
  })
  if (error) throw error
  return data
}

export async function openRoomBallot(room, kind, pool = 'full') {
  const { data, error } = await supabase.rpc('eights_open_room_ballot', {
    p_room_id: room.id, p_revision: room._revision, p_kind: kind, p_pool: pool,
  })
  if (error) throw error
  return data
}

export async function getAwardWithBallot(awardId) {
  const { data, error } = await supabase.from('awards')
    .select('*, votes(voter_id,nominee_name,phase)').eq('id', awardId).single()
  if (error) throw error
  return data
}

export async function submitBallot(awardId, phase, nomineeId, close = false) {
  const { data, error } = await supabase.rpc('eights_submit_ballot', {
    p_award_id: awardId, p_phase: phase, p_nominee_id: nomineeId, p_close: close,
  })
  if (error) throw error
  return data
}

// Subscribe to updates on an award row (ballot_state changes, resolution).
// Returns an unsubscribe function for useEffect cleanup.
export function subscribeToAward(awardId, onUpdate) {
  let active = true
  const channel = listen(supabase
    .channel('award-' + awardId)
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'awards', filter: `id=eq.${awardId}` },
      payload => { if (payload.new) onUpdate(payload.new) }
    ), () => { if (active) onUpdate() })
  return () => {
    active = false
    supabase.removeChannel(channel)
  }
}

// Fetch all awards for a given scope (game / series / season / league).
// Returns resolved + pending awards, ordered by awarded_at ASC (nulls last).
export async function getAwardsForScope(scopeId, layer) {
  const { data, error } = await supabase
    .from('awards')
    .select('*')
    .eq('scope_id', scopeId).eq('layer', layer)
    .order('awarded_at', { ascending: true, nullsFirst: false })
  if (error) throw error
  return data || []
}

// All resolved awards received by a combatant or an arena, newest-last.
export const getAwardsForCombatant = id => getAwardsForRecipient(id, 'combatant')
export const getAwardsForArena = id => getAwardsForRecipient(id, 'arena')

async function getAwardsForRecipient(recipientId, type) {
  const { data, error } = await supabase
    .from('awards')
    .select('*')
    .eq('recipient_id', recipientId)
    .eq('recipient_type', type)
    .not('awarded_at', 'is', null)
    .order('awarded_at', { ascending: true })
  if (error) { console.error('getAwardsForRecipient error', error); return [] }
  return data || []
}

// Fetch all resolved awards received by a player, newest-last.
export async function getAwardsForPlayer(playerId) {
  const { data, error } = await supabase
    .from('awards')
    .select('*')
    .eq('recipient_id', playerId)
    .eq('recipient_type', 'player')
    .not('awarded_at', 'is', null)
    .order('awarded_at', { ascending: true })
  if (error) { console.error('getAwardsForPlayer error', error); return [] }
  return data || []
}

// ─── Tags ─────────────────────────────────────────────────────────────────────

// All distinct tags across published combatants, groups, and arenas.
// Returns [{tag, count}] sorted by frequency desc then alphabetical.
export async function listAllDistinctTags() {
  const cached = getCached('all_distinct_tags')
  if (cached) return cached
  try {
    const [combRes, grpRes, arenaRes] = await Promise.all([
      supabase.from('combatants').select('tags').eq('status', 'published'),
      supabase.from('groups').select('tags').eq('status', 'published'),
      supabase.from('arenas').select('tags').eq('status', 'published'),
    ])
    const counts = {}
    for (const row of [...(combRes.data || []), ...(grpRes.data || []), ...(arenaRes.data || [])]) {
      for (const t of (row.tags || [])) counts[t] = (counts[t] || 0) + 1
    }
    const result = Object.entries(counts)
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    setCached('all_distinct_tags', result)
    return result
  } catch (e) { console.error('listAllDistinctTags exception', e); return [] }
}

export async function roundWriters(roomId, roundId, editor = null, fighter = null) {
  const { data, error } = await supabase.rpc('eights_round_writers', {
    p_room: roomId, p_round: roundId, p_editor: editor, p_fighter: fighter,
  })
  if (error) throw error
  return data
}

export async function overrideReveal(game) {
  const { data, error } = await supabase.rpc('eights_override_reveal', {
    p_id: game.id, p_data: game, p_expected_revision: game._revision,
  })
  if (error) throw error
  game._revision = data
}
