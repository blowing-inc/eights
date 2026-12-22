// Smoke-test the real local API. This deliberately refuses non-local URLs.
import assert from 'node:assert/strict'
import { recalcStatsFromRooms, diffStats } from '../src/adminLogic.js'
import { computeGameAutoAwards, computeSeriesAutoAwards, computeSeasonAutoAwards } from '../src/awards.js'
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { createSessionFetch } from '../src/sessionFetch.js'
import { applyMerge, applyWinner, buildEvolutionRound } from '../src/gameLogic.js'

const url = process.env.SUPABASE_URL
const key = process.env.SUPABASE_ANON_KEY
if (!url || !key || !['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname)) {
  throw new Error('Set SUPABASE_URL and SUPABASE_ANON_KEY for the local Supabase stack')
}
const client = createClient(url, key, { auth: { persistSession: false } })
async function call(name, params = {}) {
  const { data, error } = await client.rpc(name, params)
  if (error) throw error
  return data
}

const suffix = randomUUID().replaceAll('-', '').slice(0, 12)
const host = await call('eights_guest_session')
const guest = await call('eights_guest_session')
const username = `test-${suffix}`
const profile = await call('eights_register', { p_token: host.token, p_username: username, p_pin: '12345' })
assert.equal(profile.id, host.id)
const hostClient = createClient(url, key, { global: { fetch: createSessionFetch(url, { getItem: () => host.token }) }, auth: { persistSession: false } })
const ownUpdate = await hostClient.from('users').update({ favorite_combatant_name: 'test' }).eq('id', host.id).select('id')
assert.ifError(ownUpdate.error)
assert.equal(ownUpdate.data.length, 1)
const roleUpdate = await hostClient.from('users').update({ is_super_host: true }).eq('id', host.id)
assert.ok(roleUpdate.error)
const anonymousUpdate = await client.from('users').update({ favorite_combatant_name: 'bad' }).eq('id', host.id).select('id')
assert.ifError(anonymousUpdate.error)
assert.equal(anonymousUpdate.data.length, 0)
const arenaId = `ARENA${suffix}`
const arena = await hostClient.from('arenas').insert({ id: arenaId, name: 'Test arena', owner_id: host.id, owner_name: username })
assert.ifError(arena.error)
const reaction = await hostClient.from('arena_reactions').insert({ arena_id: arenaId, user_id: host.id, reaction: 'like' })
assert.ifError(reaction.error)
const forged = await client.from('arena_reactions').insert({ arena_id: arenaId, user_id: guest.id, reaction: 'dislike' })
assert.ok(forged.error)
const login = await call('eights_login', { p_username: username, p_pin: '12345' })
assert.equal(login.id, host.id)
assert.equal((await call('eights_session', { p_token: login.token })).id, host.id)

const id = `TEST${suffix}`
const room = { id, host: host.id, players: [{ id: host.id }, { id: guest.id, isGuest: true }] }
assert.equal((await hostClient.rpc('eights_save_room_authorized', { p_id: id, p_data: room, p_expected_revision: null })).data, 0)
const guestClient = createClient(url, key, { global: { fetch: createSessionFetch(url, { getItem: () => guest.token }) }, auth: { persistSession: false } })
// Supabase Auth grants the authenticated database role. It must never confer
// an Eights identity or bypass the room and admin RPC guards.
const authClient = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
const anonymous = await authClient.auth.signInAnonymously()
assert.ifError(anonymous.error)
assert.equal(anonymous.data.user.is_anonymous, true)
assert.ok((await authClient.from('rooms').update({ data: {} }).eq('id', id)).error)
assert.ok((await authClient.rpc('eights_admin_reset_pin', { p_username: username, p_pin: '98765' })).error)
assert.equal((await authClient.rpc('eights_current_actor')).data, null)
assert.ifError((await authClient.auth.signOut()).error)
const recoveryArgs = { p_token: host.token, p_room_id: id, p_guest_id: guest.id }
const issue = (args = recoveryArgs) => call('eights_issue_guest_recovery', args)
const redeem = (link, roomId = id) => call('eights_redeem_guest_recovery', { p_room_id: roomId, p_recovery_token: link.token })
const revoke = (args = recoveryArgs) => call('eights_revoke_guest_recovery', args)
const session = actor => call('eights_session', { p_token: actor.token })
assert.ok((await issue()).error, 'A roster entry alone cannot authorize guest recovery')
assert.equal((await guestClient.rpc('eights_room_heartbeat', { p_room_id: id })).data.host_id, host.id)
assert.ok((await issue({ ...recoveryArgs, p_token: guest.token })).error)
const link = await issue()
assert.ok(link.token)
assert.ok((await redeem(link, 'wrong-room')).error)
const restored = await redeem(link)
assert.equal(restored.id, guest.id)
assert.ok((await redeem(link)).error)
assert.equal(await revoke({ ...recoveryArgs, p_token: guest.token }), false)
assert.equal((await session(restored)).id, guest.id)
const secondRoom = 'SECOND' + suffix
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: secondRoom, p_data: { ...room, id: secondRoom }, p_expected_revision: null })).error)
assert.equal((await guestClient.rpc('eights_room_heartbeat', { p_room_id: secondRoom })).data.host_id, host.id)
const other = await redeem(await issue({ ...recoveryArgs, p_room_id: secondRoom }), secondRoom)
const alsoRestored = await redeem(await issue())
const pending = await issue()
assert.equal(await revoke(), true)
assert.ok((await redeem(pending)).error)
assert.equal(await session(restored), null)
assert.equal(await session(alsoRestored), null)
assert.equal((await session(other)).id, guest.id)
assert.equal((await session(guest)).id, guest.id)
assert.equal(await revoke(), false)
const raceLink = await issue()
const [raced, revoked] = await Promise.all([redeem(raceLink), revoke()])
assert.equal(revoked, true)
if (raced.token) assert.equal(await session(raced), null)
assert.ok((await redeem(raceLink)).error)
const secondArgs = { ...recoveryArgs, p_room_id: secondRoom }
assert.equal(await revoke(secondArgs), true)
assert.equal(await session(other), null)
const converting = await call('eights_guest_session')
const conversionId = 'CONVERT' + suffix
const conversionRoom = { id: conversionId, host: host.id, players: [{ id: host.id }, { id: converting.id, isGuest: true }] }
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: conversionId, p_data: conversionRoom, p_expected_revision: null })).error)
const convertingClient = createClient(url, key, { global: { fetch: createSessionFetch(url, { getItem: () => converting.token }) }, auth: { persistSession: false } })
assert.equal((await convertingClient.rpc('eights_room_heartbeat', { p_room_id: conversionId })).data.host_id, host.id)
const conversionArgs = { ...recoveryArgs, p_room_id: conversionId, p_guest_id: converting.id }
const recoveredDevice = await redeem(await issue(conversionArgs), conversionId)
assert.equal(recoveredDevice.id, converting.id)
const unused = await issue(conversionArgs)
assert.ok(unused.token)
assert.equal((await call('eights_register', { p_token: recoveredDevice.token, p_username: conversionId, p_pin: '12345' })).id, converting.id)
assert.equal(await session(converting), null)
assert.ok((await redeem(unused, conversionId)).error)
assert.ok((await issue(conversionArgs)).error)
assert.equal(await revoke(conversionArgs), false)
assert.equal((await session(recoveredDevice)).username, conversionId)
assert.equal((await hostClient.rpc('eights_save_room_authorized', { p_id: id, p_data: room, p_expected_revision: 0 })).data, 1)
assert.ok((await hostClient.rpc('eights_save_room_authorized', { p_id: id, p_data: room, p_expected_revision: 0 })).error)
assert.ok((await client.rpc('save_room', { p_id: id, p_data: room, p_expected_revision: 1 })).error)
assert.ok((await client.from('rooms').update({ data: room }).eq('id', id)).error)
const forgedArena = await guestClient.from('arenas').insert({ id: `${arenaId}-forged`, name: 'Forged', owner_id: host.id, owner_name: username })
assert.ok(forgedArena.error)
const otherArenaEdit = await guestClient.from('arenas').update({ name: 'Not mine' }).eq('id', arenaId).select('id')
assert.ifError(otherArenaEdit.error)
assert.equal(otherArenaEdit.data.length, 0)
const playlist = await hostClient.from('arena_playlists').insert({ name: 'Test playlist', owner_id: host.id, owner_name: username }).select('id').single()
assert.ifError(playlist.error)
const slot = await hostClient.from('arena_playlist_slots').insert({ playlist_id: playlist.data.id, arena_id: arenaId, position: 1 })
assert.ifError(slot.error)
const replaced = await hostClient.rpc('eights_replace_playlist_slots', { p_playlist_id: playlist.data.id, p_arena_ids: [arenaId, `${arenaId}-2`] })
assert.ifError(replaced.error)
const forbiddenReplace = await guestClient.rpc('eights_replace_playlist_slots', { p_playlist_id: playlist.data.id, p_arena_ids: [] })
assert.ok(forbiddenReplace.error)
const publishPlaylist = await hostClient.from('arena_playlists').update({ status: 'published' }).eq('id', playlist.data.id)
assert.ifError(publishPlaylist.error)
const rejectedPlaylistDelete = await hostClient.rpc('eights_delete_stashed_playlist', { p_id: playlist.data.id })
assert.ifError(rejectedPlaylistDelete.error)
assert.equal(rejectedPlaylistDelete.data, false)
const retainedSlots = await hostClient.from('arena_playlist_slots').select('id').eq('playlist_id', playlist.data.id)
assert.equal(retainedSlots.data.length, 2)
const otherSlotDelete = await guestClient.from('arena_playlist_slots').delete().eq('playlist_id', playlist.data.id).select('id')
assert.ifError(otherSlotDelete.error)
assert.equal(otherSlotDelete.data.length, 0)
const groupId = `GROUP${suffix}`
const oldTag = `old-${suffix}`
const newTag = `new-${suffix}`
const group = await hostClient.from('groups').insert({ id: groupId, name: 'Test group', owner_id: host.id, owner_name: username, tags: [oldTag] })
assert.ifError(group.error)
const fighterId = `FIGHTER${suffix}`
const fighter = await hostClient.from('combatants').insert({ id: fighterId, name: 'Test fighter', owner_id: host.id, owner_name: username })
assert.ifError(fighter.error)
const borrowedFighter = await guestClient.rpc('eights_upsert_own_draft_combatant', { p_id: fighterId, p_name: 'Borrowed and renamed', p_bio: '', p_owner_id: guest.id, p_owner_name: 'Guest' })
assert.ifError(borrowedFighter.error)
assert.equal(borrowedFighter.data, false)
const retainedFighter = await client.from('combatants').select('name,owner_id').eq('id', fighterId).single()
assert.equal(retainedFighter.data.name, 'Test fighter')
assert.equal(retainedFighter.data.owner_id, host.id)
assert.ok((await guestClient.rpc('eights_upsert_own_draft_combatant', { p_id: `FORGED${suffix}`, p_name: 'Forged', p_bio: '', p_owner_id: host.id, p_owner_name: username })).error)
const guestFighterId = `GUESTFIGHTER${suffix}`
assert.equal((await guestClient.rpc('eights_upsert_own_draft_combatant', { p_id: guestFighterId, p_name: 'Guest fighter', p_bio: '', p_owner_id: guest.id, p_owner_name: 'Guest' })).data, true)
assert.ok((await guestClient.from('combatants').insert({ id: `FORGEOWNER${suffix}`, name: 'Forged', owner_id: host.id, owner_name: username })).error)
const unauthorizedFighterEdit = await guestClient.from('combatants').update({ name: 'Not mine' }).eq('id', fighterId).select('id')
assert.ifError(unauthorizedFighterEdit.error)
assert.equal(unauthorizedFighterEdit.data.length, 0)
assert.ok((await guestClient.from('combatants').update({ wins: 999 }).eq('id', guestFighterId)).error)
assert.equal((await guestClient.from('combatants').update({ bio: 'Owned edit' }).eq('id', guestFighterId).select('id')).data.length, 1)
assert.equal((await guestClient.rpc('eights_delete_stashed_combatant', { p_id: fighterId })).data, false)
const disposableId = `DELETE${suffix}`
assert.ifError((await guestClient.from('combatants').insert({ id: disposableId, name: 'Disposable', owner_id: guest.id, owner_name: 'Guest' })).error)
const guestGroupId = `GUESTGROUP${suffix}`
assert.ifError((await guestClient.from('groups').insert({ id: guestGroupId, name: 'Guest group', owner_id: guest.id, owner_name: 'Guest' })).error)
const workshopPlayer = await call('eights_guest_session')
assert.equal((await call('eights_register', { p_token: workshopPlayer.token, p_username: `workshop-${suffix}`, p_pin: '12345' })).id, workshopPlayer.id)
const workshopClient = createClient(url, key, { global: { fetch: createSessionFetch(url, { getItem: () => workshopPlayer.token }) }, auth: { persistSession: false } })
const workshopGroupId = `WORKSHOPGROUP${suffix}`
assert.ifError((await workshopClient.from('groups').insert({ id: workshopGroupId, name: 'Workshop group', owner_id: workshopPlayer.id, owner_name: 'Workshop player' })).error)
const workshopId = `WORKSHOP${suffix}`
const workshopSave = { p_id: workshopId, p_name: 'Workshop fighter', p_bio: 'Original', p_tags: [], p_group_ids: [workshopGroupId], p_create: true, p_status: 'stashed', p_bio_history: [] }
assert.ok((await workshopClient.rpc('eights_save_workshop_combatant', { ...workshopSave, p_group_ids: [`MISSING${suffix}`] })).error)
assert.ok((await workshopClient.rpc('eights_save_workshop_combatant', { ...workshopSave, p_group_ids: [groupId] })).error)
assert.equal((await client.from('combatants').select('id').eq('id', workshopId)).data.length, 0)
assert.ifError((await workshopClient.rpc('eights_save_workshop_combatant', workshopSave)).error)
assert.equal((await client.from('combatant_groups').select('group_id').eq('combatant_id', workshopId)).data[0].group_id, workshopGroupId)
assert.ok((await workshopClient.rpc('eights_save_workshop_combatant', { ...workshopSave, p_create: false, p_name: 'Failed edit', p_group_ids: [`MISSING${suffix}`] })).error)
assert.equal((await client.from('combatants').select('name').eq('id', workshopId).single()).data.name, 'Workshop fighter')
assert.equal((await client.from('combatant_groups').select('group_id').eq('combatant_id', workshopId)).data[0].group_id, workshopGroupId)
assert.ifError((await workshopClient.rpc('eights_save_workshop_combatant', { ...workshopSave, p_create: false, p_name: 'Saved edit', p_group_ids: [], p_expected_version: 0 })).error)
assert.equal((await workshopClient.rpc('eights_save_workshop_combatant', { ...workshopSave, p_create: false, p_name: 'Stale edit', p_group_ids: [], p_expected_version: 0 })).error.details, 'stale')
assert.equal((await workshopClient.from('combatants').update({ name: 'Stale edit' }).eq('id', workshopId).eq('text_version', 0).select('id')).data.length, 0)
assert.ok((await workshopClient.from('combatants').update({ text_version: 0 }).eq('id', workshopId)).error)
assert.equal((await client.from('combatants').select('name').eq('id', workshopId).single()).data.name, 'Saved edit')
assert.equal((await client.from('combatant_groups').select('group_id').eq('combatant_id', workshopId)).data.length, 0)
assert.ok((await workshopClient.rpc('eights_save_workshop_combatant', { ...workshopSave, p_id: fighterId, p_create: false })).error)
assert.ifError((await guestClient.rpc('eights_replace_combatant_groups', { p_combatant_id: disposableId, p_group_ids: [guestGroupId] })).error)
assert.equal((await guestClient.rpc('eights_delete_stashed_combatant', { p_id: disposableId })).data, true)
assert.equal((await client.from('combatant_groups').select('combatant_id').eq('combatant_id', disposableId)).data.length, 0)
const mvpRoomId = `MVPROOM${suffix}`
const mvpRoom = { id: mvpRoomId, code: mvpRoomId, host: host.id, phase: 'battle', players: [{ id: host.id }, { id: guest.id }],
  combatants: { [guest.id]: [{ id: guestFighterId, name: 'Guest fighter' }], [host.id]: [{ id: fighterId, name: 'Test fighter' }] },
  currentRound: 1, rounds: [{ id: 'draw', draw: { combatantIds: [guestFighterId, fighterId] } }] }
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: mvpRoomId, p_data: mvpRoom, p_expected_revision: null })).error)
const openBallot = (db, roomId = mvpRoomId, revision = 0, kind = 'mvp', pool = 'full') =>
  db.rpc('eights_open_room_ballot', { p_room_id: roomId, p_revision: revision, p_kind: kind, p_pool: pool })
