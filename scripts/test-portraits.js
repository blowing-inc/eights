// Local only. Saves, opens, removes and deletes portraits through the real Edge Function and Storage.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { createSessionFetch } from '../src/sessionFetch.js'
import { testPng, testPsd } from './portrait-files.js'

const { SUPABASE_URL: url, SUPABASE_ANON_KEY: key, EIGHTS_TEST_ADMIN_PIN: pin } = process.env
if (!url || !key || !pin || !['localhost', '127.0.0.1'].includes(new URL(url).hostname)) {
  throw new Error('Use local Supabase with Storage, the functions and EIGHTS_TEST_ADMIN_PIN')
}
const suffix = randomUUID().slice(0, 8)
const client = token => createClient(url, key, {
  auth: { persistSession: false }, global: { fetch: createSessionFetch(url, { getItem: () => token }) },
})
const api = client(null)
async function ok(request) {
  const { data, error } = await request
  assert.ifError(error)
  assert.ok(!data?.error, data?.error)
  return data
}
const session = async () => {
  const actor = await ok(api.rpc('eights_guest_session'))
  return { ...actor, client: client(actor.token) }
}
// The status matters too, so read the body of a refused request.
async function portraits(body) {
  const response = await fetch(url + '/functions/v1/portraits', {
    method: 'POST', headers: { 'Content-Type': 'application/json', apikey: key, Authorization: 'Bearer ' + key }, body: JSON.stringify(body),
  })
  return { status: response.status, ...await response.json() }
}
const open = (actor, combatantId) => portraits({ action: 'open', token: actor.token, combatantId })
const upload = (link, bytes, contentType) => api.storage.from('portrait-drawings')
  .uploadToSignedUrl(link.path, link.token, new Blob([bytes], { type: contentType }), { contentType })
const PSD = 'image/vnd.adobe.photoshop'
async function save(actor, combatantId, { psd = testPsd(), png, expectedVersion = 0, requestId = randomUUID(), finish = true } = {}) {
  const request = { token: actor.token, combatantId, requestId, submit: !!png, expectedVersion }
  const started = await portraits({ ...request, action: 'begin' })
  if (!started.uploads) return { ...started, request }
  await ok(upload(started.uploads.psd, psd, PSD))
  if (png) await ok(upload(started.uploads.png, png, 'image/png'))
  return { ...finish ? await portraits({ ...request, action: 'finish' }) : {}, request, uploads: started.uploads }
}
const download = async path => {
  const response = await fetch(url + path)
  return response.ok ? Buffer.from(await response.arrayBuffer()) : null
}
const image = path => download('/storage/v1/object/public/portraits/' + path)
const shown = async id => (await ok(api.from('combatant_portraits').select('*').eq('combatant_id', id).is('removed_at', null)
  .order('submitted_at', { ascending: false })))

const [owner, drafter, host] = await Promise.all([session(), session(), session()])
const stashed = 'PA' + suffix, published = 'PB' + suffix
await ok(owner.client.from('combatants').insert([
  { id: stashed, name: 'Doodle', owner_id: owner.id, owner_name: 'Owner', status: 'stashed' },
  { id: published, name: 'Public Doodle', owner_id: owner.id, owner_name: 'Owner', status: 'published' },
]))
// The room lists the drafting player as ownerId. That must mean nothing here.
const room = { id: 'PR' + suffix, code: 'PR' + suffix, host: host.id, phase: 'battle',
  players: [owner, drafter, host].map(p => ({ id: p.id, name: p.id.slice(0, 4), isGuest: true })),
  combatants: { [drafter.id]: [{ id: published, ownerId: drafter.id, name: 'Public Doodle', wins: 0, losses: 0, draws: 0 }] },
  rounds: [], currentRound: 0, settings: { rosterSize: 1 } }
