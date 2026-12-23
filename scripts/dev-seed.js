// Plays scripts/seed/story.js through the real local Eights API as fake players.
// Reads only .env.local and supabase/functions/.env, refuses non-local URLs,
// never prints ADMIN_PIN or session tokens, and never deletes or overwrites data.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseEnv } from 'node:util'
import { createClient } from '@supabase/supabase-js'
import { createSessionFetch } from '../src/sessionFetch.js'
import {
  applyDraw,
  applyMerge,
  applyWinner,
  areAllPrevWinnersPlaced,
  buildArenaSnapshot,
  buildEvolutionRound,
  findConflictingDraftSlots,
  isDraftComplete,
  matchupForRound,
  normalizeRoomSettings,
  ownerLabel,
  playerColor,
  prepareDraftLock,
  prepareNextGame,
  toggleReaction,
} from '../src/gameLogic.js'
import { isLocalUrl } from './dev-env.js'
import { STORY } from './seed/story.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// ─── Config & safety checks ───────────────────────────────────────────────────

export function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, '\\$&')
}

export function parseLocalConfig(frontendEnvText, adminEnvText) {
  const frontend = parseEnv(frontendEnvText || '')
  const url = frontend.VITE_SUPABASE_URL?.trim()
  const anonKey = frontend.VITE_SUPABASE_ANON_KEY?.trim()
  if (!url || !anonKey) {
    throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in .env.local. Run npm run dev:setup first.')
  }
  let protocol
  try {
    protocol = new URL(url).protocol
  } catch { /* reported below */ }
  if (!['http:', 'https:'].includes(protocol) || !isLocalUrl(url)) {
    throw new Error('Refusing to seed a non-local Supabase URL in .env.local. dev:seed only runs on this computer.')
  }
  let role
  try {
    role = JSON.parse(Buffer.from(anonKey.split('.')[1], 'base64url')).role
  } catch { /* reported below */ }
  if (role !== 'anon') {
    throw new Error('VITE_SUPABASE_ANON_KEY in .env.local must be a public anon key.')
  }
  const admin = parseEnv(adminEnvText || '')
  const adminPin = admin.ADMIN_PIN?.trim()
  if (!adminPin) {
    throw new Error('Missing ADMIN_PIN in supabase/functions/.env. Run npm run dev:setup first.')
  }
  return { url, anonKey, adminPin }
}

export function collectSeedIds(story) {
  const usernames = story.players.filter(p => !p.isGuest).map(p => p.username)
  const roomCodes = [
    story.series.game1.code,
    story.series.game2.code,
    story.liveGame.code,
    story.openLobby.code,
    story.draftGame.code,
  ]
  const arenaIds = story.arenas.map(a => a.id)
  const playlistNames = story.playlist?.name ? [story.playlist.name] : []
  const groupIds = story.groups.map(g => g.id)
  const combatantIds = new Set(story.stashedCombatants.map(c => c.id))
  for (const draft of Object.values(story.series.game1.drafts)) for (const c of draft) combatantIds.add(c.id)
  for (const draft of Object.values(story.series.game2.drafts)) for (const c of draft) combatantIds.add(c.id)
  const rounds = [
    ...story.series.game1.rounds,
    ...story.series.game2.rounds,
    ...(story.liveGame.completedRounds || []),
  ]
  for (const round of rounds) {
    if (round.outcome?.variant?.id) combatantIds.add(round.outcome.variant.id)
  }
  for (const draft of Object.values(story.liveGame.drafts)) for (const c of draft) combatantIds.add(c.id)
  for (const draft of Object.values(story.draftGame.lockedDrafts)) for (const c of draft) combatantIds.add(c.id)
  return { usernames, roomCodes, arenaIds, playlistNames, groupIds, combatantIds: [...combatantIds] }
}

export async function checkExistingSeedData(story, api) {
  const found = await api.findExisting(collectSeedIds(story))
  const parts = []
  if (found.usernames?.length) parts.push(`players: ${found.usernames.join(', ')}`)
  if (found.roomCodes?.length) parts.push(`rooms: ${found.roomCodes.join(', ')}`)
  if (found.arenaIds?.length) parts.push(`arenas: ${found.arenaIds.join(', ')}`)
  if (found.playlistNames?.length) parts.push(`playlists: ${found.playlistNames.join(', ')}`)
  if (found.groupIds?.length) parts.push(`groups: ${found.groupIds.join(', ')}`)
  if (found.combatantIds?.length) parts.push(`combatants: ${found.combatantIds.length}`)
  if (parts.length) {
    throw new Error(
      `Seed data already exists (${parts.join('; ')}). Nothing was changed.\n` +
      'Run npm run supabase:reset first if you want a fresh seed.',
    )
  }
}

