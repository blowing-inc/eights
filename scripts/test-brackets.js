// Backend checks for Brackets: secrecy, authority, races, retries, corrections and publication.
// Runs the real migrations in a disposable PostgreSQL. Docker must be running.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { BracketError, Player, json, startHarness } from './bracket-harness.js'

let harness = await startHarness()
const admin = query => harness.admin(query)
const only = process.argv[2]
let passed = 0
const failures = []
const check = async (name, body) => {
  if (only && !name.includes(only)) return
  try { await body(); passed++; process.stdout.write(`  ok  ${name}\n`) } catch (error) {
    failures.push(name)
    process.stdout.write(`FAIL  ${name}\n${error.stack}\n`)
  }
  harness.release()
}
const refused = (promise, code, pattern = /./) => assert.rejects(promise, error => {
  assert.ok(error instanceof BracketError, error.stack)
  assert.equal(error.code || error.state, code, `${error.code} ${error.state}: ${error.message}`)
  assert.match(error.message, pattern)
  return true
})
const sql = value => `'${String(value).replaceAll("'", "''")}'`
const sum = list => list.reduce((total, n) => total + n, 0)

// ── The table ───────────────────────────────────────────────────────────────
let games = 0
async function lobby({ names = ['Mara', 'Ana', 'Ben'], bots = 0, settings = {}, devMode } = {}) {
  const people = await Promise.all(names.map(() => harness.guest()))
  people.forEach((person, i) => { person.name = names[i] })
  const spectator = await harness.guest()
  const id = `BR${String(++games).padStart(4, '0')}`
  const room = { id, code: id, mode: 'brackets', phase: 'lobby', host: people[0].id, createdAt: 1, spectators: [], rounds: [], combatants: {}, currentRound: 0,
    players: [...people.map(p => ({ id: p.id, name: p.name, isGuest: true })), ...Array.from({ length: bots }, (_, i) => ({ id: `bot_${id}_${i}`, name: `Bot ${i}`, isBot: true }))],
    settings: { fieldSize: 4, arenaCount: 2, ...settings }, ...(devMode ? { devMode } : {}) }
  await people[0].call(`public.eights_save_room_authorized(${sql(id)}, ${json(room)}, NULL)`)
  return { id, host: people[0], people, spectator }
}
async function drafting(options) {
  const table = await lobby(options)
  await table.host.now(table.id, 'start_draft')
  return table
}
async function fill({ id, people }) {
  await Promise.all(people.map(async person => {
    for (const slot of (await person.view(id)).draft.mine.filter(s => s.status === 'open')) {
      await person.act(id, 'submit_slot', { slotId: slot.slotId, work: { name: `Secret ${randomUUID().slice(0, 8)}`, bio: 'Hidden bio' } })
    }
  }))
}
async function playing(options) {
  const table = await drafting(options)
  await fill(table)
  await table.host.now(table.id, 'approve_all')
  await table.host.now(table.id, 'begin_opening')
  await table.host.now(table.id, 'skip_opening')
  return table
}
const live = view => view.rounds.find(r => r.status === 'live')
const byNumber = (view, number) => view.rounds.find(r => r.number === number)
async function next({ id, host }) { return live(await host.now(id, 'advance')) }
async function win(table, { side = 0, evolution } = {}) {
  const round = await next(table)
  const view = await table.host.now(table.id, 'resolve', { roundId: round.id, winnerId: round.combatants[side].id, ...(evolution ? { evolution } : {}) })
  return byNumber(view, round.number)
}
async function reviewing(options) {
  const table = await playing(options)
  let view = await table.host.view(table.id)
  while (view.phase === 'play') { await win(table); view = await table.host.view(table.id) }
  return table
}
async function correct({ id, host }, roundId, change, path = 'revise') {
  const preview = await host.preview(id, roundId, change)
  return { preview, view: await host.now(id, 'apply_correction', { roundId, change, path, previewToken: preview.previewToken }) }
}
async function register(person, name) {
  const result = await person.call(`public.eights_register(${sql(person.token)}, ${sql(name)}, '12345')`)
  assert.equal(result.id, person.id)
}
async function assist(table, helper) {
  await register(helper, `Super ${table.id}`)
  await admin(`UPDATE public.users SET is_super_host = true WHERE id = ${sql(helper.id)} RETURNING 'true'::jsonb;`)
  await admin(`UPDATE eights_private.host_watch SET since = now() - interval '5 minutes' WHERE room_id = ${sql(table.id)} RETURNING 'true'::jsonb;`)
  await admin(`DELETE FROM eights_private.room_presence WHERE room_id = ${sql(table.id)} RETURNING 'true'::jsonb;`)
  await helper.call(`public.eights_room_heartbeat(${sql(table.id)})`)
  const claimed = await helper.call(`public.eights_claim_host_assistance(${sql(table.id)})`)
  assert.equal(claimed.acting_host_id, helper.id, JSON.stringify(claimed))
}
const stats = async id => (await admin(`SELECT to_jsonb(c) FROM public.combatants c WHERE id = ${sql(id)};`))[0]

// Everything the API will return to someone with this session, including other people's games.
const tables = (await admin(`SELECT to_jsonb(tablename) FROM pg_tables WHERE schemaname = 'public' ORDER BY 1;`))
async function everything(person) {
  let text = ''
  for (const table of tables) {
    try { text += JSON.stringify(await person.read(`SELECT * FROM public.${table}`)) } catch (error) { if (error.state !== '42501') throw error }
  }
  return text
}
const entriesOf = async id => admin(`SELECT to_jsonb(f) FROM eights_private.bracket_forms f WHERE room_id = ${sql(id)};`)

// ── Lobby and deal ──────────────────────────────────────────────────────────
await check('the lobby cannot smuggle in a later phase or change its mode', async () => {
  const { id, host } = await lobby()
  const room = await host.view(id)
  delete room.you; delete room.actingHost
  const save = data => host.call(`public.eights_save_room_authorized(${sql(id)}, ${json(data)}, ${room._revision})`)
  await assert.rejects(save({ ...room, phase: 'draft' }))
  await assert.rejects(save({ ...room, phase: 'ended' }))
  await assert.rejects(save({ ...room, mode: 'classic' }))
  await assert.rejects(save({ ...room, rounds: [{ id: 'x' }] }))
  await save({ ...room, settings: { ...room.settings, fieldSize: 8 } })
})
await check('settings are checked on the server and a stale start is refused', async () => {
  for (const settings of [{ fieldSize: 5 }, { arenaCount: 0 }, { arenaSource: 'moon' }, { arenaSource: 'mixed', playerArenaCount: 2 }, { blindVoting: 'yes' }]) {
    const { id, host } = await lobby({ settings })
    await refused(host.now(id, 'start_draft'), 'invalid')
  }
  const { id, host, people } = await lobby()
  await refused(host.act(id, 'start_draft', {}, { expected: 0 - 1 }), 'stale')
  await refused(people[1].now(id, 'start_draft'), 'not_allowed')
})
await check('every deal is even, and more players than slots still all belong', async () => {
  const { id, host } = await drafting({ names: ['A', 'B', 'C'], settings: { fieldSize: 8, arenaCount: 4 } })
  const view = await host.view(id)
  assert.deepEqual(view.draft.players.map(p => p.assigned).reduce((a, b) => a + b), 12)
  const dealt = await admin(`SELECT jsonb_build_object('kind', kind, 'n', count(*)) FROM eights_private.bracket_slots WHERE room_id = ${sql(id)} GROUP BY kind, assignee;`)
  assert.deepEqual(dealt.filter(d => d.kind === 'combatant').map(d => d.n).sort(), [2, 3, 3])
  assert.deepEqual(dealt.filter(d => d.kind === 'arena').map(d => d.n).sort(), [1, 1, 2])
  const crowd = await playing({ names: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], settings: { arenaCount: 1 } })
  const round = await next(crowd)
  const idle = []
  for (const person of crowd.people) if (!(await person.view(crowd.id)).you.combatantIds.length) idle.push(person)
  assert.ok(idle.length >= 3)
  const voted = await idle[0].act(crowd.id, 'pick', { roundId: round.id, voteNumber: 1, combatantId: round.combatants[0].id })
  assert.equal(voted.you.pick, round.combatants[0].id)
})

// ── Secrecy ─────────────────────────────────────────────────────────────────
await check('a draft leaks nothing through any public table, view or Block listing', async () => {
  const table = await drafting({ settings: { arenaCount: 3 }, bots: 1 })
  const { id, host, people: [, ana, ben], spectator } = table
  const abandoned = (await ana.view(id)).draft.mine[0]
  await ana.act(id, 'save_work', { slotId: abandoned.slotId, work: { name: 'Private scribble' } })
  await ana.act(id, 'pass_off', { slotId: abandoned.slotId })
  await fill(table)
  const entries = await entriesOf(id)
  const portrayed = entries.find(e => e.kind === 'combatant' && e.submitted_by === host.id).id
  await admin(`INSERT INTO public.combatant_portraits (combatant_id, image_path, width, height, submitted_by) VALUES (${sql(portrayed)}, ${sql(`${id}.png`)}, 1, 1, ${sql(host.id)}) RETURNING 'true'::jsonb;`)
  assert.equal((await host.view(id)).draft.mine.find(s => s.entry?.id === portrayed).entry.portrait.image_path, `${id}.png`)
  for (const outsider of [spectator, ben]) {
    const seen = await everything(outsider) + JSON.stringify(await outsider.view(id))
    for (const entry of entries.filter(e => e.submitted_by !== outsider.id)) {
      assert.ok(!seen.includes(entry.id), `${entry.kind} id leaked`)
      if (!entry.snapshot.isBot) assert.ok(!seen.includes(entry.snapshot.name), `${entry.kind} name leaked`)
    }
    assert.ok(!seen.includes('Private scribble'))
    assert.ok(!seen.includes(`${id}.png`), 'a portrait would give the creation away')
    assert.equal((await outsider.view(id)).draft.review, undefined)
  }
  const block = (await ben.view(id)).draft.block
  assert.deepEqual(block, [{ slotId: abandoned.slotId, kind: abandoned.kind }])
  const taken = (await ben.act(id, 'take_on', { slotId: abandoned.slotId })).draft.mine.find(s => s.slotId === abandoned.slotId)
  assert.equal(taken.work, undefined)
  assert.equal((await ana.view(id)).draft.kept[0].work.name, 'Private scribble')
  assert.ok(!JSON.stringify(await host.view(id)).includes('Private scribble'), 'unfinished writing is private from the host too')
  assert.equal((await host.view(id)).draft.review.length, 7)
})
await check('private tables and functions are closed to the API', async () => {
  const person = await harness.guest()
  for (const table of ['brackets', 'bracket_forms', 'bracket_slots', 'bracket_work', 'bracket_rounds', 'bracket_requests']) {
    await refused(person.read(`SELECT * FROM eights_private.${table}`), '42501')
  }
  await refused(person.call(`eights_private.hidden_ids('combatant')`), '42501')
  const open = await admin(`SELECT to_jsonb(p.proname) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'eights_private' AND p.proname <> 'hidden_ids' AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));`)
  assert.deepEqual(open, [])
  for (const call of [`public.eights_admin_reopen_bracket('x')`, `public.eights_admin_end_bracket('x', 1)`, `public.eights_admin_merge_users('a','b','[]')`]) await refused(person.call(call), '42501')
})
await check('the opening reveals only what has been announced', async () => {
  const table = await drafting({ settings: { fieldSize: 8, arenaCount: 3 } })
  const { id, host, spectator } = table
  await fill(table)
  await refused(host.now(id, 'begin_opening'), 'invalid')
  await host.now(id, 'approve_all')
  let view = await host.now(id, 'begin_opening')
  assert.deepEqual([view.opening.step, view.opening.index, view.opening.total], ['combatants', 1, 8])
  await host.now(id, 'advance_opening', { step: 'combatants', index: 4 })
  const entries = await entriesOf(id)
  const shown = new Set((await spectator.view(id)).opening.combatants.map(c => c.id))
  assert.equal(shown.size, 4)
  const seen = await everything(spectator) + JSON.stringify(await spectator.view(id))
  for (const entry of entries) assert.equal(seen.includes(entry.id), shown.has(entry.id), `${entry.kind} ${shown.has(entry.id)}`)
  assert.ok((await spectator.view(id)).rounds.every(r => r.entrants.every(e => e.state !== 'known')), 'pairings wait for the bracket')
  await refused(host.now(id, 'advance_opening', { step: 'combatants', index: 2 }), 'invalid')
  await refused(host.now(id, 'advance_opening', { step: 'combatants', index: 9 }), 'invalid')
  await refused(host.now(id, 'advance_opening', { step: 'dance', index: 1 }), 'invalid')
  await refused(table.people[1].now(id, 'advance_opening', { step: 'arenas', index: 1 }), 'not_allowed')
  view = await host.now(id, 'advance_opening', { step: 'bracket', index: 1 })
  assert.ok(view.rounds.filter(r => r.stage === 0).every(r => r.entrants.every(e => e.state === 'known')))
  assert.ok(view.rounds.every(r => !r.arena), 'arena deals stay private until the round starts')
})
await check('meeting combatants in their first round hides every later pairing and the arena pool', async () => {
  const table = await playing({ settings: { fieldSize: 8, arenaCount: 3, revealField: 'meet', hideArenaPool: true } })
  const { id, spectator } = table
  let view = await spectator.view(id)
  assert.ok(view.rounds.every(r => r.entrants.every(e => e.state !== 'known')))
  assert.deepEqual([view.arenas, view.opening.combatants, view.opening.arenas], [[], [], []])
  const round = await next(table)
  view = await spectator.view(id)
  const seen = await everything(spectator) + JSON.stringify(view)
  const visible = new Set([...round.combatants.map(c => c.id), round.arena.id])
  for (const entry of await entriesOf(id)) assert.equal(seen.includes(entry.id), visible.has(entry.id))
  assert.equal(view.rounds.filter(r => r.entrants.some(e => e.state === 'known')).length, 1)
  await table.host.now(id, 'resolve', { roundId: round.id, winnerId: round.combatants[0].id })
  await table.host.now(id, 'undo_last')
  assert.ok((await spectator.view(id)).rounds[0].combatants.length === 2)
})
await check('anonymous combatants keep their maker secret until they are out, even through old favorites', async () => {
  const table = await lobby({ settings: { fieldSize: 8, arenaCount: 2, anonymousCombatants: true } })
  const { id, host, people: [, ana], spectator } = table
  await register(ana, 'Ana of Old')
  await admin(`INSERT INTO public.combatants (id, name, owner_id, owner_name, status, lineage) VALUES ('fav-old', 'Old Favorite', ${sql(ana.id)}, 'Ana of Old', 'published',
    '{"rootId":"x","generation":2,"bornFrom":{"opponentName":"Someone Ancient","parentName":"Young Favorite"}}') RETURNING 'true'::jsonb;`)
  await host.now(id, 'start_draft')
  const slot = (await ana.view(id)).draft.mine.find(s => s.kind === 'combatant')
  await ana.act(id, 'submit_slot', { slotId: slot.slotId, work: { sourceId: 'fav-old' } })
  await fill(table)
  assert.equal((await ana.view(id)).draft.mine.find(s => s.slotId === slot.slotId).entry.generation, 2)
  await host.now(id, 'approve_all'); await host.now(id, 'begin_opening'); await host.now(id, 'skip_opening')
  const makers = /ownerId|ownerName|submittedBy|coOwner|primaryOwner|isBot|isExisting|Someone Ancient/
  let view = await spectator.view(id)
  assert.equal(view.opening.combatants.length, 8)
  assert.doesNotMatch(JSON.stringify([view.rounds, view.opening]), makers)
  const human = (await entriesOf(id)).filter(e => e.kind === 'combatant' && e.id !== 'fav-old')
  const everywhere = await everything(spectator)
  // The room shows the form. The catalog row, which names its owner, stays hidden.
  const rows = await spectator.read('SELECT id FROM public.combatants')
  for (const entry of human) { assert.ok(everywhere.includes(entry.id)); assert.ok(!rows.some(r => r.id === entry.id)) }
  const round = await win(table, { evolution: { name: `Grown ${id}`, bio: '' } })
  view = await spectator.view(id)
  const [winner, loser] = byNumber(view, 1).combatants
  assert.ok(loser.ownerId && !winner.ownerId)
  assert.equal(byNumber(view, 1).evolution.authorId, undefined)
  assert.ok(!(await spectator.read('SELECT id FROM public.combatants')).some(r => r.id === round.evolution.toId))
  assert.ok((await spectator.read('SELECT id FROM public.combatants')).some(r => r.id === loser.id))
  while ((await host.view(id)).phase === 'play') await win(table)
  assert.ok(byNumber(await spectator.view(id), 1).combatants[0].ownerId, 'the championship review names everyone')
})
await check('a hidden name never gives itself away through refusals', async () => {
  const table = await playing({ settings: { fieldSize: 8, arenaCount: 2, revealField: 'meet' } })
  const { id, host } = table
  const round = await next(table)
  const hidden = (await entriesOf(id)).find(e => e.kind === 'combatant' && !e.is_shown)
  await host.now(id, 'resolve', { roundId: round.id, winnerId: round.combatants[0].id, evolution: { name: hidden.snapshot.name } })
  const other = await next(table)
  await refused(host.now(id, 'resolve', { roundId: other.id, winnerId: other.combatants[0].id, evolution: { name: round.combatants[0].name.toUpperCase() } }), 'invalid', /already exists/)
})