assert.equal(await ok(host.client.rpc('eights_save_room_authorized', { p_id: room.id, p_data: room, p_expected_revision: null })), 0)
for (const actor of [drafter, host]) for (const id of [stashed, published, 'missing']) {
  const refused = { status: 403, error: 'not_owner' }
  assert.deepEqual(await open(actor, id), refused)
  assert.deepEqual((({ status, error }) => ({ status, error }))(await save(actor, id, { png: testPng([1, 2, 3]) })), refused)
}
for (const token of [owner.id, '', key]) assert.equal((await open({ token }, published)).status, 401)

// Realtime must carry submissions and nothing about private drawings.
const events = []
// The private schema is asked for separately, since a refusal ends that whole subscription.
const listen = (name, filter) => new Promise((resolve, reject) => {
  const channel = api.channel(name)
    .on('postgres_changes', filter, event => events.push(event))
    .on('system', {}, message => resolve({ channel, status: message.status }))
    .subscribe((_, error) => error && reject(error))
})
assert.equal((await listen('portraits-public', { event: '*', schema: 'public' })).status, 'ok')
const refusedListener = listen('portraits-private', { event: '*', schema: 'eights_private', table: 'portrait_drawings' }).catch(() => {})

// Save for later, then open it on a second device.
const first = await save(owner, stashed, { psd: testPsd(1024, 'first') })
assert.equal(first.status, 200)
assert.equal(first.version, 1)
assert.deepEqual(await shown(stashed), [])
assert.equal((await portraits({ ...first.request, action: 'finish' })).version, 1)
assert.equal((await portraits({ ...first.request, action: 'begin' })).version, 1)
const opened = await open(owner, stashed)
assert.equal(opened.version, 1)
assert.deepEqual(await download(opened.url), testPsd(1024, 'first'))
assert.deepEqual(await open(drafter, stashed), { status: 403, error: 'not_owner' })

// The staging link outlives the save but cannot touch the saved drawing.
await upload(first.uploads.psd, testPsd(1024, 'sneaky'), PSD)
assert.deepEqual(await download((await open(owner, stashed)).url), testPsd(1024, 'first'))

// Submitting publishes one image, however often it is retried.
const png = testPng([224, 38, 43])
const submitted = await save(owner, stashed, { psd: testPsd(1024, 'second'), png, expectedVersion: 1 })
assert.equal(submitted.version, 2)
const repeats = await Promise.all([1, 2, 3].map(() => portraits({ ...submitted.request, action: 'finish' })))
repeats.forEach(r => assert.equal(r.portrait.id, submitted.portrait.id))
const [current] = await shown(stashed)
assert.equal((await shown(stashed)).length, 1)
assert.equal(current.submitted_by, owner.id)
assert.deepEqual([current.width, current.height], [512, 512])
assert.match(current.image_path, /^[0-9a-f-]{72}\.png$/)
assert.deepEqual(await image(current.image_path), png)
const cached = await fetch(url + '/storage/v1/object/public/portraits/' + current.image_path)
assert.match(cached.headers.get('cache-control'), /max-age=31536000/)
assert.equal(cached.headers.get('content-type'), 'image/png')
assert.equal(await download(opened.url), null, 'The replaced PSD should be gone')

// Nobody can list or write files, and the private file has no public address.
for (const bucket of ['portraits', 'portrait-drawings']) for (const who of [api, owner.client]) {
  const { data } = await who.storage.from(bucket).list()
  assert.deepEqual(data ?? [], [])
  assert.ok((await who.storage.from(bucket).upload('x.png', png, { contentType: 'image/png' })).error)
  assert.ok((await who.storage.from(bucket).remove([current.image_path])).data?.length !== 1)
}
assert.deepEqual(await image(current.image_path), png)
const psdPath = decodeURIComponent(new URL(url + (await open(owner, stashed)).url).pathname).split('/').pop()
assert.equal(await download('/storage/v1/object/public/portrait-drawings/' + psdPath), null)
assert.ok((await api.storage.from('portrait-drawings').download(psdPath)).error)
assert.ok((await api.schema('eights_private').from('portrait_drawings').select()).error)
assert.ok((await owner.client.rpc('eights_portrait_open', { p_token: owner.token, p_combatant_id: stashed })).error)
assert.ok((await owner.client.from('combatant_portraits').insert({ combatant_id: stashed, image_path: 'x', width: 1, height: 1, submitted_by: owner.id })).error)
assert.ok((await owner.client.from('combatant_portraits').delete().eq('id', current.id)).error)