const submit = (db, awardId, nominee = null, phase = 'nomination', close = false) =>
  db.rpc('eights_submit_ballot', { p_award_id: awardId, p_phase: phase, p_nominee_id: nominee, p_close: close })
const picks = async (db, awardId) => {
  const { data, error } = await db.from('votes').select('*').eq('award_id', awardId)
  assert.ifError(error)
  return data
}
assert.ok((await openBallot(guestClient)).error)
assert.ok((await openBallot(hostClient, mvpRoomId, 0, 'mvp', 'winners')).error)
const opening = await Promise.all([openBallot(hostClient), openBallot(hostClient)])
assert.equal(opening.filter(r => !r.error).length, 1, JSON.stringify(opening.map(r => r.error)))
const opened = opening.find(r => r.data).data
const mvpAwardId = opened.mvpVote.awardId
assert.equal(opened._revision, 1)
assert.ok((await hostClient.from('awards').update({ recipient_id: fighterId }).eq('id', mvpAwardId)).error)
assert.ok((await guestClient.from('votes').insert({ id: suffix, award_id: mvpAwardId, voter_id: host.id, voter_name: username,
  nominee_id: fighterId, nominee_name: 'Fake', nominee_type: 'combatant', phase: 'nomination' })).error)
assert.ok((await submit(client, mvpAwardId, fighterId)).error)
assert.ok((await submit(guestClient, mvpAwardId, null, 'nomination', true)).error)
assert.ok((await submit(guestClient, mvpAwardId, 'invalid')).error)
assert.ok((await hostClient.rpc('eights_save_room_authorized', { p_id: mvpRoomId, p_data: { ...opened, phase: 'ended' }, p_expected_revision: 1 })).error)
const nominations = await Promise.all([submit(hostClient, mvpAwardId, guestFighterId), submit(guestClient, mvpAwardId, fighterId)])
for (const response of nominations) assert.ifError(response.error)
assert.ok(nominations.some(r => r.data.ballot_state.phase === 'runoff'))
assert.equal((await picks(client, mvpAwardId)).length, 0)
assert.deepEqual((await picks(guestClient, mvpAwardId)).map(v => v.voter_id), [guest.id])
const nested = await guestClient.from('awards').select('*, votes(voter_id,nominee_name,phase)').eq('id', mvpAwardId).single()
assert.ifError(nested.error)
assert.deepEqual(nested.data.votes.map(v => v.voter_id), [guest.id])
assert.ok((await submit(hostClient, mvpAwardId, fighterId)).error)
const duplicate = await Promise.all([1,2].map(() => submit(guestClient, mvpAwardId, fighterId, 'runoff')))
assert.equal(duplicate.filter(r => !r.error).length, 1)
assert.ok((await submit(guestClient, mvpAwardId, null, 'runoff')).error)
const finalVote = await submit(hostClient, mvpAwardId, guestFighterId, 'runoff')
assert.ifError(finalVote.error)
assert.equal(finalVote.data.result.length, 2)
assert.equal((await picks(client, mvpAwardId)).length, 4)
assert.ok((await submit(hostClient, mvpAwardId, null, 'runoff', true)).error)
const coAwards = await client.from('awards').select('*').eq('scope_id', mvpRoomId)
assert.deepEqual(coAwards.data.map(a => a.recipient_id).sort(), [guestFighterId, fighterId].sort())
const mvpFighter = await client.from('combatants').select('mvp_record').eq('id', guestFighterId).single()
assert.deepEqual(mvpFighter.data.mvp_record, [{ gameCode: mvpRoomId, voteShare: 50, coMvp: true }])
const undoMvp = { ...opened, currentRound: 0, rounds: [] }
delete undoMvp.mvpVote
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: mvpRoomId, p_data: undoMvp, p_expected_revision: 1 })).error)
assert.deepEqual((await client.from('awards').select('id').eq('scope_id', mvpRoomId)).data, [])
assert.deepEqual(await picks(hostClient, mvpAwardId), [])
for (const fid of [guestFighterId, fighterId]) {
  assert.deepEqual((await client.from('combatants').select('mvp_record').eq('id', fid).single()).data.mvp_record, [])
}
const statsRoomId = `STATS${suffix}`
const statsRound = { id: `ROUND${suffix}`, combatants: [{ id: fighterId }, { id: guestFighterId }], winner: null,
  playerReactions: { [host.id]: { [guestFighterId]: 'heart' } } }