// ── Draft races and authority ───────────────────────────────────────────────
await check('two players reaching for one Block slot never both get it', async () => {
  const { id, people: [, ana, ben, cat] } = await drafting({ names: ['Mara', 'Ana', 'Ben', 'Cat'] })
  const { slotId } = (await ana.view(id)).draft.mine[0]
  await ana.act(id, 'pass_off', { slotId })
  const results = await Promise.allSettled([ben.act(id, 'take_on', { slotId }), cat.act(id, 'take_on', { slotId })])
  assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected'])
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'taken')
  await refused(ana.act(id, 'submit_slot', { slotId, work: { name: 'Too late' } }), 'not_allowed')
})
await check('claiming an earlier Block slot keeps existing assignment numbers', async () => {
  const { id, people } = await drafting({ names: ['Mara', 'Ana'], settings: { fieldSize: 8, arenaCount: 4 } })
  for (const kind of ['combatant', 'arena']) {
    const [first] = await admin(`SELECT to_jsonb(s) FROM eights_private.bracket_slots s WHERE room_id = ${sql(id)} AND kind = ${sql(kind)} ORDER BY ordinal LIMIT 1;`)
    const author = people.find(p => p.id === first.assignee)
    const claimant = people.find(p => p.id !== first.assignee)
    const before = (await claimant.view(id)).draft.mine.filter(s => s.kind === kind)
    await claimant.act(id, 'save_work', { slotId: before[0].slotId, work: { name: 'Still writing' } })
    await author.act(id, 'pass_off', { slotId: first.id })
    const requestId = randomUUID()
    await claimant.act(id, 'take_on', { slotId: first.id }, { requestId })
    const after = (await claimant.act(id, 'take_on', { slotId: first.id }, { requestId })).draft.mine.filter(s => s.kind === kind)
    assert.deepEqual(after.slice(0, -1).map(s => [s.slotId, s.number]), before.map(s => [s.slotId, s.number]))
    assert.equal(after.at(-1).slotId, first.id)
    assert.equal(after.at(-1).number, before.length + 1)
    assert.equal(after[0].work.name, 'Still writing')
    assert.ok(!after.at(-1).work)
  }
})
await check('the same favorite cannot enter twice, even at the same moment', async () => {
  await admin(`INSERT INTO public.combatants (id, name, owner_id, status) VALUES ('fav-twice', 'Everyone Loves Me', 'nobody', 'published') RETURNING 'true'::jsonb;`)
  const { id, people: [, ana, ben] } = await drafting({ names: ['Mara', 'Ana', 'Ben'] })
  const slots = await Promise.all([ana, ben].map(async p => (await p.view(id)).draft.mine.find(s => s.kind === 'combatant').slotId))
  const results = await Promise.allSettled([ana, ben].map((p, i) => p.act(id, 'submit_slot', { slotId: slots[i], work: { sourceId: 'fav-twice' } })))
  assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected'])
  const { reason } = results.find(r => r.status === 'rejected')
  assert.equal(reason.code, 'duplicate')
  assert.doesNotMatch(reason.message, /Ana|Ben/)
})
await check('a stashed creation that belongs to someone else cannot be used or confirmed', async () => {
  const { id, people: [, ana, ben] } = await drafting()
  await fill({ id, people: [ana] })
  const own = (await ana.view(id)).draft.mine.find(s => s.kind === 'combatant').entry
  const slot = (await ben.view(id)).draft.mine.find(s => s.kind === 'combatant')
  await refused(ben.act(id, 'submit_slot', { slotId: slot.slotId, work: { sourceId: own.id } }), 'invalid', /not available/)
  await refused(ben.act(id, 'submit_slot', { slotId: slot.slotId, work: { sourceId: 'never-existed' } }), 'invalid', /not available/)
})
await check('a repeated request acts once', async () => {
  const { id, people: [, ana, ben] } = await drafting()
  const { slotId } = (await ana.view(id)).draft.mine[0]
  const requestId = randomUUID()
  const work = { name: 'Only One Of Me' }
  await Promise.all([1, 2, 3].map(() => ana.act(id, 'submit_slot', { slotId, work }, { requestId })))
  const rows = await admin(`SELECT to_jsonb(count(*)) FROM (SELECT id FROM public.combatants WHERE name = 'Only One Of Me' UNION ALL SELECT id FROM public.arenas WHERE name = 'Only One Of Me') x;`)
  assert.equal(rows[0], 1)
  await refused(ben.act(id, 'take_on', { slotId }, { requestId }), 'invalid')
})
await check('host review: stale approval, veto back to the Stash, bots refill, Block on request', async () => {
  const table = await drafting({ bots: 1 })
  const { id, host, people: [, ana], spectator } = table
  await fill(table)
  const before = await host.view(id)
  const slot = (await ana.view(id)).draft.mine.find(s => s.kind === 'combatant')
  await ana.act(id, 'reopen_slot', { slotId: slot.slotId })
  await refused(host.act(id, 'approve_slot', { slotId: slot.slotId }, { expected: before._revision }), 'stale')
  const again = (await ana.act(id, 'submit_slot', { slotId: slot.slotId, work: { name: 'Second Thoughts' } })).draft.mine.find(s => s.slotId === slot.slotId)
  assert.equal(again.entry.id, slot.entry.id, 'the same creation, so its portrait stays')
  await refused(host.act(id, 'approve_slot', { slotId: slot.slotId }, { expected: before._revision }), 'stale')
  await refused(ana.now(id, 'approve_slot', { slotId: slot.slotId }), 'not_allowed')
  await host.now(id, 'veto_slot', { slotId: slot.slotId, note: 'Too many teeth' })
  const mine = (await ana.view(id)).draft.mine.find(s => s.slotId === slot.slotId)
  assert.deepEqual([mine.status, mine.vetoNote, mine.entry], ['vetoed', 'Too many teeth', undefined])
  const row = await stats(slot.entry.id)
  assert.deepEqual([row.status, row.source, row.owner_id], ['stashed', 'created', ana.id])
  assert.ok(!JSON.stringify(await spectator.view(id)).includes('teeth'))
  const bot = (await host.view(id)).draft.review.find(s => s.entry?.isBot)
  const refilled = (await host.now(id, 'veto_slot', { slotId: bot.slotId })).draft.review.find(s => s.slotId === bot.slotId)
  assert.equal(refilled.status, 'submitted')
  assert.notEqual(refilled.entry.name, bot.entry.name)
  await host.now(id, 'block_slot', { slotId: slot.slotId })
  assert.equal((await spectator.view(id)).draft.block.length, 1)
})
await check('leaving keeps finished work and puts the rest on the Block', async () => {
  const { id, host, people: [, ana] } = await drafting({ names: ['Mara', 'Ana'], settings: { fieldSize: 8 } })
  const [first, ...rest] = (await ana.view(id)).draft.mine
  await ana.act(id, 'submit_slot', { slotId: first.slotId, work: { name: 'Left Behind' } })
  await refused(host.act(id, 'leave_draft'), 'not_allowed')
  const view = await ana.act(id, 'leave_draft')
  assert.equal(view.you.role, undefined ?? view.you.role)
  assert.ok(view.players.find(p => p.id === ana.id).left)
  assert.equal(view.draft.block.length, rest.length)
  await refused(ana.act(id, 'take_on', { slotId: rest[0].slotId }), 'not_allowed')
  assert.ok((await host.view(id)).draft.review.some(s => s.entry?.name === 'Left Behind'))
  await assert.rejects(host.now(id, 'remove_player', { playerId: ana.id }))
  const transfer = await host.call(`public.eights_transfer_game_host(${sql(id)}, ${sql(ana.id)}, ${(await host.view(id))._revision})`).catch(error => ({ error: error.message }))
  assert.ok(transfer.error, 'someone who left cannot be made host')
})
await check('a creation in a running bracket cannot be deleted from under it', async () => {
  const table = await drafting()
  await fill(table)
  const { people: [, ana], id } = table
  const entry = (await ana.view(id)).draft.mine.find(s => s.kind === 'combatant').entry
  await assert.rejects(ana.call(`public.eights_delete_stashed_combatant(${sql(entry.id)})`), /in a bracket/)
})
await check('Classic room calls cannot touch a running bracket', async () => {
  const table = await playing()
  const { id, host } = table
  const round = await next(table)
  const [{ data, revision }] = await host.read(`SELECT data, revision FROM public.rooms WHERE id = ${sql(id)}`)
  await assert.rejects(host.call(`public.eights_save_room_authorized(${sql(id)}, ${json({ ...data, phase: 'ended' })}, ${revision})`))
  await assert.rejects(host.call(`public.eights_pick_round(${sql(id)}, ${sql(round.id)}, ${sql(round.combatants[0].id)})`))
  await assert.rejects(host.call(`public.eights_publish_game_combatants(${sql(id)}, ARRAY[${sql(round.combatants[0].id)}])`), /championship/)
  await assert.rejects(host.call(`public.eights_publish_game_arenas(${sql(id)}, ARRAY[${sql(round.arena.id)}])`), /championship/)
  assert.deepEqual((await host.read(`SELECT data FROM public.rooms WHERE id = ${sql(id)}`))[0].data, data)
})

// ── Arena sources and deals ─────────────────────────────────────────────────
async function playlist(owner, count, name) {
  const ids = Array.from({ length: count }, (_, i) => `${name}-${i}`)
  const [list] = await admin(`WITH p AS (INSERT INTO public.arena_playlists (name, owner_id, owner_name) VALUES (${sql(name)}, ${sql(owner.id)}, 'x') RETURNING id) SELECT to_jsonb(id) FROM p;`)
  await admin(`INSERT INTO public.arenas (id, name, owner_id, owner_name) SELECT id, 'Place ' || id, ${sql(owner.id)}, 'x' FROM unnest(ARRAY[${ids.map(sql)}]) id RETURNING 'true'::jsonb;`)
  await admin(`INSERT INTO public.arena_playlist_slots (playlist_id, arena_id, position) SELECT ${sql(list)}, id, n FROM unnest(ARRAY[${ids.map(sql)}]) WITH ORDINALITY x(id, n) RETURNING 'true'::jsonb;`)
  return { list, ids }
}
await check('an undersized Playlist is refused before the draft with the numbers', async () => {
  const table = await lobby({ settings: { arenaCount: 3, arenaSource: 'playlist' } })
  const { list } = await playlist(table.host, 2, `small-${table.id}`)
  const view = await table.host.view(table.id)
  delete view.you; delete view.actingHost
  await table.host.call(`public.eights_save_room_authorized(${sql(table.id)}, ${json({ ...view, settings: { ...view.settings, playlistId: list } })}, ${view._revision})`)
  await assert.rejects(table.host.now(table.id, 'start_draft'), error => error.code === 'playlist_small' && error.hint.need === 3 && error.hint.have === 2)
  assert.equal((await table.host.view(table.id)).phase, 'lobby')
  await refused(table.host.act(table.id, 'reopen', {}, { expected: 99 }), 'stale')
})
await check('a mixed pool fills around player arenas and never repeats one', async () => {
  const table = await lobby({ settings: { fieldSize: 8, arenaCount: 4, arenaSource: 'mixed', playerArenaCount: 2 } })
  const { id, host, people } = table
  const { list, ids } = await playlist(host, 3, `mix-${id}`)
  const lobbyView = await host.view(id)
  delete lobbyView.you; delete lobbyView.actingHost
  await host.call(`public.eights_save_room_authorized(${sql(id)}, ${json({ ...lobbyView, settings: { ...lobbyView.settings, playlistId: list } })}, ${lobbyView._revision})`)
  await host.now(id, 'start_draft')
  assert.ok(!JSON.stringify(await people[1].view(id)).includes(ids[0]))
  await admin(`UPDATE public.arenas SET status = 'published' WHERE id = ${sql(ids[0])} RETURNING 'true'::jsonb;`)
  const owners = []
  for (const person of people) for (const slot of (await person.view(id)).draft.mine.filter(s => s.kind === 'arena')) owners.push([person, slot])
  await owners[0][0].act(id, 'submit_slot', { slotId: owners[0][1].slotId, work: { sourceId: ids[0] } })
  await admin(`UPDATE public.arenas SET status = 'published' WHERE id = ${sql(ids[1])} RETURNING 'true'::jsonb;`)
  await refused(owners[1][0].act(id, 'submit_slot', { slotId: owners[1][1].slotId, work: { sourceId: ids[1] } }), 'duplicate', /Playlist needs/)
  await fill(table)
  await host.now(id, 'approve_all')
  await host.now(id, 'begin_opening')
  const view = await host.now(id, 'skip_opening')
  assert.equal(new Set(view.arenas.map(a => a.arena.id)).size, 4)
})
await check('deals follow their rule', async () => {
  const deals = await admin(`SELECT to_jsonb(eights_private.deal_arenas(rule, 5, 16)) FROM unnest(ARRAY['stage','exhaust','random']) rule, generate_series(1, 20);`)
  const [stage, exhaust, random] = [deals.slice(0, 20), deals.slice(20, 40), deals.slice(40)]
  assert.ok(deals.every(d => d.length === 15 && d.every(n => n >= 1 && n <= 5)))
  for (const deal of stage) {
    assert.equal(new Set(deal.slice(0, 5)).size, 5)
    assert.equal(new Set(deal.slice(8, 12)).size, 4)
    assert.equal(new Set(deal.slice(12, 14)).size, 2)
  }
  for (const deal of exhaust) for (const start of [0, 5, 10]) assert.equal(new Set(deal.slice(start, start + 5)).size, 5)
  assert.ok(random.some(d => new Set(d.slice(0, 5)).size < 5))
})