function countLabel(n, singular, plural = singular + 's') {
  return `${n} ${n === 1 ? singular : plural}`
}

export function formatSummary(story) {
  const publishedArenas = story.arenas.filter(a => !a.stashed).length
  const stashedArenas = story.arenas.filter(a => a.stashed).length
  const publishedGroups = story.groups.filter(g => g.status === 'published').length
  const stashedGroups = story.groups.filter(g => g.status === 'stashed').length
  const stashedCombatants = story.stashedCombatants.length
  const lines = ['', 'Seed data ready.', '', 'Players (shared test PIN: ' + story.testPin + '):']
  for (const p of story.players) {
    if (p.isGuest) lines.push(`  ${p.name} (guest — no account)`)
    else lines.push(`  ${p.username}${p.superHost ? ' (Super Host)' : ''}`)
  }
  lines.push(
    '',
    'Rooms:',
    `  ${story.series.game1.code}  Series Game 1 (ended, MVP awarded, Civil War, evolution, partial draw)`,
    `  ${story.series.game2.code}  Series Game 2 (ended, merge lineage, trap ends winning streak)`,
    `  ${story.liveGame.code}  Live game stopped mid-round (Round 2 voting, 2 of 4 votes in)`,
    `  ${story.openLobby.code}  Open public lobby (hosted by ${story.openLobby.host}, with guest ${story.players.find(p => p.isGuest)?.name || 'guest'})`,
    `  ${story.draftGame.code}  Draft in progress (waiting on 1 player to lock in)`,
    '',
    'Workshop & Archive:',
    `  ${countLabel(publishedArenas, 'published arena')} in "${story.playlist.name}", ${countLabel(stashedArenas, 'stashed arena')}`,
    `  ${countLabel(publishedGroups, 'published group')}, ${countLabel(stashedGroups, 'stashed group')}`,
    `  ${countLabel(stashedCombatants, 'stashed Workshop combatant')}`,
    '',
  )
  return lines.join('\n')
}

// ─── Real Supabase adapter ────────────────────────────────────────────────────

function must(result, context) {
  if (result.error) throw new Error(`${context}: ${result.error.message || result.error}`)
  return result.data
}

