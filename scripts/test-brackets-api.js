// Brackets through the real API, Realtime and Edge Functions. The rules themselves are covered by
// test-brackets.js. This checks what only the real services can leak or get wrong.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { createSessionFetch } from '../src/sessionFetch.js'

const url = process.env.SUPABASE_URL
const key = process.env.SUPABASE_ANON_KEY
if (!url || !key || !['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname)) {
  throw new Error('Set SUPABASE_URL and SUPABASE_ANON_KEY for the local Supabase stack')
}
const connect = token => createClient(url, key, { auth: { persistSession: false }, global: { fetch: createSessionFetch(url, { getItem: () => token }) } })
const unwrap = ({ data, error }) => { if (error) throw error; return data }
const visitor = connect(null)
async function person(name) {
  const session = unwrap(await visitor.rpc('eights_guest_session'))
  const client = connect(session.token)
  return { ...session, name, client,
    view: id => client.rpc('eights_bracket_view', { p_room_id: id }).then(unwrap),
    act: (id, action, payload, revision) => client.rpc('eights_bracket_act', { p_room_id: id, p_action: action, p_payload: payload ?? {}, p_request_id: randomUUID(), p_expected_revision: revision ?? null }).then(unwrap),
    async now(id, action, payload) { return this.act(id, action, payload, (await this.view(id))._revision) } }
}

const id = `BRK${randomUUID().replaceAll('-', '').slice(0, 10)}`
const [host, ana, ben] = await Promise.all(['Mara', 'Ana', 'Ben'].map(person))
const players = [host, ana, ben]
const room = { id, code: id, mode: 'brackets', phase: 'lobby', host: host.id, createdAt: Date.now(), spectators: [], rounds: [], combatants: {}, currentRound: 0,
  players: players.map(p => ({ id: p.id, name: p.name, isGuest: true })), settings: { fieldSize: 4, arenaCount: 2, anonymousCombatants: true, blindVoting: true } }
unwrap(await host.client.rpc('eights_save_room_authorized', { p_id: id, p_data: room, p_expected_revision: null }))

// An outsider listening to everything Realtime publishes.
const heard = []
const channel = visitor.channel(`watch-${id}`)
for (const table of ['rooms', 'awards', 'votes', 'combatant_portraits']) {
  channel.on('postgres_changes', { event: '*', schema: 'public', table }, change => heard.push(change))
}
await new Promise((resolve, reject) => channel.subscribe((status, error) => {
  if (status === 'SUBSCRIBED') resolve()
  if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') reject(error ?? new Error(status))
}))
async function hears(matches) {
  const deadline = Date.now() + 20_000
  while (!heard.some(matches)) {
    if (Date.now() > deadline) throw new Error('Realtime did not announce the change')
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}
// A subscription can report ready just before changes flow. Nudge the lobby until one arrives.
for (let attempt = 0; !heard.length; attempt++) {
  if (attempt === 20) throw new Error('Realtime never started')
  const { you: _you, actingHost: _helper, ...saved } = await host.view(id)
  unwrap(await host.client.rpc('eights_save_room_authorized', { p_id: id, p_data: { ...saved, ping: attempt }, p_expected_revision: saved._revision }))
  await new Promise(resolve => setTimeout(resolve, 500))
}

await host.now(id, 'start_draft')
const secrets = []
for (const player of players) {
  for (const slot of (await player.view(id)).draft.mine) {
    const name = `Hidden ${randomUUID()}`
    const { draft } = await player.act(id, 'submit_slot', { slotId: slot.slotId, work: { name, bio: 'A private bio' } })
    secrets.push({ owner: player, name, kind: slot.kind, id: draft.mine.find(s => s.slotId === slot.slotId).entry.id })
  }
}
// One entry is sent back and rewritten, so a creation is withheld as well as secret.
const sentBack = secrets.find(s => s.owner === ana && s.kind === 'combatant')
const redo = (await ana.view(id)).draft.mine.find(s => s.entry?.id === sentBack.id)
await host.now(id, 'veto_slot', { slotId: redo.slotId })
const rewritten = `Hidden ${randomUUID()}`
const { draft: redrafted } = await ana.act(id, 'submit_slot', { slotId: redo.slotId, work: { name: rewritten, bio: 'A second try' } })
secrets.push({ owner: ana, name: rewritten, kind: 'combatant', id: redrafted.mine.find(s => s.slotId === redo.slotId).entry.id })
const drafted = (await host.view(id))._revision
await hears(change => change.new?.data?._revision >= drafted && change.new.id === id)
const searches = secrets.map(secret => visitor.from(secret.kind === 'combatant' ? 'combatants' : 'arenas').select('*').or(`id.eq.${secret.id},name.ilike.%${secret.name}%`).then(unwrap))
assert.deepEqual((await Promise.all(searches)).flat(), [], 'search and direct links find nothing')
const counted = await visitor.from('combatants').select('id', { count: 'exact', head: true }).in('id', secrets.map(s => s.id))
assert.equal(counted.count, 0, 'counts do not give them away')
assert.equal(unwrap(await host.client.from('combatants').select('id').in('id', secrets.map(s => s.id))).length, secrets.filter(s => s.owner === host && s.kind === 'combatant').length)
for (const { id: secretId, name } of secrets) {
  assert.ok(!JSON.stringify(heard).includes(secretId) && !JSON.stringify(heard).includes(name), 'Realtime repeated a secret')
}
for (const table of ['brackets', 'bracket_forms', 'bracket_slots']) assert.ok((await visitor.schema('eights_private').from(table).select('*')).error)

// Errors reach the client with a message for the player and a code for the app.
const late = await ben.client.rpc('eights_bracket_act', { p_room_id: id, p_action: 'approve_all', p_payload: {}, p_request_id: randomUUID(), p_expected_revision: 0 })
assert.deepEqual([late.error.details, late.error.message], ['not_allowed', 'Only the host can do that.'])

await host.now(id, 'approve_all')
await host.now(id, 'begin_opening')
await host.now(id, 'skip_opening')
let view = await host.now(id, 'advance')
let round = view.rounds.find(r => r.status === 'live')
const { _revision } = await ana.act(id, 'pick', { roundId: round.id, voteNumber: 1, combatantId: round.combatants[0].id })
await hears(change => change.new?.id === id && change.new.data._revision >= _revision)
const announced = heard.filter(change => change.new?.id === id).at(-1).new.data
assert.equal(announced.rounds[0].pickedCount, 1)
assert.equal(announced.rounds[0].picks, undefined)
assert.ok(!JSON.stringify([announced.rounds, announced.opening]).includes('ownerId'), 'makers stay anonymous in Realtime')
assert.ok(!announced.you && !announced.draft?.review)

if (process.env.EIGHTS_TEST_ADMIN_PIN) {
  const { data: { token } } = await visitor.functions.invoke('verify-admin-pin', { body: { pin: process.env.EIGHTS_TEST_ADMIN_PIN } })
  const adminAction = (action, params) => visitor.functions.invoke('admin-action', { body: { action, token, params } })
  // The admin backup holds every room, combatant and player, including creations players
  // cannot read. Two more accounts and a second room put every table past one-row pages.
  for (const [i, extra] of (await Promise.all(['Backup One', 'Backup Two'].map(person))).entries()) {
    unwrap(await visitor.rpc('eights_register', { p_token: extra.token, p_username: `bu${i}-${id}`, p_pin: '12345' }))
  }
  const second = `${id}B`
  unwrap(await host.client.rpc('eights_save_room_authorized', { p_id: second, p_data: { ...room, id: second, code: second, mode: undefined, phase: 'lobby' }, p_expected_revision: null }))
  const exported = await adminAction('export', {})
  assert.ifError(exported.error)
  const paged = await adminAction('export', { pageSize: 1 })
  assert.ifError(paged.error)
  for (const table of ['rooms', 'combatants', 'users']) {
    const ids = list => list.map(row => row.id).sort()
    assert.ok(exported.data[table].length > 1, `${table} spans more than one page`)
    assert.deepEqual(ids(paged.data[table]), ids(exported.data[table]), `${table} pages add up to the whole table`)
    assert.equal(new Set(ids(paged.data[table])).size, paged.data[table].length, `${table} has no repeats`)
  }
  assert.ok(exported.data.rooms.some(r => r.id === id) && exported.data.rooms.some(r => r.id === second))
  const backedUp = new Set(exported.data.combatants.map(c => c.id))
  for (const secret of secrets.filter(s => s.kind === 'combatant')) assert.ok(backedUp.has(secret.id), `the backup holds ${secret.name}`)
  assert.equal(exported.data.combatants.find(c => c.id === sentBack.id).name, sentBack.name)
  for (const reader of [visitor, ben.client]) assert.deepEqual(unwrap(await reader.from('combatants').select('id').eq('id', sentBack.id)), [])
  for (const user of exported.data.users) assert.deepEqual(Object.keys(user).sort(), ['created_at', 'id', 'is_super_host', 'needs_reset', 'username'], 'players carry no secrets')
  assert.ok(exported.data.users.some(u => u.username === `bu0-${id}`))
  for (const pageSize of [0, 1001, 2.5, '10']) assert.equal((await adminAction('export', { pageSize })).error?.context.status, 400)
  for (const forged of [null, 'nope', token.slice(0, -2) + 'xx']) {
    const refused = await ben.client.functions.invoke('admin-action', { body: { action: 'export', token: forged, params: {} } })
    assert.equal(refused.error?.context.status, 401, 'only a verified admin gets the backup')
  }
  const revision = (await host.view(id))._revision
  assert.equal((await adminAction('end-game', { roomId: id, revision: revision - 1 })).error.context.status, 409)
  assert.ifError((await adminAction('end-game', { roomId: id, revision })).error)
  assert.equal((await host.view(id)).endedReason, 'early')
  assert.ifError((await adminAction('reopen-bracket', { roomId: id })).error)
  assert.equal((await adminAction('reopen-bracket', { roomId: id })).error.context.status, 409)
  // Merging two accounts carries a running bracket along.
  const accounts = [ben, await person('Keeper')]
  for (const [i, account] of accounts.entries()) unwrap(await visitor.rpc('eights_register', { p_token: account.token, p_username: `bk${i}-${id}`, p_pin: '12345' }))
  assert.ifError((await adminAction('merge-users', { dropUserId: ben.id, keepId: accounts[1].id, roomUpdates: [] })).error)
  assert.equal((await accounts[1].view(id)).you.role, 'player')
  assert.ok(!JSON.stringify(await host.view(id)).includes(ben.id))
}

view = await host.view(id)
while (view.phase === 'play') {
  round = view.rounds.find(r => r.status === 'live')
  view = round ? await host.now(id, 'resolve', { roundId: round.id, winnerId: round.combatants[0].id }) : await host.now(id, 'advance')
}
view = await host.now(id, 'open_award', { type: 'memorable_combatant' })
const [{ awardId }] = view.championship.awards
const choice = view.championship.champions[0].id
await ana.client.rpc('eights_submit_ballot', { p_award_id: awardId, p_phase: 'nomination', p_nominee_id: choice, p_close: false }).then(unwrap)
await host.client.rpc('eights_submit_ballot', { p_award_id: awardId, p_phase: 'nomination', p_nominee_id: null, p_close: true }).then(unwrap)
await host.now(id, 'publish')
await hears(change => change.table === 'awards' && change.new?.type === 'champion' && change.new.scope_id === id)
const awards = unwrap(await visitor.from('awards').select('type,recipient_id').eq('scope_id', id).not('awarded_at', 'is', null).order('type'))
assert.deepEqual(awards.map(a => a.type), ['champion', 'memorable_combatant', 'runner_up'])
assert.equal(unwrap(await visitor.from('combatants').select('wins').eq('id', choice).single()).wins, 2)
await visitor.removeChannel(channel)
process.stdout.write('Brackets API, Realtime secrecy, admin and publication checks passed.\n')
process.exit(0)