// ── Votes and decisions ─────────────────────────────────────────────────────
await check('blind picks show a count until the vote is complete, and old ballots are refused', async () => {
  const table = await playing({ settings: { blindVoting: true } })
  const { id, host, people: [, ana, ben], spectator } = table
  const round = await next(table)
  const pick = (person, side, voteNumber = 1) => person.act(id, 'pick', { roundId: round.id, voteNumber, combatantId: side === null ? null : round.combatants[side].id })
  await pick(ana, 0)
  let view = await spectator.view(id)
  assert.deepEqual([live(view).pickedCount, live(view).picks, view.you.pick ?? null], [1, undefined, null])
  assert.equal((await ana.view(id)).you.pick, round.combatants[0].id)
  const hostRound = live(await host.view(id))
  assert.deepEqual([hostRound.pickedCount, hostRound.picks, hostRound.priorVotes], [1, undefined, undefined], 'not even the host sees who picked')
  await refused(spectator.act(id, 'pick', { roundId: round.id, voteNumber: 1, combatantId: round.combatants[0].id }), 'not_allowed')
  await Promise.all([pick(ben, 1), pick(host, 1)])
  assert.equal(Object.keys(live(await spectator.view(id)).picks).length, 3, 'nobody lost a pick to a race')
  await pick(ben, null)
  assert.equal(live(await spectator.view(id)).pickedCount, 2)
  await host.now(id, 'call_vote', { roundId: round.id })
  await refused(pick(ana, 0, 1), 'stale_round')
  await pick(ana, 1, 2)
  view = await host.now(id, 'resolve', { roundId: round.id, winnerId: round.combatants[0].id })
  assert.equal(byNumber(view, 1).priorVotes.length, 1)
  await refused(pick(ana, 0, 2), 'stale_round')
})
await check('picks do not make the host stale, structural changes do', async () => {
  const table = await playing()
  const { id, host, people: [, ana] } = table
  const round = await next(table)
  const seen = (await host.view(id))._revision
  await ana.act(id, 'pick', { roundId: round.id, voteNumber: 1, combatantId: round.combatants[0].id })
  await host.act(id, 'resolve', { roundId: round.id, winnerId: round.combatants[0].id }, { expected: seen })
  await refused(host.act(id, 'advance', {}, { expected: seen }), 'stale')
  const requestId = randomUUID()
  const fresh = (await host.view(id))._revision
  await Promise.all([1, 2].map(() => host.act(id, 'advance', {}, { expected: fresh, requestId })))
  assert.equal((await host.view(id)).rounds.filter(r => r.status === 'live').length, 1)
})
await check('before the final a round must send someone on', async () => {
  const table = await playing({ settings: { allowMerges: false, allowEvolutions: false } })
  const { id, host } = table
  const round = await next(table)
  const ids = round.combatants.map(c => c.id)
  await refused(host.now(id, 'resolve', { roundId: round.id, draw: true }), 'invalid', /final/)
  await refused(host.now(id, 'resolve', { roundId: round.id, merge: { primaryId: ids[0], name: 'No' } }), 'not_allowed')
  await refused(host.now(id, 'resolve', { roundId: round.id, winnerId: ids[0], evolution: { name: 'No' } }), 'not_allowed')
  await refused(host.now(id, 'resolve', { roundId: round.id }), 'invalid')
  await refused(host.now(id, 'resolve', { roundId: round.id, winnerId: ids[0], draw: true }), 'invalid')
  await refused(host.now(id, 'resolve', { roundId: round.id, winnerId: 'someone-else' }), 'stale_round')
  await refused(host.now(id, 'start_round', { roundId: (await host.view(id)).rounds[1].id }), 'invalid')
})
await check('delegated writing can be taken back, declined and never raced past', async () => {
  const table = await playing({ bots: 1, settings: { arenaEvolutionEnabled: true, anonymousCombatants: true } })
  const { id, host, people: [, ana, ben], spectator } = table
  const round = await next(table)
  const winnerId = round.combatants[0].id
  await host.now(id, 'request_evolution', { roundId: round.id, winnerId, writerId: ana.id })
  assert.deepEqual((await ana.view(id)).you.writing, [{ roundId: round.id, kind: 'evolution' }])
  await refused(ben.act(id, 'write_evolution', { roundId: round.id, name: 'Not yours' }), 'not_allowed')
  await host.now(id, 'take_back', { roundId: round.id, kind: 'evolution' })
  await refused(ana.act(id, 'write_evolution', { roundId: round.id, name: 'Too slow' }), 'not_allowed', /took this one back/)
  await host.now(id, 'request_evolution', { roundId: round.id, winnerId, writerId: ana.id })
  await ana.act(id, 'decline_writing', { roundId: round.id, kind: 'evolution' })
  assert.equal(live(await host.view(id)).evolutionPending, undefined)
  await refused(host.now(id, 'request_evolution', { roundId: round.id, winnerId, writerId: (await host.view(id)).players.find(p => p.isBot).id }), 'not_allowed')
  const makers = new Map((await entriesOf(id)).map(e => [e.id, e.snapshot.ownerId]))
  const human = round.combatants.find(c => !String(makers.get(c.id)).startsWith('bot_'))
  if (human) {
    const asked = live(await host.now(id, 'request_evolution', { roundId: round.id, winnerId: human.id, writerOf: human.id }))
    assert.deepEqual(asked.evolutionPending, { winnerId: human.id, writerOf: human.id })
    assert.ok(!JSON.stringify(live(await spectator.view(id))).includes(makers.get(human.id)), 'the request does not name the maker')
  }
  await host.now(id, 'request_arena_evolution', { roundId: round.id, writerId: ben.id })
  await ben.act(id, 'write_arena_evolution', { roundId: round.id, name: 'Same Place, Flooded', bio: 'Wet', houseRules: 'Swim' })
  await refused(host.now(id, 'write_arena_evolution', { roundId: round.id, name: 'Again' }), 'invalid')
  const view = await host.view(id)
  assert.equal(view.rounds[0].arenaEvolution.authorName, 'Ben')
  assert.ok(view.arenas.some(a => a.arena.name === 'Same Place, Flooded'))
})
await check('an evolved arena returns in its own place', async () => {
  const table = await playing({ settings: { arenaCount: 1, arenaEvolutionEnabled: true } })
  const { id, host } = table
  const first = await next(table)
  await host.now(id, 'resolve', { roundId: first.id, winnerId: first.combatants[0].id })
  await host.now(id, 'write_arena_evolution', { roundId: first.id, name: 'After The Flood', bio: 'Mud', houseRules: '' })
  const second = await next(table)
  assert.equal(second.arena.name, 'After The Flood')
  assert.equal(byNumber(await host.view(id), 1).arena.id, first.arena.id)
  await refused(host.now(id, 'write_arena_evolution', { roundId: first.id, name: 'Late' }), 'stale_round')
})

// ── Temporary help ──────────────────────────────────────────────────────────
await check('a Super Host can keep play moving and nothing more', async () => {
  const table = await drafting({ names: ['Mara', 'Ana', 'Ben'] })
  const { id, host, people: [, ana] } = table
  await fill(table)
  await assist(table, ana)
  let view = await ana.view(id)
  assert.deepEqual([view.you.canHost, view.you.isHost, view.draft.review, view.actingHost], [true, false, undefined, ana.id])
  const slotId = (await host.view(id)).draft.review[0].slotId
  for (const action of ['approve_slot', 'approve_all', 'veto_slot', 'block_slot', 'remove_player', 'begin_opening', 'end_early']) {
    await refused(ana.now(id, action, { slotId, playerId: host.id }), 'not_allowed')
  }
  await host.now(id, 'approve_all'); await host.now(id, 'begin_opening')
  await refused(ana.now(id, 'skip_opening'), 'not_allowed')
  await host.now(id, 'advance_opening', { step: 'bracket', index: 1 })
  await admin(`UPDATE eights_private.host_watch SET since = now() - interval '5 minutes' WHERE room_id = ${sql(id)} RETURNING 'true'::jsonb;`)
  await ana.call(`public.eights_room_heartbeat(${sql(id)})`)
  await ana.call(`public.eights_claim_host_assistance(${sql(id)})`)
  view = await ana.now(id, 'advance')
  assert.equal(view.opening.step, 'done')
  const round = live(view)
  await ana.now(id, 'resolve', { roundId: round.id, winnerId: round.combatants[0].id })
  for (const [action, payload] of [['undo_last'], ['apply_correction', { roundId: round.id, change: { winnerId: round.combatants[1].id } }], ['end_early'], ['publish']]) {
    await refused(ana.now(id, action, payload), 'not_allowed')
  }
  await refused(ana.preview(id, round.id, { winnerId: round.combatants[1].id }), 'not_allowed')
  await host.call(`public.eights_room_heartbeat(${sql(id)})`)
  await refused(ana.now(id, 'advance'), 'not_allowed')
})

await check('host absence and return preserve each bracket phase', async () => {
  for (const phase of ['lobby', 'draft', 'opening', 'play', 'review']) {
    const table = await lobby({ names: ['Mara', 'Ana'] })
    const { id, host, people: [, helper] } = table
    if (phase !== 'lobby') await host.now(id, 'start_draft')
    if (!['lobby', 'draft'].includes(phase)) {
      await fill(table)
      await host.now(id, 'approve_all')
      await host.now(id, 'begin_opening')
    }
    if (['play', 'review'].includes(phase)) await host.now(id, 'skip_opening')
    if (phase === 'play') await next(table)
    if (phase === 'review') {
      for (let i = 0; i < 3; i++) await win(table)
    }
    const before = await host.view(id)
    assert.equal(before.phase, phase)
    await host.call(`public.eights_room_heartbeat(${sql(id)})`)
    await assist(table, helper)
    const assisted = await helper.view(id)
    assert.equal(assisted.actingHost, helper.id, phase)
    assert.equal(assisted.you.isHost, false, phase)
    if (phase === 'draft') await refused(helper.now(id, 'approve_all'), 'not_allowed')
    if (phase === 'opening') await refused(helper.now(id, 'skip_opening'), 'not_allowed')
    if (phase === 'review') await refused(helper.now(id, 'publish'), 'not_allowed')
    await host.call(`public.eights_room_heartbeat(${sql(id)})`)
    const returned = await host.view(id)
    assert.equal(returned.actingHost, null, phase)
    for (const key of ['phase', 'draft', 'opening', 'rounds', 'championship']) assert.deepEqual(returned[key], before[key], `${phase}: ${key}`)
    assert.equal((await helper.view(id)).you.canHost, false, phase)
  }
})

await check('host transfer preserves a pending writing decision and changes authority', async () => {
  const table = await playing({ names: ['Mara', 'Ana', 'Ben'] })
  const { id, host, people: [, nextHost, writer] } = table
  const round = await next(table)
  await host.now(id, 'request_evolution', { roundId: round.id, winnerId: round.combatants[0].id, writerId: writer.id })
  const pending = live(await host.view(id)).evolutionPending
  const revision = (await host.view(id))._revision
  assert.ok((await nextHost.call(`public.eights_transfer_game_host(${sql(id)}, ${sql(nextHost.id)}, ${revision})`)).error)
  assert.deepEqual(await host.call(`public.eights_transfer_game_host(${sql(id)}, ${sql(nextHost.id)}, ${revision})`), { ok: true })
  assert.deepEqual(live(await nextHost.view(id)).evolutionPending, pending)
  await refused(host.now(id, 'take_back', { roundId: round.id, kind: 'evolution' }), 'not_allowed')
  await nextHost.now(id, 'take_back', { roundId: round.id, kind: 'evolution' })
  await refused(writer.now(id, 'write_evolution', { roundId: round.id, name: 'Too late' }), 'not_allowed')
  const resolved = await nextHost.now(id, 'resolve', { roundId: round.id, winnerId: round.combatants[0].id })
  assert.equal(byNumber(resolved, round.number).winner.id, round.combatants[0].id)
})

