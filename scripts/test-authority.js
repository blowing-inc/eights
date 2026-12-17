// Local only. Exercise real server clocks, sessions and Edge admin actions.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { createClient } from '@supabase/supabase-js'
import { createSessionFetch } from '../src/sessionFetch.js'
import { applyWinner, prepareNextGame } from '../src/gameLogic.js'

const { SUPABASE_URL: url, SUPABASE_ANON_KEY: key, EIGHTS_TEST_ADMIN_PIN: pin } = process.env
if (!url || !key || !pin || !['localhost', '127.0.0.1'].includes(new URL(url).hostname)) {
  throw new Error('Use local Supabase with EIGHTS_TEST_ADMIN_PIN and the admin functions running')
}
const suffix = randomUUID().slice(0, 8)
const db = token => createClient(url, key, {
  auth: { persistSession: false },
  global: { fetch: createSessionFetch(url, { getItem: () => token }) },
})
const api = db(null)
async function ok(request) {
  const { data, error } = await request
  assert.ifError(error)
  assert.ok(!data?.error, data?.error)
  return data
}
async function denied(request) {
  const { data, error } = await request
  assert.ok(error || data?.error, 'Expected action to be denied')
}
async function player(name, guest = false) {
  const { id, token } = await ok(api.rpc('eights_guest_session'))
  const username = name + suffix
  if (!guest) await ok(api.rpc('eights_register', { p_token: token, p_username: username, p_pin: '12345' }))
  return { id, token, name: username, client: db(token), isGuest: guest }
}
const [host, first, second, guest, outsider] = await Promise.all([
  player('Host'), player('First'), player('Second'), player('Guest', true), player('Outside'),
])
const admin = await ok(api.functions.invoke('verify-admin-pin', { body: { pin } }))
const action = (action, params, token = admin.token) => api.functions.invoke('admin-action', { body: { action, params, token } })
const designate = (user, enabled = true) => ok(action('set-super-host', { userId: user.id, isSuperHost: enabled }))
await denied(action('set-super-host', { userId: guest.id, isSuperHost: true }, 'invalid'))
await Promise.all([first, second, outsider].map(user => designate(user)))

const id = 'AUTH' + suffix
const leagueId = 'L' + suffix
const seasonId = 'S' + suffix
const ownership = { owner_id: host.id, owner_name: host.name, name: 'Test' }
await ok(host.client.from('leagues').insert({ ...ownership, id: leagueId, season_count: 1 }))
await ok(host.client.from('seasons').insert({ ...ownership, id: seasonId, league_id: leagueId, series_count: 1 }))
const participants = [host, first, second, guest]
const players = participants.map(({ id, name, isGuest }) => ({ id, name, isGuest }))
const fighters = players.map(p => ({ id: 'F' + p.id, ownerId: p.id, ownerName: p.name, name: 'F' + p.name, wins: 0, losses: 0, draws: 0 }))
const room = { id, code: id, phase: 'battle', host: host.id, seriesOwnerId: host.id, players, seasonId,
  spectators: [{ id: outsider.id, name: outsider.name }],
  combatants: Object.fromEntries(fighters.map(c => [c.ownerId, [c]])), rounds: [], currentRound: 0, settings: { rosterSize: 1 } }
const save = (user, game, revision) => user.client.rpc('eights_save_room_authorized', { p_id: game.id, p_data: game, p_expected_revision: revision })
const pulse = (user, roomId = id) => user.client.rpc('eights_room_heartbeat', { p_room_id: roomId })
const claim = (user, roomId = id) => user.client.rpc('eights_claim_host_assistance', { p_room_id: roomId })
const transfer = (user, target, revision) => user.client.rpc('eights_transfer_game_host', { p_room_id: id, p_new_host: target.id, p_expected_revision: revision })
const read = async roomId => (await ok(api.from('rooms').select('data').eq('id', roomId).single())).data