// A stale save changes nothing and reports the version to choose from.
const stale = await save(owner, stashed, { psd: testPsd(1024, 'stale'), png, expectedVersion: 1 })
assert.deepEqual([stale.status, stale.error, stale.version], [409, 'conflict', 2])
// Two devices that both started from version 2: exactly one wins.
const race = await Promise.all(['left', 'right'].map(note => save(owner, stashed, { psd: testPsd(1024, note), expectedVersion: 2, finish: false })))
const raced = await Promise.all(race.map(r => portraits({ ...r.request, action: 'finish' })))
assert.deepEqual(raced.map(r => r.status).sort(), [200, 409])
const winner = ['left', 'right'][raced.findIndex(r => r.status === 200)]
assert.deepEqual(await download((await open(owner, stashed)).url), testPsd(1024, winner))

// Bad, missing and mislabeled files never replace anything.
for (const bad of [{ psd: Buffer.from('not a drawing, just enough bytes to have a header') }, { psd: testPsd(2048) },
  { png: testPng([0, 0, 0], 1024) }, { png: png.subarray(0, 300) }]) {
  assert.deepEqual((({ status, error }) => ({ status, error }))(await save(owner, stashed, { png, expectedVersion: 3, ...bad })), { status: 422, error: 'bad_file' })
}
const nothing = { token: owner.token, combatantId: stashed, requestId: randomUUID(), submit: true, expectedVersion: 3 }
await portraits({ ...nothing, action: 'begin' })
assert.equal((await portraits({ ...nothing, action: 'finish' })).error, 'missing_file')
assert.equal((await portraits({ ...nothing, submit: false, action: 'finish' })).error, 'invalid')
assert.equal((await portraits({ ...nothing, token: drafter.token, action: 'finish' })).error, 'invalid')
assert.equal((await open(owner, stashed)).version, 3)
assert.equal((await shown(stashed)).length, 1)
const tooBig = await portraits({ ...nothing, requestId: randomUUID(), action: 'begin' })
assert.ok((await upload(tooBig.uploads.psd, Buffer.alloc(41 * 1024 * 1024), PSD)).error, 'Oversized upload was accepted')

// Realtime delivered the submission and nothing private.
for (let i = 0; i < 100 && !events.some(e => e.new?.id === current.id); i++) await new Promise(resolve => setTimeout(resolve, 100))
assert.ok(events.some(e => e.table === 'combatant_portraits' && e.new.id === current.id))
assert.ok(events.every(e => e.schema === 'public' && !JSON.stringify(e).includes('.psd')))
await Promise.race([refusedListener, new Promise(resolve => setTimeout(resolve, 2000))])
await api.removeAllChannels()