const statsRoom = { id: statsRoomId, host: host.id, phase: 'voting', currentRound: 1, players: [{ id: host.id }, { id: guest.id }], rounds: [statsRound], combatants: {} }
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: statsRoomId, p_data: statsRoom, p_expected_revision: null })).error)
const pickId = 'PICK' + suffix
const pickRoom = { ...statsRoom, id: pickId }
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: pickId, p_data: pickRoom, p_expected_revision: null })).error)
const pick = (db, fighter, roundId = statsRound.id) => db.rpc('eights_pick_round', {
  p_room_id: pickId, p_round_id: roundId, p_fighter_id: fighter,
})
assert.ok((await pick(client, fighterId)).error)
assert.ok((await pick(guestClient, fighterId, 'old-round')).error)
assert.ok((await pick(guestClient, 'not-playing')).error)
const simultaneous = await Promise.all([pick(hostClient, fighterId), pick(guestClient, guestFighterId)])
for (const response of simultaneous) assert.ifError(response.error)
const latestPick = simultaneous.find(r => r.data._revision === 2).data
assert.deepEqual(latestPick.rounds[0].picks, { [host.id]: fighterId, [guest.id]: guestFighterId })
const forgedPick = { ...latestPick, rounds: [{ ...statsRound, picks: { [host.id]: fighterId, [guest.id]: fighterId } }] }
assert.ok((await hostClient.rpc('eights_save_room_authorized', { p_id: pickId, p_data: forgedPick, p_expected_revision: 2 })).error)
assert.ok((await guestClient.rpc('eights_save_room_authorized', { p_id: pickId, p_data: pickRoom, p_expected_revision: 2 })).error)
assert.ifError((await pick(guestClient, fighterId)).error)
assert.ok((await pick(client, null)).error)
assert.ok((await pick(guestClient, null, 'old-round')).error)
const withdrawn = await pick(guestClient, null)
assert.ifError(withdrawn.error)
assert.deepEqual(withdrawn.data.rounds[0].picks, { [host.id]: fighterId })
const pendingStats = await client.from('combatants').select('losses,reactions_heart').eq('id', guestFighterId).single()
assert.deepEqual(pendingStats.data, { losses: 0, reactions_heart: 0 })
const resolvedStatsRoom = { ...statsRoom, phase: 'battle', rounds: [{ ...statsRound, winner: { id: guestFighterId } }] }
assert.equal((await hostClient.rpc('eights_save_room_authorized', { p_id: statsRoomId, p_data: resolvedStatsRoom, p_expected_revision: 0 })).data, 1)
const statsWinner = await client.from('combatants').select('wins,reactions_heart').eq('id', guestFighterId).single()
assert.deepEqual(statsWinner.data, { wins: 1, reactions_heart: 1 })
assert.equal((await client.from('combatants').select('losses').eq('id', fighterId).single()).data.losses, 1)
assert.ok((await hostClient.rpc('eights_save_room_authorized', { p_id: statsRoomId, p_data: resolvedStatsRoom, p_expected_revision: 0 })).error)
const undoneStatsRoom = { ...resolvedStatsRoom, currentRound: 0, rounds: [] }
assert.equal((await hostClient.rpc('eights_save_room_authorized', { p_id: statsRoomId, p_data: undoneStatsRoom, p_expected_revision: 1 })).data, 2)
const undoneWinner = await client.from('combatants').select('wins,reactions_heart').eq('id', guestFighterId).single()
assert.deepEqual(undoneWinner.data, { wins: 0, reactions_heart: 0 })
assert.equal((await client.from('combatants').select('losses').eq('id', fighterId).single()).data.losses, 0)
const thirdFighterId = `THIRD${suffix}`
assert.equal((await guestClient.rpc('eights_upsert_own_draft_combatant', { p_id: thirdFighterId, p_name: 'Third fighter', p_bio: '', p_owner_id: guest.id, p_owner_name: 'Guest' })).data, true)
async function assertStatsMatch(game) {
  const rows = await client.from('combatants').select('*').in('id', [fighterId, guestFighterId, thirdFighterId])
  assert.ifError(rows.error)
  assert.equal(rows.data.length, 3)
  assert.deepEqual(diffStats(recalcStatsFromRooms([game]), rows.data), [])
}
const partialRound = { ...statsRound, combatants: [...statsRound.combatants, { id: thirdFighterId }], draw: { combatantIds: [fighterId, guestFighterId] }, drawOutcome: 'all_advance' }
const partialRoom = { ...statsRoom, phase: 'battle', rounds: [partialRound] }
assert.equal((await hostClient.rpc('eights_save_room_authorized', { p_id: statsRoomId, p_data: partialRoom, p_expected_revision: 2 })).data, 3)
await assertStatsMatch(partialRoom)
assert.equal((await client.from('combatants').select('wins').eq('id', guestFighterId).single()).data.wins, 1)
assert.equal((await client.from('combatants').select('losses').eq('id', thirdFighterId).single()).data.losses, 1)
assert.equal((await hostClient.rpc('eights_save_room_authorized', { p_id: statsRoomId, p_data: undoneStatsRoom, p_expected_revision: 3 })).data, 4)
await assertStatsMatch(undoneStatsRoom)
const mergeRoom = { ...partialRoom, rounds: [{ ...partialRound, merge: { toId: 'merged-form' } }] }
assert.equal((await hostClient.rpc('eights_save_room_authorized', { p_id: statsRoomId, p_data: mergeRoom, p_expected_revision: 4 })).data, 5)
await assertStatsMatch(mergeRoom)
assert.equal((await client.from('combatants').select('wins').eq('id', guestFighterId).single()).data.wins, 1)
assert.equal((await client.from('combatants').select('losses').eq('id', thirdFighterId).single()).data.losses, 0)
assert.equal((await hostClient.rpc('eights_save_room_authorized', { p_id: statsRoomId, p_data: undoneStatsRoom, p_expected_revision: 5 })).data, 6)
assert.ok((await client.rpc('increment_combatant_stats', { p_id: fighterId, p_wins: 100, p_losses: 0, p_draws: 0, p_heart: 0, p_angry: 0, p_cry: 0 })).error)
await assertStatsMatch(undoneStatsRoom)
const noAdvance = { ...partialRoom, rounds: [{ ...partialRound, drawOutcome: 'no_advance' }] }
assert.equal((await hostClient.rpc('eights_save_room_authorized', { p_id: statsRoomId, p_data: noAdvance, p_expected_revision: 6 })).data, 7)
await assertStatsMatch(noAdvance)
assert.equal((await hostClient.rpc('eights_save_room_authorized', { p_id: statsRoomId, p_data: undoneStatsRoom, p_expected_revision: 7 })).data, 8)
await assertStatsMatch(undoneStatsRoom)
const variantParentId = `VARPARENT${suffix}`
assert.equal((await guestClient.rpc('eights_upsert_own_draft_combatant', { p_id: variantParentId, p_name: 'Guest parent', p_bio: '', p_owner_id: guest.id, p_owner_name: 'Guest' })).data, true)
const variantRoomId = `VARGAME${suffix}`
const variantId = `VARIANT${suffix}`
const variantParent = { id: variantParentId, name: 'Guest parent', ownerId: guest.id, ownerName: 'Guest' }
const variantRoom = { id: variantRoomId, code: variantRoomId, host: host.id, phase: 'voting', currentRound: 1, players: [{ id: host.id }, { id: guest.id }], combatants: { [guest.id]: [variantParent] }, rounds: [{ combatants: [variantParent] }] }
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: variantRoomId, p_data: variantRoom, p_expected_revision: null })).error)
const variantRoomResult = { ...variantRoom, phase: 'battle', rounds: [{ ...variantRoom.rounds[0], winner: variantParent, evolution: { fromId: variantParentId, toId: variantId, toName: 'Changed', toBio: 'Story', ownerId: guest.id } }] }
const variant = { id: variantId, name: 'Changed', bio: 'Story', ownerId: guest.id, ownerName: 'Guest', lineage: { parentId: variantParentId, bornFrom: { gameCode: variantRoomId } } }
const hostAuthoredVariant = await hostClient.rpc('eights_save_room_variant', { p_room_id: variantRoomId, p_expected_revision: 0, p_data: variantRoomResult, p_variant: variant })
assert.ifError(hostAuthoredVariant.error)
assert.equal((await client.from('combatants').select('owner_id').eq('id', variantId).single()).data.owner_id, guest.id)
const repeatedId = `REPEATED${suffix}`
const repeatedVariant = { ...variant, id: repeatedId }
const repeatedRoom = { ...variantRoomResult, rounds: [{ ...variantRoomResult.rounds[0], evolution: { ...variantRoomResult.rounds[0].evolution, toId: repeatedId } }] }
assert.ok((await hostClient.rpc('eights_save_room_variant', { p_room_id: variantRoomId, p_expected_revision: 1, p_data: repeatedRoom, p_variant: repeatedVariant })).error)
assert.equal((await client.from('combatants').select('id').eq('id', repeatedId)).data.length, 0)
const mergeGameId = `MERGEGAME${suffix}`
const mergedId = `MERGED${suffix}`
const mergeHost = { id: fighterId, name: 'Test fighter', ownerId: host.id, ownerName: username, wins: 0, losses: 0, draws: 0 }
const mergeGuest = { id: guestFighterId, name: 'Guest fighter', ownerId: guest.id, ownerName: 'Guest', wins: 0, losses: 0, draws: 0 }
const mergePending = { fromIds: [fighterId, guestFighterId], primaryOwnerId: guest.id, requestedFrom: guest.id }
const mergeRound = { id: `MERGEROUND${suffix}`, number: 1, combatants: [mergeHost, mergeGuest], winner: null, picks: {}, mergePending }
const mergeGame = { id: mergeGameId, code: mergeGameId, host: host.id, phase: 'voting', currentRound: 1, players: [{ id: host.id }, { id: guest.id }], settings: { allowDraws: true, allowMerges: true }, combatants: { [host.id]: [mergeHost], [guest.id]: [mergeGuest] }, rounds: [mergeRound] }
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: mergeGameId, p_data: mergeGame, p_expected_revision: null })).error)
const mergeStory = { fromIds: mergePending.fromIds, fromNames: [mergeHost.name, mergeGuest.name], toId: mergedId, toName: 'Together', toBio: 'Shared story', primaryOwnerId: guest.id, primaryOwnerName: 'Guest', coOwnerIds: [host.id], coOwnerNames: [username], authorId: guest.id, mergeNote: null }
const mergedRound = { ...mergeRound, draw: { combatantIds: mergePending.fromIds }, drawOutcome: 'all_advance', merge: mergeStory, winner: null, resolvedAt: 123 }
delete mergedRound.mergePending
const mergedGame = { ...mergeGame, phase: 'battle', combatants: applyMerge(mergeGame, mergedRound), rounds: [mergedRound] }
const mergedVariant = { id: mergedId, name: 'Together', bio: 'Shared story', ownerId: guest.id, ownerName: 'Guest', lineage: { parentId: guestFighterId, bornFrom: { gameCode: mergeGameId } } }
const delegatedMerge = await guestClient.rpc('eights_save_room_variant', { p_room_id: mergeGameId, p_expected_revision: 0, p_data: mergedGame, p_variant: mergedVariant })
assert.ifError(delegatedMerge.error)
assert.equal((await client.from('combatants').select('owner_id').eq('id', mergedId).single()).data.owner_id, guest.id)
const delegatedGameId = `DEVOGAME${suffix}`
const delegatedVariantId = `DEVO${suffix}`
const delegatedRound = { id: `DEVOROUND${suffix}`, number: 1, combatants: [mergeHost, mergeGuest], winner: null, picks: {},
  evolutionPending: { winnerId: guestFighterId, requestedFrom: guest.id } }