assert.equal(await ok(save(host, room, null)), 0)
const draft = { ...room, id: 'DRAFT' + suffix, phase: 'draft', combatants: {} }
await ok(save(host, draft, null))
await ok(pulse(host))
await ok(pulse(first))
await denied(claim(first))
await denied(pulse(outsider))
await denied(claim(outsider))
process.stdout.write('Checking the real 60-second absence window...\n')
const started = Date.now()
await wait(55000)
await ok(pulse(first))
if (Date.now() - started < 59000) await denied(claim(first))
await wait(Math.max(0, 61000 - (Date.now() - started)))
await Promise.all([first, second, guest].map(user => ok(pulse(user))))
await denied(claim(guest))
const claims = await Promise.all([claim(first), claim(second)])
claims.forEach(r => assert.ifError(r.error))
assert.equal(claims.filter(r => r.data.acting_host_id).length, 1)
const [helper, rival] = claims[0].data.acting_host_id ? [first, second] : [second, first]
assert.equal((await ok(pulse(guest))).acting_host_id, helper.id)
assert.equal((await ok(outsider.client.rpc('eights_spectator_host_status', { p_room_id: id }))).acting_host_id, helper.id)
assert.equal((await read(id)).host, host.id)
await denied(transfer(helper, guest, 0))
await denied(save(helper, { ...room, phase: 'ended' }, 0))
await denied(save(helper, { ...room, players: players.slice(1) }, 0))
await ok(pulse(helper, draft.id))
await ok(claim(helper, draft.id))
await denied(save(helper, { ...draft, phase: 'battle' }, 0))
await denied(helper.client.rpc('eights_remove_draft_player', { p_room_id: draft.id, p_player_id: guest.id, p_expected_revision: 0 }))
const round = { id: 'R' + suffix, number: 1, combatants: fighters, picks: {}, winner: null, createdAt: Date.now(), arena: null }
const voting = { ...room, phase: 'voting', currentRound: 1, rounds: [round] }
await denied(save(rival, voting, 0))
assert.equal(await ok(save(helper, voting, 0)), 1)
const resolved = { ...round, winner: fighters[0], picks: { [helper.id]: fighters[0].id }, resolvedAt: Date.now() }
const battle = { ...voting, phase: 'battle', rounds: [resolved], combatants: applyWinner(voting, resolved, fighters[0].id) }
assert.equal(await ok(save(helper, battle, 1)), 2)
await designate(helper, false)
assert.equal((await ok(pulse(guest))).acting_host_id, null)
await denied(claim(helper))
await designate(helper)
assert.equal((await ok(pulse(helper))).acting_host_id, null)
await ok(claim(helper))

process.stdout.write('Checking that a disconnected helper must claim again...\n')
await wait(31000)
assert.equal((await ok(pulse(helper))).acting_host_id, null)
await ok(pulse(rival))
await ok(claim(rival))
const mvp = user => user.client.rpc('eights_open_room_ballot', { p_room_id: id, p_revision: 2, p_kind: 'mvp', p_pool: 'winners' })
await denied(mvp(helper))
const opened = await ok(mvp(rival))
const close = user => user.client.rpc('eights_submit_ballot', { p_award_id: opened.mvpVote.awardId, p_phase: 'nomination', p_close: true })
assert.equal((await ok(pulse(host))).acting_host_id, null)
await denied(close(rival))
await denied(claim(rival))
assert.deepEqual((await ok(close(host))).result, [])
await denied(transfer(host, guest, 2))
await denied(transfer(host, outsider, 3))
await ok(transfer(host, guest, 3))
const transferred = await read(id)
assert.equal(transferred.host, guest.id)
assert.equal(transferred.seriesOwnerId, host.id)
assert.equal(transferred.hostTransitions[0].from, host.id)
assert.equal(transferred.hostTransitions[0].to, guest.id)
assert.equal((await ok(pulse(first))).host_offline, false)
await denied(transfer(host, first, 4))
await denied(save(guest, { ...transferred, hostTransitions: [] }, 4))
await denied(save(guest, { ...transferred, seasonId: 'different' }, 4))
const nextId = 'NEXT' + suffix
const { newRoom } = prepareNextGame(transferred, { newRoomCode: nextId, hostId: guest.id })
const continueGame = game => guest.client.rpc('eights_continue_series', { p_previous_id: id, p_expected_revision: 4, p_new_room: game })
await denied(continueGame({ ...newRoom, seasonId: 'different' }))
const continued = await ok(continueGame(newRoom))
assert.equal(continued.seasonId, seasonId)
assert.equal(continued.host, guest.id)
assert.equal(continued.seriesOwnerId, host.id)
assert.equal((await read(id)).phase, 'ended')
await denied(claim(helper))
await denied(guest.client.rpc('eights_end_series_draft', { p_room_id: nextId, p_expected_revision: 0 }))

// The guest host registers on the next game. Their seat and ownership split
// survive a PIN reset, while their old device loses its session.
await ok(api.rpc('eights_register', { p_token: guest.token, p_username: guest.name, p_pin: '12345' }))
const linked = await ok(guest.client.rpc('eights_link_room_identity', { p_room_id: nextId, p_guest_token: guest.token, p_expected_revision: 0 }))
assert.equal(linked.players.find(p => p.id === guest.id).isGuest, false)
await ok(action('reset-user-pin', { username: guest.name, pin: '67890' }))
await denied(pulse(guest, nextId))
await denied(api.rpc('eights_login', { p_username: guest.name, p_pin: '12345' }))
const login = await ok(api.rpc('eights_login', { p_username: guest.name, p_pin: '67890' }))
const recovered = { ...guest, client: db(login.token) }
assert.equal((await ok(pulse(recovered, nextId))).host_id, guest.id)
for (const [table, scope] of [['leagues', leagueId], ['seasons', seasonId]]) {
  const rows = await ok(recovered.client.from(table).update({ status: 'ended' }).eq('id', scope).select())
  assert.deepEqual(rows, [])
  const record = await ok(api.from(table).select('owner_id,status').eq('id', scope).single())
  assert.deepEqual(record, { owner_id: host.id, status: 'active' })
}
await ok(host.client.rpc('eights_end_series_draft', { p_room_id: nextId, p_expected_revision: linked._revision }))
assert.equal((await read(nextId)).phase, 'ended')
process.stdout.write('Host absence, competing claims, restrictions, return and transfer passed.\n')