// ── Corrections ─────────────────────────────────────────────────────────────
await check('undo plays the same matchup again without a reshuffle', async () => {
  const table = await playing({ settings: { arenaCount: 2, arenaEvolutionEnabled: true } })
  const { id, host, people: [, ana] } = table
  const first = await next(table)
  await ana.act(id, 'pick', { roundId: first.id, voteNumber: 1, combatantId: first.combatants[0].id })
  await ana.act(id, 'chat', { roundId: first.id, text: 'Robbed' })
  await host.now(id, 'resolve', { roundId: first.id, winnerId: first.combatants[0].id, evolution: { name: `Undone ${id}` } })
  await host.now(id, 'write_arena_evolution', { roundId: first.id, name: 'Gone Again' })
  const second = await next(table)
  await ana.act(id, 'chat', { roundId: second.id, text: 'On to the next' })
  const view = await host.now(id, 'undo_last')
  const [r1, r2] = [byNumber(view, 1), byNumber(view, 2)]
  assert.deepEqual([r1.status, r1.voteNumber, r1.picks, r1.evolution, r1.arenaEvolution], ['live', 2, {}, undefined, undefined])
  assert.deepEqual(r1.combatants.map(c => c.id), first.combatants.map(c => c.id))
  assert.equal(r1.arena.id, first.arena.id)
  assert.equal(r1.chat[0].text, 'Robbed')
  assert.equal(r1.superseded.at(-1).picks[ana.id], first.combatants[0].id)
  assert.deepEqual([r2.status, r2.superseded[0].chat[0].text], ['ready', 'On to the next'])
  await refused(ana.act(id, 'pick', { roundId: first.id, voteNumber: 1, combatantId: first.combatants[0].id }), 'stale_round')
  const redone = byNumber(await host.now(id, 'resolve', { roundId: first.id, winnerId: first.combatants[0].id, evolution: { name: `Undone ${id}` } }), 1)
  assert.equal(redone.evolution.toId, r1.superseded.at(-1).evolution.toId, 'the same story keeps the same form')
  const again = await next(table)
  assert.deepEqual([again.combatants.map(c => c.id), again.arena.id], [second.combatants.map(c => c.id), second.arena.id])
})
await check('a spelling correction changes words everywhere and nothing else', async () => {
  const table = await playing()
  const { id, host } = table
  const first = await win(table, { evolution: { name: `Mispeled ${id}`, bio: '' } })
  await win(table)
  const { preview, view } = await correct(table, first.id, { rename: { combatantId: first.winner.id, name: 'Properly Spelled', bio: 'Edited' } })
  assert.deepEqual([preview.spelling, preview.affected, preview.kept.length], [true, [], 1])
  assert.equal(byNumber(view, 1).evolution.fromName, 'Properly Spelled')
  assert.equal(byNumber(view, 3).combatants[0].bornFrom.parentName, 'Properly Spelled')
  assert.equal((await stats(first.winner.id)).name, 'Properly Spelled')
  assert.equal((await stats(first.evolution.toId)).lineage.bornFrom.parentName, 'Properly Spelled')
  assert.ok(view.opening.combatants.some(c => c.name === 'Properly Spelled'))
  assert.equal(view.repair, null)
  await host.now(id, 'advance')
  await correct(table, first.id, { arena: { name: 'Fixed Arena' } })
  assert.equal(byNumber(await host.view(id), 1).arena.name, 'Fixed Arena')
})
for (const path of ['revise', 'replay']) {
  await check(`a changed winner repairs only what depended on it (${path})`, async () => {
    const table = await playing({ settings: { fieldSize: 8, arenaCount: 3 } })
    const { id, host, people: [, ana] } = table
    const first = await win(table)
    for (let i = 0; i < 4; i++) await win(table) // rounds 2 to 5, where 5 is fed by 1 and 2
    const current = await next(table) // round 6 is live and unrelated
    await ana.act(id, 'pick', { roundId: current.id, voteNumber: 1, combatantId: current.combatants[0].id })
    const change = { winnerId: first.combatants[1].id }
    const untouched = await host.view(id)
    const { preview, view } = await correct(table, first.id, change, path)
    const fifth = byNumber(view, 5)
    assert.deepEqual(preview.affected, [{ roundId: fifth.id, reason: 'entrants' }])
    assert.deepEqual(preview.kept, [2, 3, 4, 6].map(n => byNumber(view, n).id))
    assert.deepEqual(view.repair, { path, roundIds: [fifth.id] })
    assert.deepEqual([fifth.status, fifth.winner, fifth.combatants[0].id], ['affected', null, first.combatants[1].id])
    assert.deepEqual(byNumber(view, 6), byNumber(untouched, 6), 'the live round is untouched')
    assert.deepEqual(fifth.arena, byNumber(untouched, 5).arena, 'the deal holds')
    await refused(host.now(id, 'undo_last'), 'invalid')
    let repaired
    if (path === 'revise') {
      repaired = await host.now(id, 'revise_round', { roundId: fifth.id, winnerId: fifth.combatants[1].id })
      assert.deepEqual([byNumber(repaired, 5).isRevision, byNumber(repaired, 5).picks], [true, {}])
    } else {
      repaired = await host.now(id, 'start_round', { roundId: fifth.id })
      const replay = byNumber(repaired, 5)
      assert.equal(replay.status, 'live')
      await refused(ana.act(id, 'pick', { roundId: fifth.id, voteNumber: 1, combatantId: fifth.combatants[0].id }), 'stale_round')
      await ana.act(id, 'pick', { roundId: fifth.id, voteNumber: replay.voteNumber, combatantId: fifth.combatants[1].id })
      repaired = await host.now(id, 'resolve', { roundId: fifth.id, winnerId: fifth.combatants[1].id })
    }
    assert.equal(byNumber(repaired, 5).superseded.length, 1)
    assert.equal(repaired.repair, null)
    assert.equal(live(repaired).id, current.id)
    assert.equal(live(await ana.view(id)).picks[ana.id], current.combatants[0].id)
  })
}
await check('an old preview cannot be confirmed', async () => {
  const table = await playing({ settings: { fieldSize: 8 } })
  const { id, host } = table
  const first = await win(table)
  const change = { winnerId: first.combatants[1].id }
  const before = JSON.stringify(await host.view(id))
  const { previewToken } = await host.preview(id, first.id, change)
  assert.equal(JSON.stringify(await host.view(id)), before, 'a preview writes nothing')
  await win(table)
  await refused(host.now(id, 'apply_correction', { roundId: first.id, change, previewToken }), 'stale')
  await refused(host.now(id, 'apply_correction', { roundId: first.id, change: { winnerId: first.combatants[0].id }, previewToken }), 'stale')
})
await check('a nested merge, a returning arena and a waiting writer all come through a correction', async () => {
  const table = await playing({ settings: { fieldSize: 8, arenaCount: 1, arenaEvolutionEnabled: true } })
  const { id, host, people: [, ana] } = table
  const r1 = await next(table)
  await host.now(id, 'resolve', { roundId: r1.id, merge: { primaryId: r1.combatants[0].id, name: `Knot ${id}`, mergeNote: 'tangled' } })
  await host.now(id, 'write_arena_evolution', { roundId: r1.id, name: 'Second Skin' })
  for (let i = 0; i < 3; i++) await win(table)
  const r5 = await next(table)
  await host.now(id, 'resolve', { roundId: r5.id, merge: { primaryId: r5.combatants[0].id, name: `Bigger Knot ${id}` } })
  const r6 = await next(table)
  await host.now(id, 'request_evolution', { roundId: r6.id, winnerId: r6.combatants[0].id, writerId: ana.id })
  // Changing who merged breaks round five. Round six is elsewhere and keeps its writer.
  let { preview, view } = await correct(table, r1.id, { winnerId: r1.combatants[0].id })
  assert.deepEqual(preview.affected.map(a => a.roundId), [r5.id])
  assert.equal(byNumber(view, 6).evolutionPending.writerId, ana.id)
  assert.equal(byNumber(view, 1).arenaEvolution.toName, 'Second Skin', 'the arena story was never in question')
  view = await host.now(id, 'revise_round', { roundId: r5.id, merge: { primaryId: r1.combatants[0].id, name: `Bigger Knot ${id}` } })
  const knot = byNumber(view, 5).merge
  assert.notEqual(knot.toId, byNumber(view, 5).superseded[0].merge.toId, 'different parents make a different form')
  await ana.act(id, 'write_evolution', { roundId: r6.id, name: `Patient ${id}` })
  // Taking back the arena evolution touches everything played there since.
  const removed = await host.preview(id, r1.id, { arenaEvolution: null })
  assert.deepEqual(removed.affected.map(a => a.roundId), view.rounds.slice(1, 6).map(r => r.id))
  await refused(host.preview(id, byNumber(view, 2).id, { arenaEvolution: { name: 'Retroactive' } }), 'invalid')
  const final = await next(table)
  view = await host.now(id, 'resolve', { roundId: final.id, winnerId: final.combatants[0].id })
  assert.equal(view.phase, 'review')
  assert.equal((await stats(knot.toId)).lineage.generation, 1)
  assert.equal((await stats(knot.toId)).lineage.coParentIds.length, 1)
  const outcome = final.combatants[0].id
  const undone = await host.now(id, 'undo_last')
  assert.equal(byNumber(undone, final.number).status, 'live')
  assert.equal(byNumber(undone, final.number).superseded.at(-1).winner.id, outcome)
  view = await host.now(id, 'resolve', { roundId: final.id, winnerId: outcome })
  assert.equal(byNumber(view, 6).evolution.authorId, ana.id)
  assert.equal(byNumber(view, 5).merge.toId, knot.toId)
  await host.now(id, 'publish')
  assert.equal((await host.view(id)).championship.champions[0].id, outcome)
  assert.equal((await stats(outcome)).wins, 1)
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_reopen_bracket(${sql(id)});`)
  assert.equal((await stats(outcome)).wins, 0)
  await host.now(id, 'publish')
  assert.equal((await stats(outcome)).wins, 1)
})
await check('a repair that ends with the same form leaves later rounds alone', async () => {
  const table = await playing({ settings: { fieldSize: 8, arenaCount: 2 } })
  const { id, host } = table
  const r1 = await win(table, { evolution: { name: `Steady ${id}` } })
  for (let i = 0; i < 4; i++) await win(table)
  const { view } = await correct(table, r1.id, { winnerId: r1.combatants[0].id })
  assert.equal(view.repair.roundIds.length, 1)
  const back = await correct(table, r1.id, { evolution: { name: `Steady ${id}` } })
  assert.equal(back.view.repair, null)
  assert.equal(byNumber(back.view, 5).status, 'resolved')
  assert.equal(byNumber(back.view, 1).superseded.length, 2)
  assert.equal(byNumber(back.view, 1).evolution.authorId, host.id)
})

// ── Endings ─────────────────────────────────────────────────────────────────
const awardsFor = id => admin(`SELECT to_jsonb(a) FROM public.awards a WHERE scope_id = ${sql(id)} ORDER BY type, recipient_id;`)
const endings = {
  'ordinary victory': (a, b) => [{ winnerId: a }, () => [[a], b]],
  'victory with evolution': (a, b, id) => [{ winnerId: a, evolution: { name: `Crowned ${id}` } }, final => [[final.evolution.toId], b]],
  merge: (a, b, id) => [{ merge: { primaryId: b, name: `Both ${id}` } }, final => [[final.merge.toId], null]],
  'draw without a merge': (a, b) => [{ draw: true }, () => [[a, b], null]]
}
for (const [name, ending] of Object.entries(endings)) {
  await check(`championship: ${name}`, async () => {
    const table = await playing({ settings: { allowMerges: name !== 'draw without a merge' } })
    const { id, host } = table
    await win(table); await win(table)
    const final = await next(table)
    const [result, expected] = ending(...final.combatants.map(c => c.id), id)
    let view = await host.now(id, 'resolve', { roundId: final.id, ...result })
    const [champions, runnerUp] = expected(byNumber(view, 3))
    assert.equal(view.phase, 'review')
    assert.deepEqual(view.championship.champions.map(c => c.id).sort(), [...champions].sort())
    assert.equal(view.championship.runnerUp?.id ?? null, runnerUp)
    assert.deepEqual(await awardsFor(id), [], 'nothing is permanent before publication')
    assert.equal(sum((await Promise.all(final.combatants.map(c => stats(c.id)))).map(c => c.wins + c.losses + c.draws)), 0)
    view = await host.now(id, 'publish')
    assert.deepEqual([view.phase, view.endedReason], ['ended', 'published'])
    const awards = await awardsFor(id)
    assert.deepEqual(awards.filter(a => a.type === 'champion').map(a => [a.recipient_id, a.co_award]).sort(), champions.map(c => [c, champions.length > 1]).sort())
    assert.deepEqual(awards.filter(a => a.type === 'runner_up').map(a => a.recipient_id), runnerUp ? [runnerUp] : [])
  })
}
await check('publication credits the final record exactly once', async () => {
  const table = await playing({ bots: 1 })
  const { id, host, people: [, ana], spectator } = table
  const r1 = await next(table)
  await ana.act(id, 'react', { roundId: r1.id, combatantId: r1.combatants[1].id, emoji: 'heart' })
  await host.now(id, 'resolve', { roundId: r1.id, winnerId: r1.combatants[0].id, evolution: { name: `Replaced ${id}` } })
  const replaced = byNumber(await host.view(id), 1).evolution.toId
  await win(table); await win(table)
  let { view } = await correct(table, r1.id, { winnerId: r1.combatants[1].id })
  await refused(host.now(id, 'publish'), 'stale')
  const final = byNumber(view, 3)
  view = await host.now(id, 'revise_round', { roundId: final.id, winnerId: r1.combatants[1].id })
  assert.equal(view.phase, 'review')
  const requestId = randomUUID()
  const expected = view._revision
  await Promise.all([1, 2, 3].map(() => host.act(id, 'publish', {}, { expected, requestId })))
  await refused(host.act(id, 'publish', {}, { expected }), 'stale')
  const entries = new Map((await entriesOf(id)).map(e => [e.id, e]))
  for (const entry of entries.values()) {
    if (entry.kind !== 'combatant' || entry.snapshot.isBot) continue
    const row = await stats(entry.id)
    const wins = view.rounds.filter(r => r.winner.id === entry.id).length
    const losses = view.rounds.filter(r => r.winner.id !== entry.id && r.combatants.some(c => c.id === entry.id)).length
    assert.deepEqual([row.wins, row.losses, row.status], [wins, losses, entry.id === replaced ? 'stashed' : 'published'], entry.snapshot.name)
  }
  if (!entries.get(r1.combatants[1].id).snapshot.isBot) assert.equal((await stats(r1.combatants[1].id)).reactions_heart, 1)
  for (const [action, payload] of [['undo_last'], ['apply_correction', { roundId: r1.id, change: {} }], ['end_early'], ['open_award', { type: 'favorite_arena' }], ['chat', { roundId: r1.id, text: 'x' }]]) {
    await assert.rejects(host.now(id, action, payload))
  }
  await refused(host.now(id, 'reopen'), 'not_allowed', /admin/)
  assert.ok((await spectator.read('SELECT id FROM public.combatants')).some(c => c.id === r1.combatants[0].id) || entries.get(r1.combatants[0].id).snapshot.isBot)

  await refused(spectator.call(`public.eights_admin_reopen_bracket(${sql(id)})`), '42501')
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_reopen_bracket(${sql(id)});`)
  for (const entry of entries.values()) {
    if (entry.kind !== 'combatant' || entry.snapshot.isBot) continue
    const row = await stats(entry.id)
    assert.deepEqual([row.wins, row.losses, row.reactions_heart, row.status], [0, 0, 0, 'stashed'], 'reopening takes back exactly what was given')
  }
  assert.deepEqual(await awardsFor(id), [])
  assert.equal((await host.view(id)).phase, 'review')
  await host.now(id, 'publish')
  assert.equal((await awardsFor(id)).filter(a => a.type === 'champion').length, 1)
})
await check('a test game and a bot champion earn no careers', async () => {
  const table = await reviewing({ devMode: true })
  await table.host.now(table.id, 'publish')
  assert.deepEqual(await awardsFor(table.id), [])
  assert.ok((await entriesOf(table.id)).filter(e => e.kind === 'combatant').length === 4)
  for (const entry of (await entriesOf(table.id)).filter(e => e.kind === 'combatant')) assert.equal((await stats(entry.id)).wins, 0)
})
await check('an early end keeps every secret and resumes exactly where it stopped', async () => {
  for (const stop of ['draft', 'opening', 'play']) {
    const table = await drafting({ settings: { fieldSize: 8 } })
    const { id, host, spectator, people: [, ana] } = table
    await fill(table)
    if (stop !== 'draft') { await host.now(id, 'approve_all'); await host.now(id, 'begin_opening') }
    if (stop === 'play') { await host.now(id, 'skip_opening'); const r = await next(table); await ana.act(id, 'pick', { roundId: r.id, voteNumber: 1, combatantId: r.combatants[0].id }) }
    const before = await host.view(id)
    const ended = await host.now(id, 'end_early')
    assert.deepEqual([ended.phase, ended.endedReason, ended.endedEarly, ended.championship], ['ended', 'early', true, undefined])
    // The host keeps their private review, so a saved copy has to leave it out (src/export.js).
    if (stop === 'draft') { assert.ok(ended.draft.review.some(s => s.entry)); assert.equal((await spectator.view(id)).draft.review, undefined) }
    assert.deepEqual(await awardsFor(id), [])
    const seen = await everything(spectator)
    for (const entry of (await entriesOf(id)).filter(e => !e.is_shown)) assert.ok(!seen.includes(entry.snapshot.name))
    await refused(ana.now(id, 'reopen'), 'not_allowed')
    const after = await host.now(id, 'reopen')
    for (const view of [before, after]) { delete view._revision }
    assert.deepEqual(after, before)
  }
})
await check('an admin can end and reopen a bracket', async () => {
  const table = await playing()
  const { id, host } = table
  await assert.rejects(admin(`SELECT to_jsonb(1) FROM public.eights_admin_end_bracket(${sql(id)}, 1);`), /Game changed/)
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_end_bracket(${sql(id)}, ${(await host.view(id))._revision});`)
  assert.equal((await host.view(id)).endedReason, 'early')
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_reopen_bracket(${sql(id)});`)
  assert.equal((await host.view(id)).phase, 'play')
  const waiting = await lobby()
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_end_bracket(${sql(waiting.id)}, ${(await waiting.host.view(waiting.id))._revision});`)
  assert.equal((await waiting.host.view(waiting.id)).phase, 'ended')
  await refused(waiting.host.now(waiting.id, 'reopen'), 'stale')
})

// ── Awards ──────────────────────────────────────────────────────────────────
const ballot = (person, awardId, phase, nominee = null, close = false) =>
  person.call(`public.eights_submit_ballot(${sql(awardId)}, ${sql(phase)}, ${nominee === null ? 'NULL' : sql(nominee)}, ${close})`)
const awardOf = (view, type) => view.championship.awards.find(a => a.type === type)?.awardId
await check('host absence during an award leaves the decision and ballots intact', async () => {
  const table = await reviewing({ names: ['Mara', 'Ana', 'Ben'] })
  const { id, host, people: [, helper, voter], spectator } = table
  const opened = await host.now(id, 'open_award', { type: 'memorable_round' })
  const awardId = awardOf(opened, 'memorable_round')
  const [award] = await spectator.read(`SELECT * FROM public.awards WHERE id = ${sql(awardId)}`)
  await ballot(voter, awardId, 'nomination', award.ballot_state.nominees[0].id)
  const [before] = await spectator.read(`SELECT ballot_state FROM public.awards WHERE id = ${sql(awardId)}`)
  await assist(table, helper)
  await refused(helper.now(id, 'publish'), 'not_allowed')
  await host.call(`public.eights_room_heartbeat(${sql(id)})`)
  const [after] = await spectator.read(`SELECT ballot_state FROM public.awards WHERE id = ${sql(awardId)}`)
  assert.deepEqual(after, before)
  await ballot(host, awardId, 'nomination', null, true)
  assert.equal((await host.now(id, 'publish')).endedReason, 'published')
})
await check('awards use the existing ballot: abstaining, a runoff and a shared result', async () => {
  const table = await reviewing({ names: ['Mara', 'Ana', 'Ben', 'Cat'], bots: 1 })
  const { id, host, people, spectator } = table
  await refused(people[1].now(id, 'open_award', { type: 'favorite_arena' }), 'not_allowed')
  await refused(host.now(id, 'open_award', { type: 'mvp' }), 'invalid')
  const view = await host.now(id, 'open_award', { type: 'memorable_round' })
  const awardId = awardOf(view, 'memorable_round')
  let [award] = await spectator.read(`SELECT * FROM public.awards WHERE id = ${sql(awardId)}`)
  assert.deepEqual([award.ballot_state.nominees.length, award.ballot_state.nominees[0].type, Object.keys(award.ballot_state.voters).length], [3, 'round', 4])
  const [x, y] = award.ballot_state.nominees.map(n => n.id)
  await refused(host.now(id, 'publish'), 'invalid', /Close the open award/)
  await assert.rejects(ballot(spectator, awardId, 'nomination', x))
  await ballot(people[0], awardId, 'nomination', x)
  await ballot(people[1], awardId, 'nomination', y)
  await ballot(people[2], awardId, 'nomination')
  award = await ballot(people[3], awardId, 'nomination')
  assert.equal(award.ballot_state.phase, 'runoff')
  for (const [i, pick] of [x, y, null, null].entries()) award = await ballot(people[i], awardId, 'runoff', pick)
  assert.deepEqual([award.result.length, award.co_award, award.recipient_id, award.awarded_at], [2, true, null, null])
  const empty = awardOf(await host.now(id, 'open_award', { type: 'favorite_arena' }), 'favorite_arena')
  assert.deepEqual((await ballot(host, empty, 'nomination', null, true)).result, [])
  await host.now(id, 'publish')
  const granted = (await awardsFor(id)).filter(a => a.type === 'memorable_round')
  assert.deepEqual(granted.map(a => [a.recipient_type, a.co_award, !!a.awarded_at]), [['round', true, true], ['round', true, true]])
  assert.ok((await awardsFor(id)).filter(a => a.type === 'favorite_arena').every(a => !a.recipient_id))
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_reopen_bracket(${sql(id)});`)
  assert.deepEqual((await awardsFor(id)).filter(a => a.recipient_id), [])
  await host.now(id, 'publish')
  assert.equal((await awardsFor(id)).filter(a => a.type === 'memorable_round' && a.recipient_id).length, 2)
})
await check('a correction flags only the ballots whose subject changed', async () => {
  const table = await reviewing()
  const { id, host } = table
  let view = await host.now(id, 'open_award', { type: 'memorable_round' })
  const rounds = awardOf(view, 'memorable_round')
  const first = byNumber(view, 1)
  await ballot(host, rounds, 'nomination', first.id)
  await ballot(host, rounds, 'nomination', null, true)
  view = await host.now(id, 'open_award', { type: 'favorite_arena' })
  const places = awardOf(view, 'favorite_arena')
  await ballot(host, places, 'nomination', null, true)
  await correct(table, first.id, { rename: { combatantId: first.winner.id, name: 'Corrected Name' } })
  const [renamed] = await host.read(`SELECT result FROM public.awards WHERE id = ${sql(rounds)}`)
  assert.match(renamed.result[0].name, /Corrected Name/)
  let result = await correct(table, first.id, { winnerId: first.combatants[1].id })
  assert.deepEqual(result.preview.awards, ['memorable_round'])
  const final = byNumber(result.view, 3)
  view = await host.now(id, 'revise_round', { roundId: final.id, winnerId: final.combatants[0].id })
  assert.deepEqual(view.championship.awards.map(a => [a.type, a.flagged]), [['favorite_arena', false], ['memorable_round', true]])
  await refused(host.now(id, 'publish'), 'invalid', /Review it/)
  view = await host.now(id, 'clear_flag', { type: 'memorable_round' })
  assert.ok(view.championship.awards.every(a => !a.flagged))
  await host.now(id, 'clear_flag', { type: 'favorite_arena', discard: true })
  view = await host.now(id, 'publish')
  assert.deepEqual(view.championship.awards.map(a => a.type), ['memorable_round'])
})