const delegatedGame = { ...mergeGame, id: delegatedGameId, code: delegatedGameId, rounds: [delegatedRound] }
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: delegatedGameId, p_data: delegatedGame, p_expected_revision: null })).error)
const evolvedRound = buildEvolutionRound(delegatedRound, guestFighterId, delegatedVariantId, 'Delegated evolution', 'New story', guest.id, guest.id)
const delegatedResult = { ...delegatedGame, phase: 'battle', combatants: applyWinner(delegatedGame, evolvedRound, guestFighterId), rounds: [evolvedRound] }
const delegatedVariant = { id: delegatedVariantId, name: 'Delegated evolution', bio: 'New story', ownerId: guest.id, ownerName: 'Guest', lineage: { parentId: guestFighterId, bornFrom: { gameCode: delegatedGameId } } }
const delegatedEvolution = await guestClient.rpc('eights_save_room_variant', { p_room_id: delegatedGameId, p_expected_revision: 0, p_data: delegatedResult, p_variant: delegatedVariant })
assert.ifError(delegatedEvolution.error)
assert.equal((await client.from('combatants').select('owner_id').eq('id', delegatedVariantId).single()).data.owner_id, guest.id)
const raceGameId = `RACEGAME${suffix}`
const raceGame = { ...delegatedGame, id: raceGameId, code: raceGameId }
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: raceGameId, p_data: raceGame, p_expected_revision: null })).error)
const raceVariantIds = [`RACEA${suffix}`, `RACEB${suffix}`]
const winsBeforeRace = (await client.from('combatants').select('wins').eq('id', guestFighterId).single()).data.wins
const raceResults = await Promise.all(raceVariantIds.map(id => {
  const round = buildEvolutionRound(delegatedRound, guestFighterId, id, id, 'Race story', guest.id, guest.id)
  const data = { ...raceGame, phase: 'battle', combatants: applyWinner(raceGame, round, guestFighterId), rounds: [round] }
  const variant = { id, name: id, bio: 'Race story', ownerId: guest.id, ownerName: 'Guest', lineage: { parentId: guestFighterId, bornFrom: { gameCode: raceGameId } } }
  return guestClient.rpc('eights_save_room_variant', { p_room_id: raceGameId, p_expected_revision: 0, p_data: data, p_variant: variant })
}))
assert.equal(raceResults.filter(result => !result.error).length, 1)
assert.equal(raceResults.filter(result => result.error).length, 1)
assert.equal((await client.from('combatants').select('id').in('id', raceVariantIds)).data.length, 1)
assert.equal((await client.from('combatants').select('wins').eq('id', guestFighterId).single()).data.wins, winsBeforeRace + 1)
const draftPlayer = await call('eights_guest_session')
assert.equal((await call('eights_register', { p_token: draftPlayer.token, p_username: `draft-${suffix}`, p_pin: '12345' })).id, draftPlayer.id)
const draftClient = createClient(url, key, { global: { fetch: createSessionFetch(url, { getItem: () => draftPlayer.token }) }, auth: { persistSession: false } })
// Two devices start from the same snapshot. Only the losing actor's own
// change may be reapplied after fetching the committed room.
{
  const roomId = 'CONTENTION' + suffix
  const save = (db, data) => db.rpc('eights_save_room_authorized', {
    p_id: roomId, p_data: data, p_expected_revision: data._revision ?? null,
  })
  const reload = async () => {
    const result = await client.from('rooms').select('data').eq('id', roomId).single()
    assert.ifError(result.error)
    return result.data.data
  }
  const seats = [
    { db: guestClient, id: guest.id, name: 'Guest' },
    { db: draftClient, id: draftPlayer.id, name: 'Registered' },
  ]
  async function raceAndRetry(change) {
    const before = await reload()
    const results = await Promise.all(seats.map(seat => save(seat.db, change(before, seat))))
    const loser = results.findIndex(result => result.error?.code === '40001')
    assert.notEqual(loser, -1, JSON.stringify(results.map(r => r.error?.message)))
    assert.equal(results[1 - loser].data, before._revision + 1)
    const latest = await reload()
    assert.equal(latest._revision, before._revision + 1)
    const retry = await save(seats[loser].db, change(latest, seats[loser]))
    assert.ifError(retry.error)
    assert.equal(retry.data, before._revision + 2)
    return reload()
  }
  assert.ifError((await save(hostClient, {
    id: roomId, code: roomId, host: host.id, phase: 'lobby', players: [{ id: host.id }],
    settings: { rosterSize: 3 }, combatants: {}, rounds: [], currentRound: 0,
  })).error)
  const lobby = await raceAndRetry((game, seat) => ({
    ...game, players: [...game.players, { id: seat.id, name: seat.name, isGuest: seat.id === guest.id }],
  }))
  assert.deepEqual(lobby.players.map(p => p.id).sort(), [host.id, guest.id, draftPlayer.id].sort())
  assert.ifError((await save(hostClient, { ...lobby, phase: 'draft' })).error)
  const drafts = await raceAndRetry((game, seat) => ({
    ...game, drafts: { ...game.drafts, [seat.id]: { names: [seat.name, '', ''] } },
  }))
  for (const seat of seats) assert.equal(drafts.drafts[seat.id].names[0], seat.name)
}
const draftId = `DRAFT${suffix}`
const savedFighterId = `SAVED${suffix}`
const draftRoom = { id: draftId, host: host.id, phase: 'draft', players: [{ id: host.id }, { id: draftPlayer.id }],
  combatants: { [draftPlayer.id]: [{ id: savedFighterId, name: 'Saved fighter', ownerId: draftPlayer.id, ownerName: 'Player' },
    { id: fighterId, name: 'Borrowed fighter', ownerId: draftPlayer.id, ownerName: 'Player' }] }, drafts: { [draftPlayer.id]: { names: [] } } }
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: draftId, p_data: draftRoom, p_expected_revision: null })).error)
assert.ok((await draftClient.rpc('eights_remove_draft_player', { p_room_id: draftId, p_player_id: host.id, p_expected_revision: 0 })).error)
assert.ok((await hostClient.rpc('eights_remove_draft_player', { p_room_id: draftId, p_player_id: draftPlayer.id, p_expected_revision: 1 })).error)
assert.equal((await client.from('combatants').select('id').eq('id', savedFighterId)).data.length, 0)
const removed = await hostClient.rpc('eights_remove_draft_player', { p_room_id: draftId, p_player_id: draftPlayer.id, p_expected_revision: 0 })
assert.ifError(removed.error)
assert.equal(removed.data.players.length, 1)
assert.equal(removed.data.drafts[draftPlayer.id], undefined)
assert.equal((await client.from('combatants').select('owner_id,source').eq('id', savedFighterId).single()).data.owner_id, draftPlayer.id)
assert.equal((await client.from('combatants').select('owner_id').eq('id', fighterId).single()).data.owner_id, host.id)
const members = await hostClient.rpc('eights_replace_group_combatants', { p_group_id: groupId, p_combatant_ids: [fighterId] })
assert.ifError(members.error)
const forbiddenMembers = await guestClient.rpc('eights_replace_group_combatants', { p_group_id: groupId, p_combatant_ids: [] })
assert.ok(forbiddenMembers.error)
const forbiddenGroupUpdate = await guestClient.from('groups').update({ name: 'Not mine' }).eq('id', groupId).select('id')
assert.ifError(forbiddenGroupUpdate.error)
assert.equal(forbiddenGroupUpdate.data.length, 0)
const seasonId = `SEASON${suffix}`
const season = await hostClient.from('seasons').insert({ id: seasonId, name: 'Test season', owner_id: host.id, owner_name: username, series_count: 2 })
assert.ifError(season.error)
const unauthorizedClose = await guestClient.from('seasons').update({ status: 'ended' }).eq('id', seasonId).select('id')
assert.ifError(unauthorizedClose.error)
assert.equal(unauthorizedClose.data.length, 0)
const unauthorizedTransfer = await guestClient.rpc('eights_transfer_game_host', { p_room_id: id, p_new_host: guest.id, p_expected_revision: 1 })
assert.ok(unauthorizedTransfer.data?.error)
// Subscribe before transferring so the receiving player must see the committed handoff.
const handoffChannel = guestClient.channel('room-' + id)
let handoffTimeout
try {
  const subscribed = Promise.withResolvers()
  const changed = Promise.withResolvers()
  const failure = new Promise((_, reject) => {
    handoffTimeout = setTimeout(() => reject(new Error('Realtime handoff timed out')), 30000)
    // Joining the socket can precede installation of the database filter on cold starts.
    handoffChannel.on('system', {}, event => {
      if (event.extension !== 'postgres_changes') return
      if (event.status === 'ok') subscribed.resolve()
      else reject(new Error(event.message))
    }).on('postgres_changes', {
      event: 'UPDATE', schema: 'public', table: 'rooms', filter: 'id=eq.' + id,
    }, payload => changed.resolve(payload.new.data)).subscribe((status, error) => {
      if (status !== 'SUBSCRIBED') reject(error || new Error(status))
    })
  })
  await Promise.race([subscribed.promise, failure])
  process.stdout.write('Listening for the game host transfer.\n')
  const transfer = await hostClient.rpc('eights_transfer_game_host', { p_room_id: id, p_new_host: guest.id, p_expected_revision: 1 })
  assert.ifError(transfer.error)
  assert.equal(transfer.data.ok, true)
  const handoff = await Promise.race([changed.promise, failure])
  assert.equal(handoff.host, guest.id)
  assert.equal(handoff.seriesOwnerId, host.id)
  assert.equal(handoff.hostTransitions[0].to, guest.id)
} finally {
  clearTimeout(handoffTimeout)
  await guestClient.removeChannel(handoffChannel)
  await guestClient.realtime.disconnect()
}
const heartbeat = await guestClient.rpc('eights_room_heartbeat', { p_room_id: id })
assert.ifError(heartbeat.error)
assert.equal(heartbeat.data.host_id, guest.id)

