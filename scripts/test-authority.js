// Local only. Exercise real server clocks, sessions and Edge admin actions.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { createClient } from '@supabase/supabase-js'
import { createSessionFetch } from '../src/sessionFetch.js'
import { applyWinner } from '../src/gameLogic.js'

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
const participants = [host, first, second, guest]
const players = participants.map(({ id, name, isGuest }) => ({ id, name, isGuest }))
const fighters = players.map(p => ({ id: 'F' + p.id, ownerId: p.id, ownerName: p.name, name: 'F' + p.name, wins: 0, losses: 0, draws: 0 }))
const room = { id, code: id, phase: 'battle', host: host.id, seriesOwnerId: host.id, players,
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
console.log('Checking the real 60-second absence window...')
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

console.log('Checking that a disconnected helper must claim again...')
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
console.log('Host absence, competing claims, restrictions, return and transfer passed.')