// ── Identities ──────────────────────────────────────────────────────────────
await check('a guest keeps everything when they sign in, mid-draft and mid-round', async () => {
  for (const stage of ['draft', 'play']) {
    const table = stage === 'draft' ? await drafting() : await playing()
    const { id, people: [, ana] } = table
    if (stage === 'draft') await fill(table)
    else {
      const round = await next(table)
      await ana.act(id, 'pick', { roundId: round.id, voteNumber: 1, combatantId: round.combatants[0].id })
      await table.host.now(id, 'request_evolution', { roundId: round.id, winnerId: round.combatants[0].id, writerId: ana.id })
    }
    const before = await ana.view(id)
    const account = await harness.guest()
    await register(account, `Account ${id}`)
    const linked = await account.call(`public.eights_link_room_identity(${sql(id)}, ${sql(ana.token)}, ${before._revision})`)
    assert.deepEqual(JSON.parse(JSON.stringify(before.you).replaceAll(ana.id, account.id)), linked.you)
    if (stage === 'draft') assert.deepEqual(linked.draft.mine.map(s => s.status), before.draft.mine.map(s => s.status))
    else assert.equal(live(linked).picks[account.id], live(before).picks[ana.id])
    const left = await admin(`SELECT to_jsonb(count(*)) FROM eights_private.bracket_forms f WHERE room_id = ${sql(id)} AND to_jsonb(f)::text LIKE ${sql(`%${ana.id}%`)};`)
    assert.equal(left[0], 0)
    assert.ok(!JSON.stringify(linked).includes(ana.id))
  }
})
await check('a vetoed creation follows its maker to their account and to a merged one', async () => {
  const table = await drafting({ names: ['Mara', 'Ana'] })
  const { id, host, people: [, ana], spectator } = table
  await fill(table)
  const mine = (await ana.view(id)).draft.mine
  const vetoed = ['combatant', 'arena'].map(kind => ({ kind, ...mine.find(s => s.kind === kind) }))
  for (const { slotId } of vetoed) await host.now(id, 'veto_slot', { slotId })
  const account = await harness.guest()
  await register(account, `Home ${id}`)
  await account.call(`public.eights_link_room_identity(${sql(id)}, ${sql(ana.token)}, ${(await account.view(id))._revision})`)
  const count = async (person, { kind, entry }) => (await person.read(`SELECT id FROM public.${kind}s WHERE id = ${sql(entry.id)}`)).length
  for (const item of vetoed) assert.deepEqual([await count(account, item), await count(host, item), await count(spectator, item)], [1, 0, 0], `signed in: ${item.kind}`)
  const kept = await harness.guest()
  await register(kept, `Merged ${id}`)
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql(account.id)}, ${sql(kept.id)}, '[]');`)
  for (const item of vetoed) assert.deepEqual([await count(kept, item), await count(host, item), await count(spectator, item)], [1, 0, 0], `merged: ${item.kind}`)
})
await check('a recovery link returns a guest to their own private draft', async () => {
  const table = await drafting()
  const { id, host, people: [, ana] } = table
  await ana.call(`public.eights_room_heartbeat(${sql(id)})`)
  await fill(table)
  const link = await host.call(`public.eights_issue_guest_recovery(${sql(host.token)}, ${sql(id)}, ${sql(ana.id)})`)
  const other = await harness.guest()
  const session = await other.call(`public.eights_redeem_guest_recovery(${sql(id)}, ${sql(link.token)})`)
  other.token = session.token
  assert.deepEqual((await other.view(id)).draft.mine, (await ana.view(id)).draft.mine)
})
await check('an admin can link a guest or merge two accounts across brackets', async () => {
  const table = await reviewing({ names: ['Mara', 'Ana', 'Ben'] })
  const { id, host, people: [, ana, ben] } = table
  const account = await harness.guest()
  await register(account, `Linked ${id}`)
  const [{ data }] = await host.read(`SELECT data FROM public.rooms WHERE id = ${sql(id)}`)
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_link_guest(${sql(ana.id)}, ${sql(account.id)}, 'x', ${json([{ id, data }])});`)
  assert.ok(!JSON.stringify(await host.view(id)).includes(ana.id))
  assert.equal((await account.view(id)).you.role, 'player')
  await register(ben, `Dropped ${id}`)
  const kept = await harness.guest()
  await register(kept, `Kept ${id}`)
  await assert.rejects(admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql(ben.id)}, ${sql(account.id)}, '[]');`), /separate review/)
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql(ben.id)}, ${sql(kept.id)}, '[]');`)
  assert.ok(!JSON.stringify(await host.view(id)).includes(ben.id))
  await host.now(id, 'publish')
})
await check('spectators join only where they are welcome', async () => {
  const closed = await playing({ settings: { spectatorsAllowed: false } })
  await refused(closed.spectator.act(closed.id, 'spectate', { name: 'Wren' }), 'not_allowed')
  const table = await playing()
  const round = await next(table)
  await refused(table.spectator.act(table.id, 'react', { roundId: round.id, combatantId: round.combatants[0].id, emoji: 'heart' }), 'not_allowed')
  const view = await table.spectator.act(table.id, 'spectate', { name: 'Wren' })
  assert.equal(view.you.role, 'spectator')
  await table.spectator.act(table.id, 'react', { roundId: round.id, combatantId: round.combatants[0].id, emoji: 'heart' })
  await refused(table.spectator.act(table.id, 'chat', { roundId: round.id, text: 'hi' }), 'not_allowed')
})
// ── Review findings on 103f56f ──────────────────────────────────────────────
const KINDS = [['combatant', 'combatants'], ['arena', 'arenas']]
const readable = async (person, kind, id) => (await person.read(`SELECT id FROM public.${kind}s WHERE id = ${sql(id)}`)).length
const seenBy = async (table, kind, id) => ({ owner: await readable(table.owner, kind, id), player: await readable(table.other, kind, id), outsider: await readable(table.spectator, kind, id) })
const onlyOwner = { owner: 1, player: 0, outsider: 0 }
const everyone = { owner: 1, player: 1, outsider: 1 }
async function stashRow(person, kind, name) {
  if (kind === 'combatant') await person.call(`public.eights_upsert_own_draft_combatant(${sql(name)}, ${sql(name)}, '', ${sql(person.id)}, ${sql(person.name)})`)
  else await admin(`INSERT INTO public.arenas (id, name, owner_id, owner_name) VALUES (${sql(name)}, ${sql(name)}, ${sql(person.id)}, ${sql(person.name)}) RETURNING 'true'::jsonb;`)
  return name
}
// The Workshop's Publish button changes the row directly.
const publishRow = (person, kind, id) => person.connection.send(`SELECT set_config('request.headers', ${sql(JSON.stringify({ 'x-eights-session': person.token }))}, false) IS NOT NULL; UPDATE public.${kind}s SET status = 'published' WHERE id = ${sql(id)};`)

// One bracket where `owner` (not the host) has entered one creation of each kind.
async function entered(options = {}) {
  const table = await drafting({ names: ['Mara', 'Ana'], ...options })
  const [host, owner] = table.people
  Object.assign(table, { owner, other: host })
  await fill(table)
  const mine = (await owner.view(table.id)).draft.mine
  table.entry = kind => mine.find(s => s.kind === kind)
  return table
}
// The same people at a Classic table. Saves go through the calls the app makes.
async function classic({ people, host }, settings = {}) {
  const id = `CL${String(++games).padStart(4, '0')}`
  const base = { id, code: id, phase: 'draft', host: host.id, createdAt: 3, spectators: [], rounds: [], drafts: {}, combatants: {}, currentRound: 0,
    players: people.map(p => ({ id: p.id, name: p.name })), settings: { rosterSize: 1, ...settings } }
  await host.call(`public.eights_save_room_authorized(${sql(id)}, ${json(base)}, NULL)`)
  const save = async (person, change) => {
    const [{ data, revision }] = await person.read(`SELECT data, revision FROM public.rooms WHERE id = ${sql(id)}`)
    return person.call(`public.eights_save_room_authorized(${sql(id)}, ${json(change(data))}, ${revision})`)
  }
  const lockIn = (person, entryId) => save(person, room => ({ ...room, combatants: { ...room.combatants, [person.id]: [{ id: entryId, name: 'Locked in', ownerId: person.id }] } }))
  return { id, save, lockIn }
}
// A second bracket for the same people, where `owner` enters something from their Stash.
async function secondBracket(table, kind, sourceId, settings = {}) {
  const id = `BR${String(++games).padStart(4, '0')}`
  const room = { id, code: id, mode: 'brackets', phase: 'lobby', host: table.host.id, createdAt: 2, spectators: [], rounds: [], combatants: {}, currentRound: 0,
    players: table.people.map(p => ({ id: p.id, name: p.name })), settings: { fieldSize: 4, arenaCount: 2, ...settings } }
  await table.host.call(`public.eights_save_room_authorized(${sql(id)}, ${json(room)}, NULL)`)
  await table.host.now(id, 'start_draft')
  const slot = (await table.owner.view(id)).draft.mine.find(s => s.kind === kind)
  await table.owner.act(id, 'submit_slot', { slotId: slot.slotId, work: { name: 'From the Stash', sourceId } })
  const second = { ...table, id, slot }
  await fill(second)
  return second
}
async function finish(table, prefer) {
  const { id, host } = table
  await host.now(id, 'approve_all'); await host.now(id, 'begin_opening'); await host.now(id, 'skip_opening')
  let view = await host.view(id)
  while (view.phase === 'play') {
    const round = await next(table)
    const winner = round.combatants.find(c => c.id === prefer) || round.combatants[0]
    view = await host.now(id, 'resolve', { roundId: round.id, winnerId: winner.id })
  }
  return host.now(id, 'publish')
}