const authRoomId = `AUTH${suffix}`
const authRoom = { id: authRoomId, code: authRoomId, host: host.id, phase: 'lobby', currentRound: 0, settings: { rosterSize: 1 }, players: [{ id: host.id }], combatants: {}, rounds: [] }
const createdRoom = await hostClient.rpc('eights_save_room_authorized', { p_id: authRoomId, p_data: authRoom, p_expected_revision: null })
assert.ifError(createdRoom.error)
const joinedRoom = { ...authRoom, _revision: 0, players: [...authRoom.players, { id: guest.id, isGuest: true }] }
const joined = await guestClient.rpc('eights_save_room_authorized', { p_id: authRoomId, p_data: joinedRoom, p_expected_revision: 0 })
assert.ifError(joined.error)
assert.equal(joined.data, 1)
const forgedHost = await guestClient.rpc('eights_save_room_authorized', { p_id: authRoomId, p_data: { ...joinedRoom, host: guest.id, _revision: 1 }, p_expected_revision: 1 })
assert.ok(forgedHost.error)
const noSession = await client.rpc('eights_save_room_authorized', { p_id: authRoomId, p_data: joinedRoom, p_expected_revision: 1 })
assert.ok(noSession.error)

const leaveId = `LEAVE${suffix}`
const leaveRoom = { ...authRoom, id: leaveId, code: leaveId, players: joinedRoom.players }
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: leaveId, p_data: leaveRoom, p_expected_revision: null })).error)
const leaveLobby = (db, id) => db.rpc('eights_leave_lobby', { p_room_id: id })
assert.ok((await leaveLobby(hostClient, leaveId)).error)
assert.ok((await leaveLobby(client, leaveId)).error)
assert.ok((await leaveLobby(guestClient, pickId)).error)
assert.ifError((await leaveLobby(guestClient, leaveId)).error)
const afterLeave = await client.from('rooms').select('data').eq('id', leaveId).single()
assert.ifError(afterLeave.error)
assert.deepEqual(afterLeave.data.data.players, authRoom.players)
assert.equal(afterLeave.data.data.phase, 'lobby')