function makeSupabaseApi(config) {
  const anon = createClient(config.url, config.anonKey, { auth: { persistSession: false } })
  const sessions = new Map()

  function clientFor(playerId) {
    const entry = sessions.get(playerId)
    if (!entry) throw new Error('Missing session for player ' + playerId)
    return entry.client
  }

  async function findExisting({ usernames, roomCodes, arenaIds, playlistNames = [], groupIds, combatantIds }) {
    const [uResults, rRes, aRes, pResults, gRes, cRes] = await Promise.all([
      Promise.all(usernames.map(u => anon.from('users').select('username').ilike('username', escapeLike(u)).maybeSingle())),
      anon.from('rooms').select('id').in('id', roomCodes),
      anon.from('arenas').select('id').in('id', arenaIds),
      Promise.all(playlistNames.map(name => anon.from('arena_playlists').select('name').ilike('name', escapeLike(name)).maybeSingle())),
      anon.from('groups').select('id').in('id', groupIds),
      anon.from('combatants').select('id').in('id', combatantIds),
    ])
    return {
      usernames: uResults.map(r => must(r, 'check users')?.username).filter(Boolean),
      roomCodes: (must(rRes, 'check rooms') || []).map(r => r.id),
      arenaIds: (must(aRes, 'check arenas') || []).map(r => r.id),
      playlistNames: pResults.map(r => must(r, 'check playlists')?.name).filter(Boolean),
      groupIds: (must(gRes, 'check groups') || []).map(r => r.id),
      combatantIds: (must(cRes, 'check combatants') || []).map(r => r.id),
    }
  }

  async function createSession(player, pin) {
    const guest = must(await anon.rpc('eights_guest_session'), 'eights_guest_session')
    if (guest?.error) throw new Error('eights_guest_session: ' + guest.error)
    let isSuperHost = false
    if (!player.isGuest) {
      const reg = must(
        await anon.rpc('eights_register', { p_token: guest.token, p_username: player.username, p_pin: pin }),
        `eights_register(${player.username})`,
      )
      if (reg?.error) throw new Error(`eights_register(${player.username}): ${reg.error}`)
      isSuperHost = Boolean(reg.is_super_host)
    }
    const client = createClient(config.url, config.anonKey, {
      global: { fetch: createSessionFetch(config.url, { getItem: () => guest.token }) },
      auth: { persistSession: false },
    })
    sessions.set(guest.id, { client })
    return { id: guest.id, name: player.name, username: player.username || null, isGuest: Boolean(player.isGuest), isSuperHost }
  }

  async function verifyAdmin() {
    const verify = await anon.functions.invoke('verify-admin-pin', { body: { pin: config.adminPin } })
    if (verify.error || !verify.data?.token) {
      throw new Error('Could not verify ADMIN_PIN with local verify-admin-pin function.')
    }
    return verify.data.token
  }

  async function grantSuperHost(userId, adminToken) {
    const res = await anon.functions.invoke('admin-action', {
      body: { action: 'set-super-host', token: adminToken, params: { userId, isSuperHost: true } },
    })
    if (res.error) throw new Error('Could not grant Super Host via admin-action.')
  }

  async function createArena(actorId, arena) {
    must(await clientFor(actorId).from('arenas').insert({
      id: arena.id,
      name: arena.name,
      bio: arena.bio || '',
      rules: arena.rules || '',
      tags: arena.tags || [],
      owner_id: actorId,
      owner_name: arena.ownerName,
      status: 'stashed',
      updated_at: new Date().toISOString(),
    }), `insert arena ${arena.id}`)
  }

  async function createPlaylist(actorId, playlist) {
    const row = must(await clientFor(actorId).from('arena_playlists').insert({
      name: playlist.name,
      tags: playlist.tags || [],
      owner_id: actorId,
      owner_name: playlist.ownerName,
      status: 'stashed',
      updated_at: new Date().toISOString(),
    }).select('id').single(), 'insert playlist')
    must(await clientFor(actorId).rpc('eights_replace_playlist_slots', {
      p_playlist_id: row.id,
      p_arena_ids: playlist.arenaIds,
    }), 'eights_replace_playlist_slots')
    return row.id
  }

  async function createGroup(actorId, group) {
    must(await clientFor(actorId).from('groups').insert({
      id: group.id,
      name: group.name,
      description: group.description || '',
      tags: group.tags || [],
      owner_id: actorId,
      owner_name: group.ownerName,
      status: group.status || 'stashed',
      updated_at: new Date().toISOString(),
    }), `insert group ${group.id}`)
  }

  async function setGroupCombatants(actorId, groupId, combatantIds) {
    must(await clientFor(actorId).rpc('eights_replace_group_combatants', {
      p_group_id: groupId,
      p_combatant_ids: combatantIds,
    }), `eights_replace_group_combatants(${groupId})`)
  }

  async function saveWorkshopCombatant(actorId, fighter) {
    must(await clientFor(actorId).rpc('eights_save_workshop_combatant', {
      p_id: fighter.id,
      p_name: fighter.name,
      p_bio: fighter.bio || '',
      p_tags: fighter.tags || [],
      p_group_ids: fighter.groupIds || [],
      p_create: true,
      p_status: 'stashed',
      p_bio_history: [],
    }), `eights_save_workshop_combatant(${fighter.id})`)
  }

  async function upsertDraftCombatant(actorId, fighter) {
    const ok = must(await clientFor(actorId).rpc('eights_upsert_own_draft_combatant', {
      p_id: fighter.id,
      p_name: fighter.name,
      p_bio: fighter.bio || '',
      p_owner_id: actorId,
      p_owner_name: fighter.ownerName,
    }), `eights_upsert_own_draft_combatant(${fighter.id})`)
    if (!ok) throw new Error(`eights_upsert_own_draft_combatant(${fighter.id}) refused`)
  }

  async function saveRoom(actorId, room) {
    const revision = must(await clientFor(actorId).rpc('eights_save_room_authorized', {
      p_id: room.id,
      p_data: room,
      p_expected_revision: room._revision ?? null,
    }), `eights_save_room_authorized(${room.id})`)
    return { ...room, _revision: revision }
  }

  async function saveRoomVariant(actorId, room, variant) {
    const revision = must(await clientFor(actorId).rpc('eights_save_room_variant', {
      p_room_id: room.id,
      p_expected_revision: room._revision,
      p_data: room,
      p_variant: variant,
    }), `eights_save_room_variant(${room.id})`)
    return { ...room, _revision: revision }
  }

  async function getCombatant(id) {
    return must(await anon.from('combatants').select('*').eq('id', id).maybeSingle(), `getCombatant(${id})`)
  }

  async function pickRound(actorId, roomId, roundId, fighterId) {
    return must(await clientFor(actorId).rpc('eights_pick_round', {
      p_room_id: roomId,
      p_round_id: roundId,
      p_fighter_id: fighterId,
    }), `eights_pick_round(${roomId})`)
  }

  async function openRoomBallot(actorId, room, kind, pool = 'full') {
    return must(await clientFor(actorId).rpc('eights_open_room_ballot', {
      p_room_id: room.id,
      p_revision: room._revision,
      p_kind: kind,
      p_pool: pool,
    }), `eights_open_room_ballot(${room.id})`)
  }

  async function submitBallot(actorId, awardId, phase, nomineeId, close = false) {
    return must(await clientFor(actorId).rpc('eights_submit_ballot', {
      p_award_id: awardId,
      p_phase: phase,
      p_nominee_id: nomineeId,
      p_close: close,
    }), `eights_submit_ballot(${awardId})`)
  }

  async function continueSeries(actorId, previousRoom, newRoom) {
    return must(await clientFor(actorId).rpc('eights_continue_series', {
      p_previous_id: previousRoom.id,
      p_expected_revision: previousRoom._revision,
      p_new_room: newRoom,
    }), `eights_continue_series(${previousRoom.id})`)
  }

  async function setArenaPools(actorId, arenaId, pools) {
    must(await clientFor(actorId).rpc('eights_superhost_arena_metadata', {
      p_id: arenaId,
      p_pools: pools,
    }), `eights_superhost_arena_metadata(${arenaId})`)
  }

  async function setCombatantTags(actorId, combatantId, tags) {
    must(await clientFor(actorId).rpc('eights_superhost_combatant_action', {
      p_id: combatantId,
      p_action: 'tags',
      p_tags: tags,
    }), `eights_superhost_combatant_action(tags, ${combatantId})`)
  }

  async function inductHoF(actorId, combatantId, note) {
    must(await clientFor(actorId).rpc('eights_superhost_combatant_action', {
      p_id: combatantId,
      p_action: 'induct',
      p_note: note,
    }), `eights_superhost_combatant_action(induct, ${combatantId})`)
  }

  async function likeArena(actorId, arenaId) {
    must(await clientFor(actorId).from('arena_reactions').upsert(
      { arena_id: arenaId, user_id: actorId, reaction: 'like' },
      { onConflict: 'arena_id,user_id' },
    ), `like arena ${arenaId}`)
  }

  return {
    findExisting,
    createSession,
    verifyAdmin,
    grantSuperHost,
    createArena,
    createPlaylist,
    createGroup,
    setGroupCombatants,
    saveWorkshopCombatant,
    upsertDraftCombatant,
    saveRoom,
    saveRoomVariant,
    getCombatant,
    pickRound,
    openRoomBallot,
    submitBallot,
    continueSeries,
    setArenaPools,
    setCombatantTags,
    inductHoF,
    likeArena,
  }
}