await check('a vetoed creation follows its maker whichever room they sign in through, Classic or bracket', async () => {
  // Sent back in bracket A, which ends early. `again` also sends it back in bracket B.
  const vetoedIn = async again => {
    const table = await entered()
    const items = ['combatant', 'arena'].map(kind => ({ kind, entry: table.entry(kind).entry, slotId: table.entry(kind).slotId }))
    for (const { slotId } of items) await table.host.now(table.id, 'veto_slot', { slotId })
    await table.host.now(table.id, 'end_early')
    const b = `BR${String(++games).padStart(4, '0')}`
    await table.host.call(`public.eights_save_room_authorized(${sql(b)}, ${json({ id: b, code: b, mode: 'brackets', phase: 'lobby', host: table.host.id, createdAt: 2,
      spectators: [], rounds: [], combatants: {}, currentRound: 0, players: table.people.map(p => ({ id: p.id, name: p.name })), settings: { fieldSize: 4, arenaCount: 2 } })}, NULL)`)
    await table.host.now(b, 'start_draft')
    if (again) for (const item of items) {
      const slot = (await table.owner.view(b)).draft.mine.find(s => s.kind === item.kind)
      await table.owner.act(b, 'submit_slot', { slotId: slot.slotId, work: { name: 'From the Stash', sourceId: item.entry.id } })
      await table.host.now(b, 'veto_slot', { slotId: slot.slotId })
    }
    return { table, items, rooms: [table.id, b] }
  }
  const revision = async (table, room) => (await table.host.read(`SELECT revision FROM public.rooms WHERE id = ${sql(room)}`))[0].revision
  const followed = async ({ table, items }, account, how) => {
    for (const { kind, entry } of items) {
      assert.deepEqual([await readable(account, kind, entry.id), await readable(table.host, kind, entry.id), await readable(table.spectator, kind, entry.id)], [1, 0, 0], `${how}: ${kind}`)
      const [{ owner_id }] = await admin(`SELECT jsonb_build_object('owner_id', owner_id) FROM public.${kind}s WHERE id = ${sql(entry.id)};`)
      assert.equal(owner_id, account.id, `${how}: ${kind} owner`)
    }
  }
  for (const [again, through] of [[false, 1], [true, 0]]) {
    const case_ = await vetoedIn(again)
    const room = case_.rooms[through]
    const account = await harness.guest()
    await register(account, `Elsewhere ${room}`)
    await account.call(`public.eights_link_room_identity(${sql(room)}, ${sql(case_.table.owner.token)}, ${await revision(case_.table, room)})`)
    await followed(case_, account, `signed in through ${through ? 'another bracket' : 'the first bracket after a second veto'}`)
  }
  // Signing in through a Classic game they played after the veto.
  const played = await vetoedIn(false)
  const game = await classic({ people: played.table.people, host: played.table.host })
  const classicAccount = await harness.guest()
  await register(classicAccount, `Classic ${game.id}`)
  await classicAccount.call(`public.eights_link_room_identity(${sql(game.id)}, ${sql(played.table.owner.token)}, ${await revision(played.table, game.id)})`)
  await followed(played, classicAccount, 'signed in through a Classic game')
  // An admin links the guest's whole history at once, as the admin screen does.
  const linked = await vetoedIn(true)
  const account = await harness.guest()
  await register(account, `Linked ${linked.rooms[1]}`)
  const updates = []
  for (const id of linked.rooms) updates.push({ id, data: (await linked.table.host.read(`SELECT data FROM public.rooms WHERE id = ${sql(id)}`))[0].data })
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_link_guest(${sql(linked.table.owner.id)}, ${sql(account.id)}, 'x', ${json(updates)});`)
  await followed(linked, account, 'admin link')
  // A registered maker merged into another account.
  const merged = await vetoedIn(true)
  await register(merged.table.owner, `Dropped ${merged.rooms[1]}`)
  const kept = await harness.guest()
  await register(kept, `Kept ${merged.rooms[1]}`)
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql(merged.table.owner.id)}, ${sql(kept.id)}, '[]');`)
  await followed(merged, kept, 'merge')
})
await check('the host can put a submitted, approved or stalled slot on the Block', async () => {
  const table = await drafting({ names: ['Mara', 'Ana'], bots: 1, settings: { fieldSize: 8 } })
  const { id, host, people: [, ana] } = table
  const [stalled, ...rest] = (await ana.view(id)).draft.mine.filter(s => s.kind === 'combatant')
  await ana.act(id, 'save_work', { slotId: stalled.slotId, work: { name: 'Still thinking' } })
  // The host taps while it is open, but Ana gets in first.
  const before = await host.view(id)
  await ana.act(id, 'submit_slot', { slotId: rest[0].slotId, work: { name: `Quick ${id}` } })
  await refused(host.act(id, 'block_slot', { slotId: rest[0].slotId }, { expected: before._revision }), 'stale')
  await fill({ id, people: [host] })
  const entry = (await ana.view(id)).draft.mine.find(s => s.slotId === rest[0].slotId).entry
  for (const approve of [false, true]) {
    if (approve) {
      await ana.act(id, 'take_on', { slotId: rest[0].slotId })
      await ana.act(id, 'submit_slot', { slotId: rest[0].slotId, work: { name: `Again ${id}` } })
      await host.now(id, 'approve_slot', { slotId: rest[0].slotId })
    }
    const view = await host.now(id, 'block_slot', { slotId: rest[0].slotId, note: '' })
    assert.ok(view.draft.block.some(b => b.slotId === rest[0].slotId))
    assert.ok(!(await ana.view(id)).draft.mine.some(s => s.slotId === rest[0].slotId))
  }
  const row = await stats(entry.id)
  assert.deepEqual([row.status, row.owner_id], ['stashed', ana.id], 'the creation goes home')
  assert.ok((await host.now(id, 'block_slot', { slotId: stalled.slotId })).draft.block.some(b => b.slotId === stalled.slotId))
  assert.equal((await ana.view(id)).draft.kept.find(k => k.slotId === stalled.slotId).work.name, 'Still thinking')
  const bot = (await host.view(id)).draft.review.find(s => s.entry?.isBot)
  assert.ok((await host.now(id, 'block_slot', { slotId: bot.slotId })).draft.block.some(b => b.slotId === bot.slotId), 'a bot does not take it straight back')
})
await check('an arena a bracket never dealt is public once another bracket publishes it', async () => {
  const table = await entered({ settings: { arenaCount: 8, hideArenaPool: true, arenaDeal: 'stage' } })
  const mine = (await table.owner.view(table.id)).draft.mine.filter(s => s.kind === 'arena').map(s => s.entry.id)
  const published = await finish(table)
  const spare = mine.find(id => !published.rounds.some(r => r.arena.id === id))
  assert.deepEqual(await seenBy(table, 'arena', spare), onlyOwner, 'never dealt, so never revealed')
  const second = await secondBracket(table, 'arena', spare)
  assert.deepEqual(await seenBy(table, 'arena', spare), onlyOwner, 'entering a draft reveals nothing')
  await finish(second)
  assert.deepEqual(await seenBy(table, 'arena', spare), everyone)
})
await check('a creation from a bracket that ended early can become a public champion elsewhere', async () => {
  const table = await entered()
  const { entry } = table.entry('combatant')
  await table.host.now(table.id, 'end_early')
  assert.deepEqual(await seenBy(table, 'combatant', entry.id), onlyOwner, 'the bracket can still resume')
  await assert.rejects(table.owner.call(`public.eights_delete_stashed_combatant(${sql(entry.id)})`), /in a bracket/)
  const view = await finish(await secondBracket(table, 'combatant', entry.id), entry.id)
  assert.equal(view.championship.champions[0].id, entry.id)
  assert.deepEqual(await seenBy(table, 'combatant', entry.id), everyone)
  // The first bracket resumes and still says nothing about who entered what.
  await table.host.now(table.id, 'reopen')
  assert.ok(!JSON.stringify(await table.spectator.view(table.id)).includes(entry.id))
})
for (const [kind] of KINDS) {
  await check(`Classic reuse of a hidden ${kind} looks exactly like any Stash creation, during and after play`, async () => {
    const table = await entered()
    const { entry } = table.entry(kind)
    await table.host.now(table.id, 'end_early')
    // Classic's own behaviour is the standard: an ordinary Stash creation in the same seat.
    const ordinary = await stashRow(table.owner, kind, `Ordinary ${table.id}`)
    const { id, save, lockIn } = await classic({ people: table.people, host: kind === 'arena' ? table.owner : table.host })
    const same = async when => assert.deepEqual(await seenBy(table, kind, entry.id), await seenBy(table, kind, ordinary), when)
    assert.deepEqual(await seenBy(table, kind, entry.id), onlyOwner)
    const round = { id: 'r', number: 1, picks: {}, winner: null, arena: { id: entry.id, name: entry.name } }
    if (kind === 'combatant') await lockIn(table.owner, entry.id)
    else await save(table.owner, room => ({ ...room, rounds: [round] }))
    await same('while it is played')
    assert.deepEqual(await seenBy(table, kind, entry.id), everyone)
    await table.other.call(`public.eights_publish_game_${kind}s(${sql(id)}, ARRAY[${sql(entry.id)}])`)
    await same('after the game')
    const [row] = await table.spectator.read(`SELECT status, name FROM public.${kind}s WHERE id = ${sql(entry.id)}`)
    assert.deepEqual(row, { status: 'published', name: entry.name })
  })
}
await check('nobody can unmask a hidden maker by naming their combatant in a Classic game', async () => {
  const table = await drafting({ names: ['Mara', 'Ana', 'Ben'], settings: { anonymousCombatants: true } })
  const { id, host, people: [, ana, ben], spectator } = table
  await fill(table)
  const own = (await ana.view(id)).you.combatantIds[0] ?? (await ana.view(id)).draft.mine.find(s => s.kind === 'combatant').entry.id
  await host.now(id, 'approve_all'); await host.now(id, 'begin_opening'); await host.now(id, 'skip_opening')
  assert.ok((await ben.view(id)).opening.combatants.some(c => c.id === own), 'the form is on show, its maker is not')
  const game = await classic({ people: [ben, spectator], host: ben })
  await game.lockIn(ben, own)
  await ben.call(`public.eights_publish_game_combatants(${sql(game.id)}, ARRAY[${sql(own)}])`)
  assert.equal(await readable(ben, 'combatant', own), 0)
  assert.equal(await readable(spectator, 'combatant', own), 0)
  assert.equal((await stats(own)).status, 'stashed')
})
for (const [kind] of KINDS) {
  await check(`a vetoed ${kind} stays hidden after the veto, through publication and an early end`, async () => {
    for (const ending of ['publish', 'end_early']) for (const action of ['veto_slot', 'block_slot']) {
      const table = await entered()
      const { id, host, owner, other, spectator } = table
      const { slotId, entry } = table.entry(kind)
      if (kind === 'combatant') await admin(`INSERT INTO public.combatant_portraits (combatant_id, image_path, width, height, submitted_by) VALUES (${sql(entry.id)}, ${sql(`veto-${entry.id}.png`)}, 1, 1, ${sql(owner.id)}) RETURNING 'true'::jsonb;`)
      await host.now(id, action, { slotId })
      const hidden = async when => {
        assert.deepEqual(await seenBy(table, kind, entry.id), onlyOwner, when)
        for (const person of [spectator, other]) {
          const seen = await everything(person) + JSON.stringify(await person.view(id))
          assert.ok(!seen.includes(entry.id) && !seen.includes(entry.name), `${when}: something public names it`)
        }
      }
      await hidden('after the veto')
      if (action === 'block_slot') await owner.act(id, 'take_on', { slotId })
      await owner.act(id, 'submit_slot', { slotId, work: { name: `Replacement ${id}` } })
      if (ending === 'publish') await finish(table)
      else await host.now(id, 'end_early')
      await hidden(ending)
      const [mine] = await owner.read(`SELECT status, owner_id FROM public.${kind}s WHERE id = ${sql(entry.id)}`)
      assert.deepEqual(mine, { status: 'stashed', owner_id: owner.id })
    }
  })
  await check(`a vetoed ${kind} is released when its creator publishes it`, async () => {
    const table = await entered()
    const { slotId, entry } = table.entry(kind)
    await table.host.now(table.id, 'veto_slot', { slotId })
    await publishRow(table.other, kind, entry.id)
    assert.deepEqual(await seenBy(table, kind, entry.id), onlyOwner, 'nobody else can publish it')
    await publishRow(table.owner, kind, entry.id)
    assert.deepEqual(await seenBy(table, kind, entry.id), everyone)
  })
  await check(`a vetoed ${kind} is released when its creator uses it in a Classic game`, async () => {
    const table = await entered()
    const { slotId, entry } = table.entry(kind)
    await table.host.now(table.id, 'veto_slot', { slotId })
    const { save, lockIn } = await classic({ people: table.people, host: table.owner })
    if (kind === 'combatant') await lockIn(table.owner, entry.id)
    else await save(table.owner, room => ({ ...room, settings: { ...room.settings, arenaMode: 'single', arenaConfig: { arenaSnapshot: { id: entry.id, name: entry.name } } } }))
    assert.deepEqual(await seenBy(table, kind, entry.id), everyone)
  })
  await check(`a vetoed ${kind} follows a second bracket's secrecy until its reveal`, async () => {
    const table = await entered()
    const { slotId, entry } = table.entry(kind)
    await table.host.now(table.id, 'veto_slot', { slotId })
    const second = await secondBracket(table, kind, entry.id)
    const { id, host } = second
    assert.deepEqual(await seenBy(table, kind, entry.id), onlyOwner, 'in the draft')
    await host.now(id, 'veto_slot', { slotId: second.slot.slotId })
    assert.deepEqual(await seenBy(table, kind, entry.id), onlyOwner, 'vetoed again')
    await table.owner.act(id, 'submit_slot', { slotId: second.slot.slotId, work: { name: 'x', sourceId: entry.id } })
    await host.now(id, 'approve_all'); await host.now(id, 'begin_opening')
    const [first] = (await host.view(id)).opening[`${kind}s`]
    assert.equal(await readable(table.other, kind, entry.id), first?.id === entry.id ? 1 : 0, 'only the one on stage is out')
    await host.now(id, 'skip_opening')
    assert.deepEqual(await seenBy(table, kind, entry.id), everyone, 'revealed with the field')
  })
  await check(`a public ${kind} stays public through a veto and nothing mentions it`, async () => {
    for (const how of ['published', 'classic']) {
      const table = await drafting({ names: ['Mara', 'Ana'] })
      const [host, owner] = table.people
      Object.assign(table, { owner, other: host })
      const favorite = await stashRow(owner, kind, `Favorite ${table.id}`)
      if (how === 'published') await publishRow(owner, kind, favorite)
      else {
        const { save, lockIn } = await classic({ people: table.people, host: owner })
        if (kind === 'combatant') await lockIn(owner, favorite)
        else await save(owner, room => ({ ...room, rounds: [{ id: 'r', number: 1, arena: { id: favorite } }] }))
      }
      const { slotId } = (await owner.view(table.id)).draft.mine.find(s => s.kind === kind)
      const row = () => table.spectator.read(`SELECT * FROM public.${kind}s WHERE id = ${sql(favorite)}`)
      const before = await row()
      assert.equal(before.length, 1)
      await owner.act(table.id, 'submit_slot', { slotId, work: { name: 'x', sourceId: favorite } })
      assert.deepEqual(await row(), before, `${how}: entering it changes nothing`)
      await host.now(table.id, 'veto_slot', { slotId, note: 'Not this one' })
      assert.deepEqual(await row(), before, `${how}: the veto changes nothing`)
      const seen = JSON.stringify(await table.spectator.view(table.id))
      assert.ok(!seen.includes(favorite) && !seen.includes('Not this one'))
    }
  })
}
await check('an evolution cannot find a vetoed name by colliding with it', async () => {
  const table = await entered()
  const { slotId, entry } = table.entry('combatant')
  await table.host.now(table.id, 'veto_slot', { slotId })
  const other = await playing()
  const round = await win(other, { evolution: { name: entry.name, bio: '' } })
  assert.equal(round.evolution.toName, entry.name)
})
await check('arena writing asked for in the final can be finished, declined or taken back before publishing', async () => {
  for (const ending of ['write_arena_evolution', 'decline_writing', 'take_back']) {
    const table = await playing({ settings: { arenaEvolutionEnabled: true } })
    const { id, host, people: [, ana] } = table
    await win(table); await win(table)
    const final = await next(table)
    await host.now(id, 'request_arena_evolution', { roundId: final.id, writerId: ana.id })
    assert.equal((await host.now(id, 'resolve', { roundId: final.id, winnerId: final.combatants[0].id })).phase, 'review')
    await refused(host.now(id, 'publish'), 'invalid', /writing/)
    const text = ending === 'write_arena_evolution' ? { name: `Flooded ${id}`, bio: 'wet' } : { kind: 'arena' }
    await (ending === 'take_back' ? host : ana).now(id, ending, { roundId: final.id, ...text })
    const published = await host.now(id, 'publish')
    assert.equal(byNumber(published, 3).arenaEvolutionPending, undefined)
    assert.equal(byNumber(published, 3).arenaEvolution?.authorName, ending === 'write_arena_evolution' ? 'Ana' : undefined)
    assert.deepEqual((await ana.view(id)).you.writing, [])
  }
})
await check('undo waits for a replay to finish, then takes back the newest result', async () => {
  const table = await playing({ settings: { fieldSize: 8, arenaCount: 3 } })
  const { id, host } = table
  const first = await win(table)
  for (let i = 0; i < 4; i++) await win(table)
  await next(table)
  const states = view => view.rounds.map(r => r.status)
  const { view } = await correct(table, first.id, { winnerId: first.combatants[1].id }, 'replay')
  const replaying = await host.now(id, 'start_round', { roundId: view.rounds[4].id })
  assert.deepEqual(states(replaying), ['resolved', 'resolved', 'resolved', 'resolved', 'live', 'live', 'waiting'])
  await refused(host.now(id, 'undo_last'), 'invalid', /replay/)
  assert.deepEqual(states(await host.view(id)), states(replaying))
  const five = replaying.rounds[4]
  await host.now(id, 'resolve', { roundId: five.id, winnerId: five.combatants[0].id })
  const undone = await host.now(id, 'undo_last')
  assert.deepEqual(states(undone), ['resolved', 'resolved', 'resolved', 'resolved', 'live', 'ready', 'waiting'])
  assert.equal(undone.currentRound, 5)
  await host.now(id, 'resolve', { roundId: five.id, winnerId: five.combatants[0].id })
  await win(table); await win(table)
  assert.equal((await host.view(id)).phase, 'review', 'nothing is stranded')
})
await check('undo after a replay takes back the replayed round, not a later one', async () => {
  const table = await playing({ settings: { fieldSize: 8, arenaCount: 3 } })
  const { id, host } = table
  const first = await win(table)
  for (let i = 0; i < 5; i++) await win(table)
  const { view } = await correct(table, first.id, { winnerId: first.combatants[1].id }, 'replay')
  const five = live(await host.now(id, 'start_round', { roundId: view.rounds[4].id }))
  await host.now(id, 'resolve', { roundId: five.id, winnerId: five.combatants[0].id })
  const undone = await host.now(id, 'undo_last')
  assert.deepEqual(undone.rounds.map(r => r.status).slice(4), ['live', 'resolved', 'waiting'])
  await host.now(id, 'resolve', { roundId: five.id, winnerId: five.combatants[1].id })
  await win(table)
  assert.equal((await host.view(id)).phase, 'review')
})
await check('a new or removed portrait needs the host to look again', async () => {
  const table = await drafting()
  const { id, host, people: [, ana], spectator } = table
  await fill(table)
  const { entry, slotId } = (await ana.view(id)).draft.mine.find(s => s.kind === 'combatant')
  const draw = path => admin(`INSERT INTO public.combatant_portraits (combatant_id, image_path, width, height, submitted_by) VALUES (${sql(entry.id)}, ${sql(path)}, 1, 1, ${sql(ana.id)}) RETURNING 'true'::jsonb;`)
  const slot = view => view.draft.review.find(s => s.slotId === slotId)
  const submitted = await host.view(id)
  await draw(`first-${entry.id}`)
  await refused(host.act(id, 'approve_slot', { slotId }, { expected: submitted._revision }), 'stale')
  for (const change of [() => draw(`second-${entry.id}`), () => admin(`UPDATE public.combatant_portraits SET removed_at = now() WHERE image_path = ${sql(`second-${entry.id}`)} RETURNING 'true'::jsonb;`)]) {
    const approved = await host.now(id, 'approve_all')
    assert.equal(slot(approved).status, 'approved')
    await change()
    const after = await host.view(id)
    assert.equal(slot(after).status, 'submitted')
    assert.ok(after._revision > approved._revision, 'the host screen hears about it')
    await refused(host.act(id, 'begin_opening', {}, { expected: approved._revision }), 'stale')
    await refused(host.now(id, 'begin_opening'), 'invalid', /approved/)
  }
  assert.ok(!JSON.stringify(await spectator.view(id)).includes(entry.id))
  await host.now(id, 'approve_all'); await host.now(id, 'begin_opening')
  const playingRevision = (await host.view(id))._revision
  await draw(`third-${entry.id}`)
  assert.equal((await host.view(id))._revision, playingRevision, 'approval is over once the opening begins')
})
await check('correcting an arena evolution keeps its writer', async () => {
  const table = await playing({ settings: { arenaEvolutionEnabled: true } })
  const { id, host, people: [, ana] } = table
  const round = await next(table)
  await host.now(id, 'request_arena_evolution', { roundId: round.id, writerId: ana.id })
  await ana.now(id, 'write_arena_evolution', { roundId: round.id, name: `Floded ${id}`, bio: 'wet' })
  await host.now(id, 'resolve', { roundId: round.id, winnerId: round.combatants[0].id })
  for (const name of [`Floded ${id}`, `Flooded ${id}`]) {
    const { view } = await correct(table, round.id, { arenaEvolution: { name, bio: 'very wet', houseRules: '' } })
    const { arenaEvolution } = byNumber(view, 1)
    assert.deepEqual([arenaEvolution.toName, arenaEvolution.toBio, arenaEvolution.authorName], [name, 'very wet', 'Ana'])
  }
})