const evolveArenaRoomId = `ARENAGAME${suffix}`
const evolvedArenaId = `EVOLVED${suffix}`
const arenaGame = { id: evolveArenaRoomId, code: evolveArenaRoomId, host: host.id, phase: 'battle', currentRound: 1,
  players: [{ id: host.id }, { id: guest.id }], rounds: [{ number: 1, arena: { id: arenaId } }] }
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: evolveArenaRoomId, p_data: arenaGame, p_expected_revision: null })).error)
const arenaSnapshot = { id: evolvedArenaId, name: 'Evolved arena', description: 'A new setting', houseRules: null, tags: [] }
const arenaVariant = { id: evolvedArenaId, name: arenaSnapshot.name, bio: arenaSnapshot.description, rules: '', tags: [], ownerId: host.id, ownerName: username,
  rootId: arenaId, parentId: arenaId, generation: 1, bornFrom: { gameCode: evolveArenaRoomId, roundNumber: 1, seriesId: null } }
const evolvedArenaGame = { ...arenaGame, _revision: 0, rounds: [{ ...arenaGame.rounds[0], arenaEvolution: { variantId: evolvedArenaId, variantName: arenaSnapshot.name, snapshot: arenaSnapshot } }],
  arenaEvolutionOverride: { id: evolvedArenaId, snapshot: arenaSnapshot } }
assert.ok((await guestClient.rpc('eights_save_arena_variant', { p_room_id: evolveArenaRoomId, p_expected_revision: 0, p_data: evolvedArenaGame, p_variant: arenaVariant })).error)
assert.ok((await hostClient.rpc('eights_save_arena_variant', { p_room_id: evolveArenaRoomId, p_expected_revision: 1, p_data: evolvedArenaGame, p_variant: arenaVariant })).error)
assert.equal((await client.from('arenas').select('id').eq('id', evolvedArenaId)).data.length, 0)
assert.equal((await hostClient.rpc('eights_save_arena_variant', { p_room_id: evolveArenaRoomId, p_expected_revision: 0, p_data: evolvedArenaGame, p_variant: arenaVariant })).data, 1)
assert.equal((await client.from('arenas').select('owner_id').eq('id', evolvedArenaId).single()).data.owner_id, host.id)