// ─── Story runner ─────────────────────────────────────────────────────────────

function makeIdGenerator(prefix) {
  let n = 0
  return () => `${prefix}-${++n}`
}

function seat(player, index) {
  return {
    id: player.id,
    name: player.name,
    color: playerColor(index),
    ready: false,
    isGuest: player.isGuest,
  }
}

export async function playStory(story, api, { now = () => Date.now(), adminToken } = {}) {
  const nextId = makeIdGenerator('seed-id')

  // Verify admin access before creating any session or user row so a bad ADMIN_PIN leaves the DB clean.
  const needsSuperHost = story.players.some(p => p.superHost)
  const resolvedAdminToken = needsSuperHost ? (adminToken || await api.verifyAdmin()) : null

  // 1. Sessions and Super Host designation.
  const actors = {}
  for (const spec of story.players) {
    actors[spec.key] = await api.createSession(spec, story.testPin)
    if (spec.superHost) {
      await api.grantSuperHost(actors[spec.key].id, resolvedAdminToken)
      actors[spec.key].isSuperHost = true
    }
  }

  // 2. Workshop arenas and playlist (auto-published when SER1 finishes).
  const arenaById = {}
  for (const arena of story.arenas) {
    const owner = actors[arena.owner]
    await api.createArena(owner.id, { ...arena, ownerName: owner.name })
    arenaById[arena.id] = arena
  }
  const playlistOwner = actors[story.playlist.owner]
  const playlistId = await api.createPlaylist(playlistOwner.id, {
    ...story.playlist,
    ownerName: playlistOwner.name,
  })
  const playlistSnapshots = story.playlist.arenaIds.map(id => buildArenaSnapshot(arenaById[id]))

  // 3. Groups (empty until member combatants exist).
  for (const group of story.groups) {
    const owner = actors[group.owner]
    await api.createGroup(owner.id, { ...group, ownerName: owner.name })
  }

  // 4. Stashed Workshop combatants.
  for (const fighter of story.stashedCombatants) {
    const owner = actors[fighter.owner]
    await api.saveWorkshopCombatant(owner.id, fighter)
  }
  for (const group of story.groups.filter(g => g.status === 'stashed' && g.combatantIds.length)) {
    await api.setGroupCombatants(actors[group.owner].id, group.id, group.combatantIds)
  }

  // Helpers that mirror the app's exact save flows.
  async function createAndJoinLobby(code, hostKey, playerKeys, settings) {
    const host = actors[hostKey]
    let room = {
      id: code,
      code,
      host: host.id,
      seriesOwnerId: host.id,
      phase: 'lobby',
      players: [seat(host, 0)],
      combatants: {},
      rounds: [],
      currentRound: 0,
      createdAt: now(),
      settings: normalizeRoomSettings(settings),
    }
    room = await api.saveRoom(host.id, room)
    for (let i = 1; i < playerKeys.length; i++) {
      const player = actors[playerKeys[i]]
      room = await api.saveRoom(player.id, { ...room, players: [...room.players, seat(player, i)] })
    }
    return room
  }

  async function lockDraft(room, playerKey, entries) {
    const player = actors[playerKey]
    const label = ownerLabel(player.name, player.isGuest)
    const names = entries.map(e => e.name)
    const bios = entries.map(e => e.bio)
    const globalIds = entries.map(e => e.id)
    const traps = entries.map(e => e.trapTarget || null)

    const myPrevWinners = room.prevWinners?.[player.id] || []
    if (myPrevWinners.length > 0 && !areAllPrevWinnersPlaced(myPrevWinners, names, globalIds)) {
      throw new Error(`Room ${room.code}: ${playerKey} did not place all returning champions.`)
    }

    const { combatants: myList } = prepareDraftLock({ names, bios, globalIds, traps }, player.id, label, [], nextId)
    const conflicts = findConflictingDraftSlots(myList, room.combatants, player.id, {
      prevWinners: room.prevWinners,
      players: room.players,
    })
    if (conflicts.length > 0) {
      throw new Error(`Room ${room.code}: ${playerKey} has conflicting draft slots ${conflicts.join(', ')}.`)
    }

    for (let i = 0; i < myList.length; i++) {
      if (entries[i].returning) continue
      const c = myList[i]
      await api.upsertDraftCombatant(player.id, { id: c.id, name: c.name, bio: c.bio, ownerName: label })
    }

    const { rosterSize } = normalizeRoomSettings(room.settings)
    const nextCombatants = { ...room.combatants, [player.id]: myList }
    const nextRoom = { ...room, combatants: nextCombatants }
    if (isDraftComplete(room.players, nextCombatants, rosterSize)) nextRoom.phase = 'battle'
    return api.saveRoom(player.id, nextRoom)
  }

  async function openRound(room, arenaSnapshot) {
    const roundNum = room.currentRound + 1
    const combatants = matchupForRound(room, roundNum)
    const newRound = {
      id: nextId(),
      number: roundNum,
      combatants,
      picks: {},
      winner: null,
      createdAt: now(),
      arena: arenaSnapshot,
    }
    return api.saveRoom(room.host, {
      ...room,
      phase: 'voting',
      currentRound: roundNum,
      rounds: [...room.rounds, newRound],
    })
  }

  async function applyRoundInteractions(room, { picks = {}, reactions = [], chat = [] }) {
    let current = room
    const rdIdx = current.currentRound - 1
    const roundId = current.rounds[rdIdx].id

    for (const [playerKey, fighterId] of Object.entries(picks)) {
      current = await api.pickRound(actors[playerKey].id, current.id, roundId, fighterId)
    }

    for (const { by, target, emoji } of reactions) {
      const actor = actors[by]
      const rd = { ...current.rounds[rdIdx] }
      rd.playerReactions = toggleReaction(rd.playerReactions, actor.id, target, emoji)
      const rounds = [...current.rounds]
      rounds[rdIdx] = rd
      current = await api.saveRoom(actor.id, { ...current, rounds })
    }

    for (const { by, text } of chat) {
      const actor = actors[by]
      const rd = { ...current.rounds[rdIdx] }
      rd.chat = [...(rd.chat || []), { playerId: actor.id, playerName: actor.name, text, ts: now() }]
      const rounds = [...current.rounds]
      rounds[rdIdx] = rd
      current = await api.saveRoom(actor.id, { ...current, rounds })
    }

    return current
  }

  async function resolveRound(room, outcome) {
    const rdIdx = room.currentRound - 1
    const rd = room.rounds[rdIdx]
    const hostId = room.host

    if (outcome.type === 'win') {
      const winner = rd.combatants.find(c => c.id === outcome.winnerId)
      if (!winner) throw new Error(`Winner ${outcome.winnerId} not in round ${rd.number}`)
      const updatedRound = {
        ...rd,
        winner,
        resolvedAt: now(),
        picks: { ...(rd.picks || {}), [hostId]: outcome.winnerId },
      }
      const rounds = [...room.rounds]
      rounds[rdIdx] = updatedRound
      const combatants = applyWinner(room, updatedRound, outcome.winnerId)
      return api.saveRoom(hostId, { ...room, rounds, combatants, phase: 'battle' })
    }

    if (outcome.type === 'evolution') {
      const author = actors[outcome.author]
      const winner = rd.combatants.find(c => c.id === outcome.winnerId)
      if (!winner) throw new Error(`Winner ${outcome.winnerId} not in round ${rd.number}`)
      const opponent = rd.combatants.find(c => c.id !== outcome.winnerId)
      const globalWinner = await api.getCombatant(winner.id)
      const lineage = {
        rootId: globalWinner?.lineage?.rootId || winner.id,
        parentId: winner.id,
        generation: (globalWinner?.lineage?.generation || 0) + 1,
        bornFrom: {
          opponentName: opponent?.name || null,
          opponentId: opponent?.id || null,
          roundNumber: rd.number,
          gameCode: room.code,
          parentName: winner.name,
        },
      }
      const variantBio = outcome.variant.bio || winner.bio || ''
      const variant = {
        id: outcome.variant.id,
        name: outcome.variant.name,
        bio: variantBio,
        ownerId: winner.ownerId,
        ownerName: winner.ownerName,
        lineage,
      }
      const finalCombatants = applyWinner(room, { ...rd, winner }, outcome.winnerId)
      const finalRound = buildEvolutionRound(
        rd,
        outcome.winnerId,
        outcome.variant.id,
        outcome.variant.name,
        variantBio,
        author.id,
        hostId,
      )
      const rounds = [...room.rounds]
      rounds[rdIdx] = finalRound
      return api.saveRoomVariant(hostId, { ...room, rounds, combatants: finalCombatants, phase: 'battle' }, variant)
    }

    if (outcome.type === 'draw') {
      const updatedRound = { ...rd, draw: { combatantIds: outcome.combatantIds }, winner: null, resolvedAt: now() }
      if (outcome.drawOutcome === 'all_advance') updatedRound.drawOutcome = 'all_advance'
      const rounds = [...room.rounds]
      rounds[rdIdx] = updatedRound
      const combatants = applyDraw(room, updatedRound)
      return api.saveRoom(hostId, { ...room, rounds, combatants, phase: 'battle' })
    }

    if (outcome.type === 'merge') {
      const primaryOwner = actors[outcome.primaryOwner]
      const author = actors[outcome.author]
      const parents = outcome.fromIds
        .map(id => rd.combatants.find(c => c.id === id && c.ownerId === primaryOwner.id) || rd.combatants.find(c => c.id === id))
        .filter(Boolean)
      const primaryParent = parents.find(c => c.ownerId === primaryOwner.id) || parents[0]
      const coParents = parents.filter(c => c.id !== primaryParent.id)

      const globalParents = await Promise.all(parents.map(c => api.getCombatant(c.id)))
      const globalPrimary = globalParents.find(g => g?.id === primaryParent.id)
      const maxGen = Math.max(...globalParents.map(g => g?.lineage?.generation || 0))
      const lineage = {
        rootId: globalPrimary?.lineage?.rootId || primaryParent.id,
        parentId: primaryParent.id,
        coParentIds: coParents.map(c => c.id),
        generation: maxGen + 1,
        bornFrom: {
          type: 'merge',
          parentNames: parents.map(c => c.name),
          parentIds: outcome.fromIds,
          roundNumber: rd.number,
          gameCode: room.code,
          parentName: primaryParent.name,
          opponentName: null,
        },
      }
      const variantBio = outcome.variant.bio || ''
      const variant = {
        id: outcome.variant.id,
        name: outcome.variant.name,
        bio: variantBio,
        ownerId: primaryParent.ownerId,
        ownerName: primaryParent.ownerName,
        lineage,
      }
      const merge = {
        fromIds: outcome.fromIds,
        fromNames: parents.map(c => c.name),
        toId: outcome.variant.id,
        toName: outcome.variant.name,
        toBio: variantBio,
        primaryOwnerId: primaryParent.ownerId,
        primaryOwnerName: primaryParent.ownerName,
        coOwnerIds: coParents.map(c => c.ownerId),
        coOwnerNames: coParents.map(c => c.ownerName),
        authorId: author.id,
        mergeNote: outcome.mergeNote || null,
      }
      const updatedRound = {
        ...rd,
        draw: { combatantIds: outcome.fromIds },
        drawOutcome: 'all_advance',
        merge,
        winner: null,
        resolvedAt: now(),
      }
      const rounds = [...room.rounds]
      rounds[rdIdx] = updatedRound
      const combatants = applyMerge(room, updatedRound)
      return api.saveRoomVariant(hostId, { ...room, rounds, combatants, phase: 'battle' }, variant)
    }

    throw new Error('Unknown outcome type: ' + outcome.type)
  }

  // 5. Series Game 1 (SER1).
  const seriesSettings = {
    ...story.series.settings,
    arenaConfig: { playlistId, playlistName: story.playlist.name },
  }
  let ser1 = await createAndJoinLobby(story.series.game1.code, story.series.host, story.series.players, seriesSettings)
  ser1 = await api.saveRoom(actors[story.series.host].id, { ...ser1, phase: 'draft' })
  for (const playerKey of story.series.players) {
    ser1 = await lockDraft(ser1, playerKey, story.series.game1.drafts[playerKey])
  }

  // Populate published group now that SER1 combatants exist, before Round 1 starts.
  for (const group of story.groups.filter(g => g.status === 'published' && g.combatantIds.length)) {
    await api.setGroupCombatants(actors[group.owner].id, group.id, group.combatantIds)
  }

  for (let i = 0; i < story.series.game1.rounds.length; i++) {
    const rdSpec = story.series.game1.rounds[i]
    const arena = playlistSnapshots[i % playlistSnapshots.length]
    ser1 = await openRound(ser1, arena)
    ser1 = await applyRoundInteractions(ser1, rdSpec)
    ser1 = await resolveRound(ser1, rdSpec.outcome)
  }

  // Optional MVP ballot for SER1.
  if (story.series.game1.mvpBallot) {
    const ballot = story.series.game1.mvpBallot
    ser1 = await api.openRoomBallot(actors[story.series.host].id, ser1, 'mvp', ballot.pool)
    const awardId = ser1.mvpVote.awardId
    for (const vote of ballot.votes) {
      await api.submitBallot(actors[vote.by].id, awardId, 'nomination', vote.nomineeId)
    }
  }

  // 6. Continue series to Game 2 (SER2).
  const { newRoom: ser2Draft } = prepareNextGame(ser1, {
    newRoomCode: story.series.game2.code,
    hostId: actors[story.series.host].id,
    now: now(),
  })
  let ser2 = await api.continueSeries(actors[story.series.host].id, ser1, ser2Draft)
  for (const playerKey of story.series.players) {
    ser2 = await lockDraft(ser2, playerKey, story.series.game2.drafts[playerKey])
  }

  for (let i = 0; i < story.series.game2.rounds.length; i++) {
    const rdSpec = story.series.game2.rounds[i]
    const arena = playlistSnapshots[i % playlistSnapshots.length]
    ser2 = await openRound(ser2, arena)
    ser2 = await applyRoundInteractions(ser2, rdSpec)
    ser2 = await resolveRound(ser2, rdSpec.outcome)
  }
  ser2 = await api.saveRoom(actors[story.series.host].id, { ...ser2, phase: 'ended' })

  // 7. Super Host curation & arena likes (all SER1/SER2 arenas and combatants are now published).
  const curator = actors[story.curation.by]
  for (const arena of story.arenas.filter(a => a.pools?.length)) {
    await api.setArenaPools(curator.id, arena.id, arena.pools)
  }
  for (const item of story.curation.combatantTags) {
    await api.setCombatantTags(curator.id, item.id, item.tags)
  }
  for (const item of story.curation.hallOfFame) {
    await api.inductHoF(curator.id, item.id, item.note)
  }
  for (const { by, arenaIds } of story.curation.arenaLikes) {
    for (const arenaId of arenaIds) await api.likeArena(actors[by].id, arenaId)
  }

  // 8. Live game stopped mid-round (LIVE).
  const liveArenaSnap = buildArenaSnapshot(arenaById[story.liveGame.arenaId])
  const liveSettings = {
    ...story.liveGame.settings,
    arenaConfig: { arenaId: story.liveGame.arenaId, arenaSnapshot: liveArenaSnap },
  }
  let live = await createAndJoinLobby(story.liveGame.code, story.liveGame.host, story.liveGame.players, liveSettings)
  live = await api.saveRoom(actors[story.liveGame.host].id, { ...live, phase: 'draft' })
  for (const playerKey of story.liveGame.players) {
    live = await lockDraft(live, playerKey, story.liveGame.drafts[playerKey])
  }
  for (const rdSpec of story.liveGame.completedRounds) {
    live = await openRound(live, liveArenaSnap)
    live = await applyRoundInteractions(live, rdSpec)
    live = await resolveRound(live, rdSpec.outcome)
  }
  live = await openRound(live, liveArenaSnap)
  live = await applyRoundInteractions(live, story.liveGame.openRound)

  // 9. Open public lobby (OPEN).
  const open = await createAndJoinLobby(
    story.openLobby.code,
    story.openLobby.host,
    story.openLobby.players,
    story.openLobby.settings,
  )

  // 10. Draft in progress with 1 player still to lock in (DRFT).
  let draft = await createAndJoinLobby(
    story.draftGame.code,
    story.draftGame.host,
    story.draftGame.players,
    story.draftGame.settings,
  )
  draft = await api.saveRoom(actors[story.draftGame.host].id, { ...draft, phase: 'draft' })
  for (const [playerKey, entries] of Object.entries(story.draftGame.lockedDrafts)) {
    draft = await lockDraft(draft, playerKey, entries)
  }

  return { actors, playlistId, rooms: { ser1, ser2, live, open, draft } }
}

// ─── CLI entrypoint ───────────────────────────────────────────────────────────

async function main() {
  const frontendPath = resolve(root, '.env.local')
  const adminPath = resolve(root, 'supabase/functions/.env')
  if (!existsSync(frontendPath)) {
    throw new Error('Missing .env.local. Run npm run dev:setup first.')
  }
  if (!existsSync(adminPath)) {
    throw new Error('Missing supabase/functions/.env. Run npm run dev:setup first.')
  }
  const config = parseLocalConfig(readFileSync(frontendPath, 'utf8'), readFileSync(adminPath, 'utf8'))
  const api = makeSupabaseApi(config)

  await checkExistingSeedData(STORY, api)
  const adminToken = STORY.players.some(p => p.superHost) ? await api.verifyAdmin() : null
  try {
    await playStory(STORY, api, { adminToken })
  } catch (error) {
    throw new Error(
      `Seeding stopped partway through: ${error.message}\n` +
      'Partial seed data may remain in the local database. Run npm run supabase:reset to start clean.',
    )
  }
  process.stdout.write(formatSummary(STORY))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('\n' + error.message)
    process.exitCode = 1
  })
}