// What the app asks for when it fills Your stash and The Workshop.
const stashOf = async person => {
  const mine = `owner_id = ${sql(person.id)} AND status = 'stashed'`
  const lists = await Promise.all([person.read(`SELECT id FROM public.combatants WHERE ${mine} AND source IN ('created','bracket')`), person.read(`SELECT id FROM public.arenas WHERE ${mine}`)])
  return lists.flat().map(row => row.id)
}
await check('what a player writes for a bracket is in their Stash whether or not it finishes', async () => {
  const table = await entered()
  const { id, host, owner, other, spectator } = table
  const ids = KINDS.map(([kind]) => table.entry(kind).entry.id)
  const holds = async when => { const stash = await stashOf(owner); for (const entry of ids) assert.ok(stash.includes(entry), when) }
  await holds('while the draft is paused')
  await host.now(id, 'end_early')
  await holds('after an early end')
  for (const [i, [kind]] of KINDS.entries()) assert.deepEqual(await seenBy(table, kind, ids[i]), onlyOwner, 'still a secret')
  // Editing the original never rewrites the bracket.
  await register(owner, `Stash ${id}`)
  const { text_version } = await stats(ids[0])
  const edit = person => person.call(`public.eights_save_workshop_combatant(${sql(ids[0])}, 'Rewritten', 'New words', '{}', '{}', false, 'stashed', '[]', ${text_version})`)
  for (const stranger of [other, spectator]) await assert.rejects(edit(stranger))
  await edit(owner)
  assert.equal((await stats(ids[0])).name, 'Rewritten')
  const view = await host.now(id, 'reopen')
  for (const [i, [kind]] of KINDS.entries()) assert.ok(view.draft.review.some(s => s.kind === kind && s.entry?.id === ids[i] && s.entry.name !== 'Rewritten'), 'the field is as it was')
  await finish(table, ids[0])
  const row = await stats(ids[0])
  assert.deepEqual([row.source, row.status, row.wins], ['bracket', 'published', 2])
})
await check('evolved forms and old favorites do not turn into Stash creations', async () => {
  const table = await playing()
  const round = await win(table, { evolution: { name: `Grown ${table.id}`, bio: '' } })
  assert.equal((await stats(round.evolution.toId)).source, 'game')
  const drafted = await entered()
  const pick = await stashRow(drafted.owner, 'combatant', `Classic pick ${drafted.id}`)
  await secondBracket(drafted, 'combatant', pick)
  assert.equal((await stats(pick)).source, 'game')
})
await check('a guest finds unfinished bracket work in their Stash after signing in', async () => {
  const table = await entered()
  const ids = KINDS.map(([kind]) => table.entry(kind).entry.id)
  await table.host.now(table.id, 'end_early')
  const account = await harness.guest()
  await register(account, `Linked ${table.id}`)
  await account.call(`public.eights_link_room_identity(${sql(table.id)}, ${sql(table.owner.token)}, ${(await account.view(table.id))._revision})`)
  const stash = await stashOf(account)
  for (const id of ids) assert.ok(stash.includes(id))
  assert.deepEqual(await stashOf(table.owner), [])
  const second = await secondBracket({ ...table, owner: account, people: [table.host, account] }, 'combatant', ids[0])
  assert.equal((await account.view(second.id)).draft.mine.find(s => s.slotId === second.slot.slotId).entry.id, ids[0])
})
// ── Bios changed during play ────────────────────────────────────────────────
const bioIn = (round, id) => round.combatants.find(c => c.id === id).bio
// The editor sends what its screen showed. `seen` stands in for one opened earlier.
const editBio = async (person, table, round, combatantId, bio, from, { seen, confirmed, ...options } = {}) => {
  const { version } = seen || (await person.view(table.id)).you.bios?.[combatantId] || {}
  return person.act(table.id, 'edit_bio', { roundId: round.id, combatantId, bio, from, originalVersion: version, confirmed }, options)
}
// What The Workshop sends for a row it loaded earlier.
const workshopSave = (person, row, bio) => person.call(`public.eights_save_workshop_combatant(${sql(row.id)}, ${sql(row.name)}, ${sql(bio)}, '{}', '{}', false, 'stashed',
  ${json([...row.bio_history, { name: row.name, bio: row.bio }])}, ${row.text_version ?? 'NULL'})`)
// One evolved form and one unchanged winner reach the final, each with its owner.
async function finalWithStory(options) {
  const table = await playing(options)
  const first = await win(table, { evolution: { name: `Grown ${table.id}`, bio: 'First words' } })
  const second = await win(table)
  const final = await next(table)
  const owner = async id => { const { owner_id } = await stats(id); return table.people.find(p => p.id === owner_id) }
  const grown = first.evolution.toId, steady = second.winner.id
  return { ...table, first, second, final, grown, steady, grower: await owner(grown), keeper: await owner(steady) }
}
await check('two devices race a bio edit after guest registration', async () => {
  const table = await finalWithStory()
  const { id, host, keeper, steady, second, final, spectator } = table
  const old = bioIn(final, steady)
  const before = await keeper.view(id)
  const otherConnection = await harness.guest()
  const secondDevice = new Player(otherConnection.connection, { id: keeper.id, token: keeper.token })
  const opened = before.you.bios[steady]
  await register(keeper, `Racer ${id}`)
  const choices = ['First device words', 'Second device words']
  const attempts = await Promise.allSettled([keeper, secondDevice].map((person, i) =>
    editBio(person, table, final, steady, choices[i], old, { seen: opened })))
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1)
  const failed = attempts.find(result => result.status === 'rejected')
  assert.equal(failed.reason.code, 'stale')
  const chosen = choices[attempts.findIndex(result => result.status === 'fulfilled')]
  const original = await stats(steady)
  assert.deepEqual([original.owner_id, original.bio], [keeper.id, chosen])
  assert.equal(bioIn(byNumber(await host.view(id), second.number), steady), old)
  assert.equal(bioIn(byNumber(await spectator.view(id), final.number), steady), chosen)
  await host.now(id, 'resolve', { roundId: final.id, winnerId: steady })
  assert.equal((await stats(steady)).wins, 0)
  const published = await host.now(id, 'publish')
  assert.equal(published.championship.champions[0].id, steady)
  assert.equal(bioIn(byNumber(published, second.number), steady), old)
  assert.equal(bioIn(byNumber(published, final.number), steady), chosen)
  assert.deepEqual([(await stats(steady)).wins, (await stats(steady)).losses, (await stats(steady)).owner_id], [2, 0, keeper.id])
})