const seriesFirstId = `SERIES${suffix}`
const seriesNextId = `NEXT${suffix}`
const champion = { id: fighterId, name: 'Champion', ownerId: host.id }
const challenger = { id: guestFighterId, name: 'Challenger', ownerId: guest.id }
const seriesFirst = { id: seriesFirstId, host: host.id, seriesOwnerId: host.id, seasonId, phase: 'battle',
  players: [{ id: host.id, name: username }, { id: guest.id, name: 'Guest' }],
  combatants: { [host.id]: [champion], [guest.id]: [challenger] },
  rounds: [{ arena: { id: arenaId }, winner: champion, combatants: [champion, challenger],
    evolution: { fromId: fighterId, fromName: champion.name, toId: fighterId + 'e', toName: 'Successor' },
    playerReactions: { [guest.id]: { [fighterId]: 'heart' } } }] }
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: seriesFirstId, p_data: seriesFirst, p_expected_revision: null })).error)
assert.ok((await guestClient.rpc('eights_publish_game_arenas', { p_room_id: seriesFirstId, p_ids: [`${arenaId}-2`] })).error)
assert.ifError((await guestClient.rpc('eights_publish_game_arenas', { p_room_id: seriesFirstId, p_ids: [arenaId] })).error)
assert.equal((await client.from('arenas').select('status').eq('id', arenaId).single()).data.status, 'published')
assert.ok((await guestClient.rpc('eights_publish_game_combatants', { p_room_id: seriesFirstId, p_ids: [`${fighterId}-other`] })).error)
assert.ifError((await guestClient.rpc('eights_publish_game_combatants', { p_room_id: seriesFirstId, p_ids: [fighterId] })).error)
assert.equal((await client.from('combatants').select('status').eq('id', fighterId).single()).data.status, 'published')
assert.equal((await hostClient.rpc('eights_delete_stashed_combatant', { p_id: fighterId })).data, false)
assert.equal((await hostClient.rpc('eights_transfer_game_host', { p_room_id: seriesFirstId, p_new_host: guest.id, p_expected_revision: 0 })).data.ok, true)
const nextGame = { id: seriesNextId, host: guest.id, seriesOwnerId: host.id, phase: 'draft', players: seriesFirst.players, prevRoomId: seriesFirstId, seriesId: seriesFirstId, seriesIndex: 2, combatants: {}, rounds: [] }
assert.ok((await hostClient.rpc('eights_continue_series', { p_previous_id: seriesFirstId, p_expected_revision: 1, p_new_room: nextGame })).error)
const continued = await guestClient.rpc('eights_continue_series', { p_previous_id: seriesFirstId, p_expected_revision: 1, p_new_room: nextGame })
assert.ifError(continued.error)
assert.equal(continued.data.seriesOwnerId, host.id)
assert.ok((await guestClient.rpc('eights_end_series_draft', { p_room_id: seriesNextId, p_expected_revision: 0 })).error)
const wrap = { ...continued.data, seriesVotes: {} }
assert.equal((await hostClient.rpc('eights_save_room_authorized', { p_id: seriesNextId, p_data: wrap, p_expected_revision: 0 })).data, 1)
assert.ok((await openBallot(guestClient, seriesNextId, 1, 'favorite_combatant')).error)
const seriesOpen = await openBallot(hostClient, seriesNextId, 1, 'favorite_combatant')
assert.ifError(seriesOpen.error)
const seriesAward = seriesOpen.data.seriesVotes.bestCombatantAwardId
assert.ok((await submit(guestClient, seriesAward, null, 'nomination', true)).error)
assert.ifError((await submit(guestClient, seriesAward)).error)
assert.deepEqual((await submit(hostClient, seriesAward)).data.result, [])
assert.ifError((await hostClient.rpc('eights_end_series_draft', { p_room_id: seriesNextId, p_expected_revision: 2 })).error)
const endedGame = { ...seriesFirst, phase: 'ended' }
async function checkAuto(layer, scope, expected) {
  const { data, error } = await client.from('awards').select('type,layer,scope_id,scope_type,recipient_id,recipient_name,recipient_type,value,co_award')
    .eq('layer', layer).eq('scope_id', scope).in('type', ['most_wins','most_evolutions','most_reactions','undefeated','shutout'])
  assert.ifError(error)
  const byType = (a,b) => a.type.localeCompare(b.type)
  assert.deepEqual(data.sort(byType), expected.sort(byType))
}
await checkAuto('game', seriesFirstId, computeGameAutoAwards(endedGame))
await checkAuto('series', seriesFirstId, computeSeriesAutoAwards([endedGame], seriesFirstId))
const closeSeason = () => hostClient.from('seasons').update({ status: 'ended' }).eq('id', seasonId).select().single()
const closedSeason = await closeSeason()
assert.ifError(closedSeason.error)
const ballots = closedSeason.data.votes
const lateRoom = { ...conversionRoom, id: 'LATE' + suffix, seasonId, phase: 'battle' }
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: lateRoom.id, p_data: lateRoom, p_expected_revision: null })).error)
const accountClient = createClient(url, key, { global: { fetch: createSessionFetch(url, { getItem: () => recoveredDevice.token }) }, auth: { persistSession: false } })
assert.ok((await submit(accountClient, ballots.favoriteCombatantAwardId, fighterId)).error)
assert.deepEqual((await closeSeason()).data.votes, ballots)
await checkAuto('season', seasonId, computeSeasonAutoAwards([endedGame], seasonId))
assert.ok((await submit(guestClient, ballots.bestEvolutionAwardId, fighterId)).error)
assert.ifError((await submit(guestClient, ballots.bestEvolutionAwardId, fighterId + 'e')).error)
assert.ok((await submit(guestClient, ballots.bestEvolutionAwardId, null, 'nomination', true)).error)
assert.equal((await submit(hostClient, ballots.bestEvolutionAwardId, null, 'nomination', true)).data.recipient_id, fighterId + 'e')
assert.ifError((await submit(guestClient, ballots.favoriteCombatantAwardId, fighterId)).error)
assert.equal((await submit(hostClient, ballots.favoriteCombatantAwardId, guestFighterId)).data.ballot_state.phase, 'runoff')
assert.equal((await submit(hostClient, ballots.favoriteCombatantAwardId, null, 'runoff', true)).data.result.length, 2)
const seatRoom = { ...mvpRoom, id: 'SEAT' + suffix, code: 'SEAT' + suffix }
assert.ifError((await hostClient.rpc('eights_save_room_authorized', { p_id: seatRoom.id, p_data: seatRoom, p_expected_revision: null })).error)
const seatBallot = (await openBallot(hostClient, seatRoom.id)).data.mvpVote.awardId
assert.ifError((await submit(guestClient, seatBallot, fighterId)).error)
const rekey = await accountClient.rpc('eights_link_room_identity', { p_room_id: seatRoom.id, p_guest_token: guest.token, p_expected_revision: 1 })
assert.ifError(rekey.error)
assert.equal((await picks(accountClient, seatBallot))[0].voter_id, converting.id)
assert.ok((await submit(accountClient, seatBallot, guestFighterId)).error)
assert.ok((await submit(guestClient, seatBallot, guestFighterId)).error)
assert.equal((await submit(hostClient, seatBallot)).data.recipient_id, fighterId)

const closedPrevious = await client.from('rooms').select('data').eq('id', seriesFirstId).single()
assert.equal(closedPrevious.data.data.nextRoomId, undefined)

const verifiedGuest = await call('eights_guest_session')
const verifiedGuestClient = createClient(url, key, { global: { fetch: createSessionFetch(url, { getItem: () => verifiedGuest.token }) }, auth: { persistSession: false } })
const verifyId = `VERIFY${suffix}`
const linkedFighterId = `LINKFIGHTER${suffix}`
const unrelatedFighterId = `UNLINKED${suffix}`
const linkedEvolutionId = `LINKEVOLUTION${suffix}`
const linkedMergeId = `LINKMERGE${suffix}`
for (const id of [linkedFighterId, unrelatedFighterId, linkedEvolutionId, linkedMergeId]) {
  assert.equal((await verifiedGuestClient.rpc('eights_upsert_own_draft_combatant', { p_id: id, p_name: id, p_bio: '', p_owner_id: verifiedGuest.id, p_owner_name: 'Guest' })).data, true)
}
const linkedArenaId = `LINKARENA${suffix}`
const linkedArenaVariantId = `LINKARENAVARIANT${suffix}`
const unrelatedArenaId = `UNLINKARENA${suffix}`
assert.ifError((await verifiedGuestClient.from('arenas').insert([
  { id: linkedArenaId, name: 'Game arena', owner_id: verifiedGuest.id, owner_name: 'Guest' },
  { id: linkedArenaVariantId, name: 'Evolved arena', owner_id: verifiedGuest.id, owner_name: 'Guest' },
  { id: unrelatedArenaId, name: 'Other arena', owner_id: verifiedGuest.id, owner_name: 'Guest' },
])).error)
const verifyRoom = { id: verifyId, code: verifyId, host: verifiedGuest.id, phase: 'lobby', players: [{ id: verifiedGuest.id, isGuest: true }],
  combatants: { [verifiedGuest.id]: [{ id: linkedFighterId, ownerId: verifiedGuest.id }, { id: thirdFighterId, ownerId: verifiedGuest.id }] },
  rounds: [{ arena: { id: linkedArenaId }, arenaEvolution: { variantId: linkedArenaVariantId },
    evolution: { toId: linkedEvolutionId, ownerId: verifiedGuest.id }, merge: { toId: linkedMergeId, primaryOwnerId: verifiedGuest.id } }] }