// Registration keeps the same owner. An account that links the guest takes over, and the old session stops.
await ok(api.rpc('eights_register', { p_token: owner.token, p_username: 'Art' + suffix, p_pin: '12345' }))
assert.equal((await open(owner, stashed)).version, 3)
const roamer = await session()
const linked = 'PC' + suffix
await ok(roamer.client.from('combatants').insert({ id: linked, name: 'Guest Doodle', owner_id: roamer.id, owner_name: 'Guest', status: 'published' }))
assert.equal((await save(roamer, linked, { png })).version, 1)
// Two saves the guest began: one whose reply was lost, and one that had not finished.
const landed = await save(roamer, linked, { psd: testPsd(1024, 'landed'), png, expectedVersion: 1 })
const begun = await save(roamer, linked, { psd: testPsd(1024, 'begun'), png, expectedVersion: 2, finish: false })
const asOwner = request => ({ ...request, token: owner.token })
assert.equal((await portraits({ ...asOwner(begun.request), action: 'begin' })).error, 'not_owner')
const { token: adminToken } = await ok(api.functions.invoke('verify-admin-pin', { body: { pin } }))
const admin = (action, params, token = adminToken) => api.functions.invoke('admin-action', { body: { action, token, params } })
await ok(admin('link-guest', { guestId: roamer.id, userId: owner.id, ownerName: 'Art' + suffix, roomUpdates: [] }))
assert.equal((await open(roamer, linked)).status, 401)
assert.equal((await open(owner, linked)).version, 2)
assert.equal((await shown(linked))[0].submitted_by, roamer.id, 'The record of who submitted it stays')
// The same request IDs still work: nothing repeats, and the unfinished one completes.
const collected = await portraits({ ...asOwner(landed.request), action: 'begin' })
assert.deepEqual([collected.version, collected.portrait.id], [2, landed.portrait.id])
assert.equal((await portraits({ ...begun.request, token: drafter.token, action: 'begin' })).error, 'not_owner')
assert.ok((await portraits({ ...asOwner(begun.request), action: 'begin' })).uploads)
assert.equal((await portraits({ ...asOwner(begun.request), action: 'finish' })).version, 3)
assert.equal((await shown(linked)).length, 3)

// A recovered device can draw until its link is revoked.
const visitor = await session()
const seat = { ...room, id: 'PV' + suffix, code: 'PV' + suffix, combatants: {}, players: [host, visitor].map(p => ({ id: p.id, name: p.id.slice(0, 4), isGuest: true })) }
await ok(host.client.rpc('eights_save_room_authorized', { p_id: seat.id, p_data: seat, p_expected_revision: null }))
await ok(visitor.client.rpc('eights_room_heartbeat', { p_room_id: seat.id }))
const visiting = 'PD' + suffix
await ok(visitor.client.from('combatants').insert({ id: visiting, name: 'Visitor', owner_id: visitor.id, owner_name: 'Visitor', status: 'stashed' }))
const recovery = { p_token: host.token, p_room_id: seat.id, p_guest_id: visitor.id }
const link = await ok(api.rpc('eights_issue_guest_recovery', recovery))
const device = await ok(api.rpc('eights_redeem_guest_recovery', { p_room_id: seat.id, p_recovery_token: link.token }))
assert.equal((await save(device, visiting)).version, 1)
assert.equal((await open(host, visiting)).error, 'not_owner')
await ok(api.rpc('eights_revoke_guest_recovery', recovery))
assert.equal((await open(device, visiting)).status, 401)
assert.equal((await save(device, visiting, { expectedVersion: 1 })).status, 401)
assert.equal((await open(visitor, visiting)).version, 1)

// Admin removal brings back the earlier image and deletes the file.
const newer = await save(owner, stashed, { psd: testPsd(1024, 'newer'), png: testPng([33, 88, 214]), expectedVersion: 3 })
assert.equal((await shown(stashed))[0].id, newer.portrait.id)
assert.ok((await admin('remove-portrait', { id: newer.portrait.id }, 'invalid')).error)
assert.equal((await shown(stashed)).length, 2)
await ok(admin('remove-portrait', { id: newer.portrait.id }))
assert.deepEqual((await shown(stashed)).map(p => p.id), [current.id])
assert.equal(await image(newer.portrait.image_path), null)
assert.equal((await open(owner, stashed)).version, 4, 'Removing an image leaves the drawing')

// Deleting a stashed combatant deletes its drawing and images.
const last = (await open(owner, stashed)).url
assert.equal(await ok(owner.client.rpc('eights_delete_stashed_combatant', { p_id: stashed })), true)
assert.equal((await portraits({ action: 'cleanup' })).ok, true)
assert.equal(await image(current.image_path), null)
assert.equal(await download(last), null)
assert.equal((await open(owner, stashed)).error, 'not_owner')
await ok(admin('delete-combatant', { id: linked }))
assert.deepEqual(await shown(linked), [])
process.stdout.write('Portrait saves, access, conflicts, removal and Realtime passed.\n')
process.exit(0)