await check('a bio changed in the final leaves the rounds before it as they were', async () => {
  const table = await finalWithStory()
  const { id, host, first, second, final, grown, steady, grower, keeper, spectator } = table
  const old = bioIn(final, steady), before = await host.view(id)
  assert.deepEqual((await grower.view(id)).you.bios[grown], { reach: 'original', version: 0, isPublished: false, bio: 'First words' })
  assert.equal((await spectator.view(id)).you.bios, undefined)
  const requestId = randomUUID()
  await editBio(keeper, table, final, steady, '  Later words  ', old, { requestId })
  await editBio(keeper, table, final, steady, '  Later words  ', old, { requestId })
  await editBio(grower, table, final, grown, 'Grown up', 'First words')
  for (const person of [host, grower, spectator]) {
    const view = await person.view(id)
    assert.deepEqual([bioIn(byNumber(view, 3), steady), bioIn(byNumber(view, 3), grown)], ['Later words', 'Grown up'])
    assert.deepEqual([bioIn(byNumber(view, 2), steady), byNumber(view, 2).winner.bio, byNumber(view, 1).evolution.toBio], [old, old, 'First words'])
    assert.equal(view.opening.combatants.find(c => c.id === steady).bio, old, 'the opening introduced the original')
  }
  const row = await stats(steady)
  assert.deepEqual([row.bio, row.bio_history.map(h => h.bio)], ['Later words', [old]])
  // A stale screen, a stranger and an earlier round change nothing.
  await refused(editBio(keeper, table, final, steady, 'Too late', old), 'stale', /while you were writing/)
  await refused(editBio(spectator, table, final, steady, 'Mine now', 'Later words'), 'not_allowed')
  const other = table.people.find(p => p !== host && p !== keeper)
  await refused(editBio(other, table, final, steady, 'Mine now', 'Later words'), 'not_allowed')
  await refused(editBio(keeper, table, second, steady, 'Rewritten past', old), 'stale_round')
  await refused(editBio(host, table, final, first.combatants[1].id, 'Not here', ''), 'stale_round')
  // The host decides from the screen they had. Votes, roster and lineage are untouched.
  const view = await host.act(id, 'resolve', { roundId: final.id, winnerId: steady }, { expected: before._revision })
  assert.deepEqual(byNumber(view, 3).combatants.map(c => [c.id, c.name, c.ownerId, c.bornFrom]), final.combatants.map(c => [c.id, c.name, c.ownerId, c.bornFrom]))
  await refused(editBio(keeper, table, final, steady, 'After the bell', 'Later words'), 'stale_round')
  const published = await host.now(id, 'publish')
  assert.equal(published.championship.champions[0].bio, 'Later words')
  assert.deepEqual([bioIn(byNumber(published, 2), steady), byNumber(published, 1).evolution.toBio], [old, 'First words'])
})
await check('undo and corrections keep each round’s own bio', async () => {
  const table = await finalWithStory()
  const { id, host, first, second, final, grown, steady, keeper, grower } = table
  const old = bioIn(final, steady)
  await editBio(keeper, table, final, steady, 'Later words', old)
  await editBio(grower, table, final, grown, 'Grown up', 'First words')
  // Fixing an earlier round reaches its wording only.
  let { view } = await correct(table, second.id, { rename: { combatantId: steady, name: `Fixed ${id}`, bio: 'Old words, spelled right' } })
  assert.deepEqual([bioIn(byNumber(view, 2), steady), bioIn(byNumber(view, 3), steady), byNumber(view, 3).combatants.find(c => c.id === steady).name],
    ['Old words, spelled right', 'Later words', `Fixed ${id}`])
  assert.equal(view.opening.combatants.find(c => c.id === steady).bio, 'Old words, spelled right')
  assert.equal((await stats(steady)).bio, 'Later words')
  ;({ view } = await correct(table, first.id, { evolution: { name: `Grown ${id}`, bio: 'First words, fixed' } }))
  assert.deepEqual([byNumber(view, 1).evolution.toId, byNumber(view, 1).evolution.toBio, bioIn(byNumber(view, 3), grown)], [grown, 'First words, fixed', 'Grown up'])
  assert.equal((await stats(grown)).bio, 'Grown up')
  // Correcting the live words changes them everywhere they are current.
  ;({ view } = await correct(table, final.id, { rename: { combatantId: steady, name: `Fixed ${id}`, bio: 'Latest words' } }))
  assert.deepEqual([bioIn(byNumber(view, 2), steady), bioIn(byNumber(view, 3), steady)], ['Old words, spelled right', 'Latest words'])
  // A round that opens again is played with today's words. What was set aside keeps its own.
  await host.now(id, 'undo_last')
  view = await host.view(id)
  const reopened = byNumber(view, 2)
  assert.deepEqual([reopened.status, bioIn(reopened, steady), bioIn(reopened.superseded.at(-1), steady)], ['live', 'Latest words', 'Old words, spelled right'])
  await editBio(keeper, table, reopened, steady, 'Third time', 'Latest words')
  view = await host.view(id)
  assert.deepEqual([bioIn(byNumber(view, 2), steady), bioIn(byNumber(view, 2).superseded.at(-1), steady)], ['Third time', 'Old words, spelled right'])
})
await check('a replayed or revised round tells the right bio', async () => {
  for (const path of ['revise', 'replay']) {
    const table = await playing({ settings: { fieldSize: 8, arenaCount: 1 } })
    const { id, host } = table
    const first = await win(table)
    const rounds = [first]
    for (let i = 0; i < 5; i++) rounds.push(await win(table))
    const final = await next(table)
    const steady = rounds[4].combatants[1].id // won round 2, lost round 5 to the winner of round 1
    const fighter = rounds[4].winner.id
    const old = bioIn(final, fighter)
    await editBio(host, table, final, fighter, 'Final words', old)
    const { view } = await correct(table, rounds[1].id, { winnerId: rounds[1].combatants[1].id }, path)
    assert.equal(bioIn(byNumber(view, 5).superseded.at(-1), fighter), old)
    assert.ok(!byNumber(view, 5).combatants.some(c => c.id === steady))
    const after = path === 'revise' ? await host.now(id, 'revise_round', { roundId: rounds[4].id, winnerId: fighter })
      : await host.now(id, 'start_round', { roundId: rounds[4].id })
    assert.equal(bioIn(byNumber(after, 5), fighter), path === 'revise' ? old : 'Final words')
    assert.equal(bioIn(byNumber(after, 1), fighter), old)
  }
})
await check('the host edits the bracket, not someone else’s original, and learns no names', async () => {
  const table = await playing({ settings: { anonymousCombatants: true, biosRequired: true } })
  const { id, host, people, spectator } = table
  const round = await next(table)
  const owners = Object.fromEntries(await Promise.all(round.combatants.map(async c => [c.id, (await stats(c.id)).owner_id])))
  for (const person of people) {
    const { bios } = (await person.view(id)).you
    const own = Object.keys(owners).filter(c => owners[c] === person.id)
    assert.deepEqual(Object.keys(bios).sort(), (person === host ? Object.keys(owners) : own).sort())
    for (const c of Object.keys(bios)) assert.equal(bios[c].reach, own.includes(c) ? 'original' : 'bracket')
    for (const c of Object.keys(bios)) if (!own.includes(c)) assert.deepEqual(bios[c], { reach: 'bracket' }, 'nothing about the original')
  }
  const { id: target, bio } = round.combatants.find(c => owners[c.id] !== host.id) || round.combatants[0]
  await refused(editBio(host, table, round, target, '  ', bio), 'invalid', /needs a bio/)
  await editBio(host, table, round, target, 'House edit', bio)
  assert.equal((await stats(target)).bio, owners[target] === host.id ? 'House edit' : bio)
  const seen = await spectator.view(id)
  assert.equal(bioIn(byNumber(seen, 1), target), 'House edit')
  assert.ok(byNumber(seen, 1).combatants.every(c => !c.ownerId), 'still anonymous')
  const [{ bio_history: log }] = (await entriesOf(id)).filter(f => f.id === target)
  assert.deepEqual([log.length, log[0].bio, log[0].roundNumber], [1, bio, 1])
})
await check('a live edit and a Workshop save never overwrite each other', async () => {
  const table = await finalWithStory()
  const { id, host, final, steady, keeper } = table
  await register(keeper, `Keeper ${id}`)
  const old = bioIn(final, steady)
  const log = async () => (await stats(steady)).bio_history.map(h => h.bio)
  // The Workshop saves first. The live editor still shows the version before it.
  const opened = (await keeper.view(id)).you.bios[steady]
  await workshopSave(keeper, await stats(steady), 'From the Workshop')
  await refused(editBio(keeper, table, final, steady, 'From the round', old, { seen: opened }), 'stale', /original changed/)
  await refused(editBio(keeper, table, final, steady, 'From the round', old, { seen: {} }), 'stale')
  assert.deepEqual([(await stats(steady)).bio, await log(), bioIn(byNumber(await host.view(id), 3), steady)], ['From the Workshop', [old], old])
  // Opened again, the editor says how the original differs, and saving is allowed.
  assert.equal((await keeper.view(id)).you.bios[steady].bio, 'From the Workshop')
  const form = await stats(steady)
  await editBio(keeper, table, final, steady, 'From the round', old)
  assert.deepEqual([(await stats(steady)).bio, await log()], ['From the round', [old, 'From the Workshop']])
  // The round saves first. The Workshop form still holds the row before it.
  await assert.rejects(workshopSave(keeper, form, 'Late Workshop'), /changed since you opened it/)
  await assert.rejects(workshopSave(keeper, { ...form, text_version: null }, 'Late Workshop'), /changed since you opened it/)
  assert.deepEqual([(await stats(steady)).bio, await log()], ['From the round', [old, 'From the Workshop']])
  await workshopSave(keeper, await stats(steady), 'Workshop again')
  assert.deepEqual([(await stats(steady)).bio, await log()], ['Workshop again', [old, 'From the Workshop', 'From the round']])
  // Correcting the bracket's words leaves an original that has moved on.
  await correct(table, final.id, { rename: { combatantId: steady, name: form.name, bio: 'Round, spelled right' } })
  assert.equal((await stats(steady)).bio, 'Workshop again')
})
await check('a host’s bracket-only bio does not get in its owner’s way', async () => {
  const table = await playing()
  const { id, host, people } = table
  let round = await next(table)
  let rows = await Promise.all(round.combatants.map(c => stats(c.id)))
  let row = rows.find(r => r.owner_id !== host.id)
  if (!row) {
    // Round 1 paired both host combatants together; advance to Round 2 for a non-host entry.
    await host.now(id, 'resolve', { roundId: round.id, winnerId: round.combatants[0].id })
    round = await next(table)
    rows = await Promise.all(round.combatants.map(c => stats(c.id)))
    row = rows.find(r => r.owner_id !== host.id)
  }
  if (!row) return assert.fail('the round needs a combatant the host does not own')
  const owner = people.find(p => p.id === row.owner_id)
  const opened = (await owner.view(id)).you.bios[row.id]
  await editBio(host, table, round, row.id, 'House words', row.bio)
  const now = (await owner.view(id)).you.bios[row.id]
  assert.deepEqual([now.version, now.bio], [opened.version, row.bio], 'the original did not move')
  await register(owner, `Owner ${id}`)
  await workshopSave(owner, await stats(row.id), 'Owner words')
  assert.equal(bioIn(byNumber(await host.view(id), round.number), row.id), 'House words')
  await editBio(owner, table, round, row.id, 'Settled words', 'House words')
  assert.deepEqual([(await stats(row.id)).bio, (await stats(row.id)).bio_history.map(h => h.bio)], ['Settled words', [row.bio, 'Owner words']])
})
await check('a published original changes only after its owner confirms', async () => {
  const table = await finalWithStory()
  const { id, host, final, steady, keeper } = table
  const old = bioIn(final, steady)
  await publishRow(keeper, 'combatant', steady)
  assert.equal((await keeper.view(id)).you.bios[steady].isPublished, true)
  await refused(editBio(keeper, table, final, steady, 'Public words', old), 'published', /will be public/)
  assert.deepEqual([(await stats(steady)).bio, bioIn(byNumber(await host.view(id), 3), steady)], [old, old])
  if (keeper !== host) await editBio(host, table, final, steady, 'House words', old)
  await editBio(keeper, table, final, steady, 'Public words', keeper !== host ? 'House words' : old, { confirmed: true })
  assert.equal((await stats(steady)).bio, 'Public words')
})
await check('upgrading a database that already played brackets', async () => {
  const current = harness
  harness = await startHarness({ before: '20261220050000' })
  try {
    // Sent back after being written in the draft, after coming from the Stash, and simply stashed.
    const drafted = await entered()
    const { id, host, owner } = drafted
    const vetoed = Object.fromEntries(KINDS.map(([kind]) => [kind, drafted.entry(kind)]))
    for (const { slotId } of Object.values(vetoed)) await host.now(id, 'veto_slot', { slotId })
    const older = await stashRow(owner, 'combatant', 'Older Stash')
    await owner.act(id, 'submit_slot', { slotId: vetoed.combatant.slotId, work: { name: 'x', sourceId: older } })
    await host.now(id, 'veto_slot', { slotId: vetoed.combatant.slotId })
    const ordinary = await stashRow(owner, 'combatant', 'Never Entered')
    const replaced = await stashRow(owner, 'arena', 'Later Published')
    // Two secrets from a bracket that stopped early. One went on to a Classic game.
    const stopped = await entered()
    await stopped.host.now(stopped.id, 'end_early')
    const reused = stopped.entry('combatant').entry.id, kept = stopped.entry('arena').entry.id
    await (await classic({ people: stopped.people, host: stopped.host })).lockIn(stopped.owner, reused)
    // A secret that another bracket published, and one its maker published.
    const elsewhere = await entered()
    await elsewhere.host.now(elsewhere.id, 'end_early')
    const champion = elsewhere.entry('combatant').entry.id, shown = elsewhere.entry('arena').entry.id
    await finish(await secondBracket(elsewhere, 'combatant', champion), champion)
    await publishRow(elsewhere.owner, 'arena', shown)
    for (const [kind, entry] of [['combatant', champion], ['arena', shown], ['combatant', reused]]) assert.equal(await readable(drafted.spectator, kind, entry), 0, 'the old schema hides it')
    // A championship with a request nobody can answer.
    const stranded = await playing({ settings: { arenaEvolutionEnabled: true } })
    await win(stranded); await win(stranded)
    const final = await next(stranded)
    await stranded.host.now(stranded.id, 'request_arena_evolution', { roundId: final.id, writerId: stranded.people[1].id })
    await stranded.host.now(stranded.id, 'resolve', { roundId: final.id, winnerId: final.combatants[0].id })
    assert.ok(byNumber(await stranded.host.now(stranded.id, 'publish'), 3).arenaEvolutionPending)
    // And one still being played.
    const running = await playing({ settings: { anonymousCombatants: true } })
    await win(running, { evolution: { name: `Midway ${running.id}`, bio: '' } })
    const before = await running.host.view(running.id)

    harness.upgrade()

    for (const [kind] of KINDS) assert.deepEqual(await seenBy(drafted, kind, vetoed[kind].entry.id), onlyOwner, `vetoed ${kind}`)
    assert.deepEqual(await seenBy(drafted, 'combatant', older), everyone, 'the old schema kept no trace of this veto')
    assert.deepEqual(await seenBy(drafted, 'combatant', ordinary), everyone)
    assert.deepEqual(await seenBy(drafted, 'arena', replaced), everyone)
    assert.deepEqual(await seenBy(stopped, 'arena', kept), onlyOwner)
    assert.deepEqual(await seenBy(stopped, 'combatant', reused), everyone)
    // Older submissions join the Stash. An evolution stays where it was.
    for (const entry of [reused, champion]) assert.equal((await stats(entry)).source, 'bracket')
    assert.ok((await stashOf(stopped.owner)).includes(kept))
    assert.equal((await stats(byNumber(before, 1).evolution.toId)).source, 'game')
    assert.deepEqual(await seenBy(elsewhere, 'combatant', champion), everyone)
    assert.deepEqual(await seenBy(elsewhere, 'arena', shown), everyone)
    const record = await stranded.spectator.view(stranded.id)
    assert.equal(byNumber(record, 3).arenaEvolutionPending, undefined)
    assert.deepEqual([record.endedReason, record.championship.champions.length], ['published', 1])
    assert.deepEqual((await stranded.people[1].view(stranded.id)).you.writing, [])
    assert.deepEqual(await running.host.view(running.id), before, 'a running bracket is untouched')
    await win(running); await win(running)
    assert.equal((await running.host.now(running.id, 'publish')).endedReason, 'published')
    await drafted.owner.act(id, 'submit_slot', { slotId: vetoed.combatant.slotId, work: { name: 'x', sourceId: vetoed.combatant.entry.id } })
    await owner.act(id, 'submit_slot', { slotId: vetoed.arena.slotId, work: { name: 'Fresh Place' } })
    await finish(drafted)
    assert.deepEqual(await seenBy(drafted, 'combatant', vetoed.combatant.entry.id), everyone)
  } finally { harness.stop(); harness = current }
})
await check('a 32 field bracket plays through', async () => {
  const table = await reviewing({ settings: { fieldSize: 32, arenaCount: 5, arenaDeal: 'exhaust' }, bots: 2 })
  const view = await table.host.now(table.id, 'publish')
  assert.deepEqual([view.rounds.length, view.stages.length, view.endedReason], [31, 5, 'published'])
})

harness.stop()
process.stdout.write(`${passed} Brackets checks passed${failures.length ? `, ${failures.length} failed: ${failures.join('; ')}` : ''}.\n`)
process.exit(failures.length ? 1 : 0)