const verifyCreate = await verifiedGuestClient.rpc('eights_save_room_authorized', { p_id: verifyId, p_data: verifyRoom, p_expected_revision: null })
assert.ifError(verifyCreate.error)
assert.ok((await hostClient.rpc('eights_link_room_identity', { p_room_id: verifyId, p_guest_token: guest.token, p_expected_revision: 0 })).error)
assert.equal((await client.from('combatants').select('owner_id').eq('id', linkedFighterId).single()).data.owner_id, verifiedGuest.id)
const linkedIdentity = await hostClient.rpc('eights_link_room_identity', { p_room_id: verifyId, p_guest_token: verifiedGuest.token, p_expected_revision: 0 })
assert.ifError(linkedIdentity.error)
assert.equal(linkedIdentity.data.host, host.id)
assert.equal(linkedIdentity.data.players[0].isGuest, false)
assert.equal((await client.from('combatants').select('owner_id').eq('id', linkedFighterId).single()).data.owner_id, host.id)
assert.equal((await client.from('combatants').select('owner_id').eq('id', linkedEvolutionId).single()).data.owner_id, host.id)
assert.equal((await client.from('combatants').select('owner_id').eq('id', linkedMergeId).single()).data.owner_id, host.id)
assert.equal((await client.from('combatants').select('owner_id').eq('id', unrelatedFighterId).single()).data.owner_id, verifiedGuest.id)
assert.equal((await client.from('combatants').select('owner_id').eq('id', thirdFighterId).single()).data.owner_id, guest.id)
assert.equal((await client.from('arenas').select('owner_id').eq('id', linkedArenaId).single()).data.owner_id, host.id)
assert.equal((await client.from('arenas').select('owner_id').eq('id', linkedArenaVariantId).single()).data.owner_id, host.id)
assert.equal((await client.from('arenas').select('owner_id').eq('id', unrelatedArenaId).single()).data.owner_id, verifiedGuest.id)
if (process.env.EIGHTS_TEST_ADMIN_PIN) {
  const auth = await client.functions.invoke('verify-admin-pin', { body: { pin: process.env.EIGHTS_TEST_ADMIN_PIN } })
  assert.ifError(auth.error)
  assert.ok(auth.data.token)
  const invalid = await client.functions.invoke('admin-action', { body: {
    action: 'set-combatant-stats', token: auth.data.token + 'x', params: {},
  } })
  assert.equal(invalid.error?.context?.status, 401)
  const repair = params => client.functions.invoke('admin-action', { body: {
    action: 'set-combatant-stats', token: auth.data.token, params,
  } })
  const statsId = 'REPAIR' + suffix
  assert.ifError((await hostClient.rpc('eights_upsert_own_draft_combatant', {
    p_id: statsId, p_name: 'Stats test', p_bio: '', p_owner_id: host.id, p_owner_name: username,
  })).error)
  const mismatch = { id: statsId, diffs: { draws: { was: 0, now: 2 }, heart: { was: 0, now: 3 } } }
  assert.ifError((await repair(mismatch)).error)
  assert.ok((await repair(mismatch)).error)
  const preview = async () => {
    const row = await client.from('combatants').select('*').eq('id', statsId).single()
    assert.ifError(row.error)
    return diffStats(recalcStatsFromRooms([]), [row.data])
  }
  const [fix] = await preview()
  assert.deepEqual(fix.diffs.draws, { was: 2, now: 0 })
  assert.ifError((await repair(fix)).error)
  assert.deepEqual(await preview(), [])
  const rejectedCorrection = await client.functions.invoke('admin-action', { body: { action: 'update-combatant', token: 'invalid', params: { id: fighterId, updates: { name: 'Forged correction' } } } })
  assert.ok(rejectedCorrection.error)
  const correction = await client.functions.invoke('admin-action', { body: { action: 'update-combatant', token: auth.data.token, params: { id: fighterId, updates: { name: 'Admin correction' } } } })
  assert.ifError(correction.error)
  assert.equal((await client.from('combatants').select('name').eq('id', fighterId).single()).data.name, 'Admin correction')
  const merged = await client.functions.invoke('admin-action', { body: { action: 'merge-tags', token: auth.data.token, params: { oldTag, newTag } } })
  assert.ifError(merged.error)
  assert.ok(merged.data.count >= 1)
  const histories = []
  for (const prefix of ['LINKONE', 'LINKTWO']) {
    const guestToLink = await call('eights_guest_session')
    const linkRoomId = prefix + suffix
    const linkRoom = { id: linkRoomId, host: guestToLink.id, players: [{ id: guestToLink.id, isGuest: true }] }
    const linkGuestClient = createClient(url, key, { global: { fetch: createSessionFetch(url, { getItem: () => guestToLink.token }) }, auth: { persistSession: false } })
    assert.ifError((await linkGuestClient.rpc('eights_save_room_authorized', { p_id: linkRoomId, p_data: linkRoom, p_expected_revision: null })).error)
    const creationId = 'HISTORY' + linkRoomId
    assert.ifError((await linkGuestClient.from('combatants').insert({ id: creationId, name: prefix, owner_id: guestToLink.id, owner_name: 'Guest' })).error)
    histories.push({ linkRoomId, creationId })
    const incomplete = await client.functions.invoke('admin-action', { body: { action: 'link-guest', token: auth.data.token, params: {
      guestId: guestToLink.id, userId: host.id, ownerName: username, roomUpdates: [],
    } } })
    // The admin is told to look again, not that the action failed.
    assert.equal(incomplete.error?.context.status, 409)
    assert.match((await incomplete.error.context.json()).error, /Refresh the preview/)
    assert.equal((await session(guestToLink)).id, guestToLink.id)
    assert.equal((await client.from('combatants').select('owner_id').eq('id', creationId).single()).data.owner_id, guestToLink.id)
    const preview = await client.from('rooms').select('id,revision', { count: 'exact' }).contains('data', { players: [{ id: guestToLink.id }] })
    assert.ifError(preview.error)
    assert.equal(preview.count, 1)
    const linkedRoom = { id: preview.data[0].id, _revision: preview.data[0].revision }
    const linked = await client.functions.invoke('admin-action', { body: { action: 'link-guest', token: auth.data.token, params: {
      guestId: guestToLink.id, userId: host.id, ownerName: username, roomUpdates: [{ id: linkRoomId, data: linkedRoom }],
    } } })
    assert.ifError(linked.error)
    assert.equal(await call('eights_session', { p_token: guestToLink.token }), null)
  }
  for (const { linkRoomId, creationId } of histories) {
    const history = (await client.from('rooms').select('data').eq('id', linkRoomId).single()).data.data
    assert.equal(history.host, host.id)
    assert.equal(history.players[0].id, host.id)
    assert.equal((await client.from('combatants').select('owner_id').eq('id', creationId).single()).data.owner_id, host.id)
  }
  const staleEnd = await client.functions.invoke('admin-action', { body: { action: 'end-game', token: auth.data.token, params: { roomId: authRoomId, revision: 0 } } })
  assert.ok(staleEnd.error)
  const end = await client.functions.invoke('admin-action', { body: { action: 'end-game', token: auth.data.token, params: { roomId: authRoomId, revision: 1 } } })
  assert.ifError(end.error)
  const unauthorized = await client.functions.invoke('admin-action', { body: { action: 'reset-user-pin', token: 'invalid', params: { username, pin: '67890' } } })
  assert.ok(unauthorized.error)
  const reset = await client.functions.invoke('admin-action', { body: { action: 'reset-user-pin', token: auth.data.token, params: { username, pin: '67890' } } })
  assert.ifError(reset.error)
  assert.equal(await call('eights_session', { p_token: host.token }), null)
  assert.equal((await call('eights_login', { p_username: username, p_pin: '67890' })).id, host.id)
}
process.stdout.write('Local Supabase identity, recovery, and room concurrency checks passed.\n')
