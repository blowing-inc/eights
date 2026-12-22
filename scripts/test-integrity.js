// Plays Classic games through the real save path and compares what the database kept with a
// separate tally of what the table called. The tally never uses the app's scoring.
// Runs every migration in a disposable PostgreSQL. Docker must be running.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { applyDraw, applyMerge, applyWinner, computeSeriesStandings, getCombatantsToPublish, roundResultFor, undoRound } from '../src/gameLogic.js'
import { json, startHarness } from './bracket-harness.js'

let harness = await startHarness()
const sql = value => `'${String(value).replaceAll("'", "''")}'`
const admin = query => harness.admin(query)
const rows = query => admin(`SELECT to_jsonb(q) FROM (${query}) q;`)
const failures = []
let passed = 0
// ONLY=<part of a name> runs just the matching checks while working on them.
const check = async (name, body) => {
  // ONLY='one|other' runs the checks whose names include any of the parts.
  if (process.env.ONLY && !process.env.ONLY.split('|').some(part => name.includes(part))) return
  try { await body(); passed++; process.stdout.write(`  ok  ${name}\n`) } catch (error) { failures.push(name); process.stdout.write(`FAIL  ${name}\n${error.stack}\n`) }
  harness.release()
}

// The same table and the same results every run.
let seed = 7
const random = n => { seed = (seed * 48271) % 2147483647; return seed % n }
let made = 0
const newId = prefix => `${prefix}${++made}`

const register = async (person, name) => { await person.call(`public.eights_register(${sql(person.token)}, ${sql(name)}, '12345')`); person.name = name; person.registered = true }
async function table(names, registered = true) {
  const people = []
  for (const name of names) { const person = await harness.guest(); person.name = name; if (registered) await register(person, name); people.push(person) }
  return people
}
const load = async id => (await rows(`SELECT data FROM public.rooms WHERE id = ${sql(id)}`))[0].data
const save = (person, room, revision = room._revision) => person.call(`public.eights_save_room_authorized(${sql(room.id)}, ${json(room)}, ${revision ?? 'NULL'})`)
const saveVariant = (person, room, variant) => person.call(`public.eights_save_room_variant(${sql(room.id)}, ${room._revision}, ${json(room)}, ${json(variant)})`)

// A locked draft. `tally` is what the table would write on paper.
async function classic(people, size, returning = [], extra = {}) {
  const [host] = people, id = newId('IN'), combatants = {}
  for (const person of people) {
    combatants[person.id] = Array.from({ length: size }, (_, i) => {
      const old = person === host ? returning[i] : null
      return { id: old?.id ?? newId('fighter'), name: old?.name ?? newId('Fighter '), bio: 'A bio', ownerId: person.id, ownerName: person.name, wins: 0, losses: 0, draws: 0, battles: [] }
    })
    for (const c of combatants[person.id]) await person.call(`public.eights_upsert_own_draft_combatant(${[c.id, c.name, c.bio, person.id, person.name].map(sql).join()})`)
  }
  const players = people.map(p => ({ id: p.id, name: p.name }))
  await save(host, { id, code: id, host: host.id, seriesOwnerId: host.id, phase: 'lobby', players, combatants: {}, rounds: [], currentRound: 0, createdAt: 1, settings: { rosterSize: size }, ...extra })
  await save(host, { ...await load(id), phase: 'battle', combatants })
  return { id, host, people, size, tally: [] }
}
async function start({ id, host, people }) {
  const room = await load(id), n = room.currentRound + 1
  await save(host, { ...room, phase: 'voting', currentRound: n, rounds: [...room.rounds, { id: newId('round'), number: n, combatants: people.map(p => room.combatants[p.id][n - 1]), picks: {}, winner: null }] })
}
// outcome: { win, evolve } | { draw: [...] } | { advance: [...] } | { merge: [...] }, by seat.
async function settle(game, outcome) {
  const { id, host, people } = game, room = await load(id), rounds = [...room.rounds], round = { ...rounds.at(-1), resolvedAt: 1 }, seats = round.combatants
  const chosen = outcome.draw ?? outcome.advance ?? outcome.merge
  let combatants, variant
  if ('win' in outcome) {
    const winner = seats[outcome.win]
    round.winner = winner
    combatants = applyWinner(room, round, winner.id)
    if (outcome.evolve) {
      variant = { id: newId('form'), name: newId('Form '), parent: winner, generation: 1 }
      round.evolution = { fromId: winner.id, fromName: winner.name, toId: variant.id, toName: variant.name, toBio: '', ownerId: winner.ownerId, ownerName: winner.ownerName, authorId: host.id }
    }
  } else {
    round.draw = { combatantIds: chosen.map(i => seats[i].id) }
    if (!outcome.draw) round.drawOutcome = 'all_advance'
    if (outcome.merge) {
      const [primary, ...others] = chosen.map(i => seats[i])
      variant = { id: newId('form'), name: newId('Form '), parent: primary, generation: 1 }
      round.merge = { fromIds: round.draw.combatantIds, fromNames: chosen.map(i => seats[i].name), toId: variant.id, toName: variant.name, toBio: '', primaryOwnerId: primary.ownerId, primaryOwnerName: primary.ownerName,
        coOwnerIds: others.map(c => c.ownerId), coOwnerNames: others.map(c => c.ownerName), authorId: host.id }
      combatants = applyMerge(room, round)
    } else combatants = applyDraw(room, round)
  }
  rounds[rounds.length - 1] = round
  const next = { ...room, rounds, combatants, phase: 'battle' }
  if (variant) await saveVariant(host, next, { id: variant.id, name: variant.name, bio: '', ownerId: variant.parent.ownerId, ownerName: variant.parent.ownerName,
    lineage: { rootId: variant.parent.id, parentId: variant.parent.id, generation: 1, bornFrom: { opponentName: 'Someone', gameCode: id, roundNumber: round.number, parentName: variant.parent.name } } })
  else await save(host, next)
  game.tally.push(seats.map((c, i) => ({ id: c.id, player: people[i].name,
    result: 'win' in outcome ? (i === outcome.win ? 'W' : 'L') : chosen.includes(i) ? (outcome.draw ? 'D' : 'W') : outcome.merge ? '-' : 'L' })))
  return variant
}
async function undo(game) {
  const room = await load(game.id)
  await save(game.host, { ...room, rounds: room.rounds.slice(0, -1), combatants: undoRound(room, room.rounds.at(-1)), currentRound: room.currentRound - 1, phase: 'battle' })
  game.tally.pop()
}
// What the host's browser sends after the final result. Its connection can drop before this.
async function publish({ id, host, size }) {
  const room = await load(id)
  await host.call(`public.eights_publish_game_combatants(${sql(id)}, ARRAY[${getCombatantsToPublish(room.combatants, room.rounds, size).map(sql)}])`)
}
const complete = async game => save(game.host, { ...await load(game.id), phase: 'ended' })
const awards = async (type, id) => (await rows(`SELECT type FROM public.awards WHERE recipient_type = ${sql(type)} AND recipient_id = ${sql(id)} ORDER BY type`)).map(a => a.type)
const statusOf = async id => (await rows(`SELECT status FROM public.combatants WHERE id = ${sql(id)}`))[0].status

await check('a season of games: records, standings and awards all match what the table called', async () => {
  const people = await table(['Mara', 'Ana', 'Ben']), games = []
  let favorites = []
  for (let i = 0; i < 14; i++) {
    const game = await classic(people.slice(0, 2 + (i % 2)), 3, favorites), seats = game.people.length
    for (let n = 0; n < 3; n++) {
      const a = random(seats), b = (a + 1) % seats
      const play = () => { const o = [{ win: a }, { win: b }, { win: a, evolve: true }, { draw: [a, b] }, { advance: [a, b] }, { merge: [a, b] }]; return o[random(o.length)] }
      await start(game)
      await settle(game, play())
      if (random(4) === 0) { await undo(game); await start(game); await settle(game, play()) }
    }
    await complete(game)
    games.push(game)
    favorites = (await load(game.id)).combatants[people[0].id].slice(0, 2)
  }
  const expected = {}
  for (const { id, result } of games.flatMap(g => g.tally.flat())) { expected[id] ??= { W: 0, L: 0, D: 0, '-': 0 }; expected[id][result]++ }
  for (const { id, wins, losses, draws } of await rows('SELECT id, wins, losses, draws FROM public.combatants')) {
    const { W, L, D } = expected[id] ?? { W: 0, L: 0, D: 0 }
    assert.deepEqual([wins, losses, draws], [W, L, D], id)
  }
  for (const game of games) {
    const score = Object.fromEntries(game.people.map(p => [p.name, { W: 0, L: 0, D: 0, '-': 0 }]))
    for (const { player, result } of game.tally.flat()) score[player][result]++
    const shown = Object.fromEntries(computeSeriesStandings([await load(game.id)]).map(s => [s.playerName, [s.wins, s.losses, s.draws]]))
    assert.deepEqual(shown, Object.fromEntries(Object.entries(score).map(([name, s]) => [name, [s.W, s.L, s.D]])))
    const holders = async type => (await rows(`SELECT recipient_name name FROM public.awards WHERE scope_id = ${sql(game.id)} AND type = ${sql(type)}`)).map(a => a.name).sort()
    const names = test => Object.keys(score).filter(name => test(score[name])).sort(), best = Math.max(...Object.values(score).map(s => s.W))
    assert.deepEqual(await holders('most_wins'), names(s => s.W > 0 && s.W === best), `${game.id} most wins ${JSON.stringify(score)}`)
    assert.deepEqual(await holders('undefeated'), names(s => s.W > 0 && !s.L), `${game.id} undefeated ${JSON.stringify(score)}`)
    assert.deepEqual(await holders('shutout'), names(s => !s.W && s.L > 0), `${game.id} shutout ${JSON.stringify(score)}`)
  }
})

await check('a finished game reaches The Cast even when the last call from the host is lost', async () => {
  const people = await table(['Lost', 'Reply'])
  const game = await classic(people, 2)
  await start(game)
  const form1 = await settle(game, { win: 0, evolve: true })
  const round1Ids = [...game.tally.flat().map(f => f.id), form1.id]
  assert.deepEqual(new Set(await Promise.all(round1Ids.map(statusOf))), new Set(['stashed']), 'non-final round stays stashed')
  await start(game)
  await settle(game, { win: 1 })
  const everyone = [...new Set([...game.tally.flat().map(f => f.id), form1.id])]
  assert.deepEqual(new Set(await Promise.all(everyone.map(statusOf))), new Set(['published']), 'publishes on final-round resolution before room close')
  const early = await classic(people, 2)
  await start(early); await settle(early, { win: 0 })
  await save(early.host, { ...await load(early.id), phase: 'ended', endedEarly: true })
  assert.equal(await statusOf(early.tally[0][0].id), 'stashed', 'an abandoned game leaves the Stash alone')
})

await check('undoing the final round takes its new form out of The Cast and keeps it in the Stash', async () => {
  const game = await classic(await table(['Second', 'Thoughts']), 1)
  const statsOf = async id => (await rows(`SELECT wins, losses, draws, status FROM public.combatants WHERE id = ${sql(id)}`))[0]
  await start(game)
  const form1 = await settle(game, { win: 0, evolve: true })
  const id0 = game.tally[0][0].id, id1 = game.tally[0][1].id
  assert.equal(await statusOf(form1.id), 'published')
  assert.deepEqual(await statsOf(id0), { wins: 1, losses: 0, draws: 0, status: 'published' })
  assert.deepEqual(await statsOf(id1), { wins: 0, losses: 1, draws: 0, status: 'published' })
  await undo(game)
  assert.equal(await statusOf(form1.id), 'stashed')
  assert.deepEqual(await statsOf(id0), { wins: 0, losses: 0, draws: 0, status: 'published' })
  assert.deepEqual(await statsOf(id1), { wins: 0, losses: 0, draws: 0, status: 'published' })
  await start(game)
  const form2 = await settle(game, { win: 1, evolve: true })
  assert.equal(await statusOf(form1.id), 'stashed')
  assert.equal(await statusOf(form2.id), 'published')
  assert.deepEqual(await statsOf(id0), { wins: 0, losses: 1, draws: 0, status: 'published' })
  assert.deepEqual(await statsOf(id1), { wins: 1, losses: 0, draws: 0, status: 'published' })
  await complete(game)
  assert.equal(await statusOf(form1.id), 'stashed')
  assert.equal(await statusOf(form2.id), 'published')
})

const everywhere = async id => {
  const tables = await admin(`SELECT to_jsonb(tablename) FROM pg_tables WHERE schemaname = 'public' ORDER BY 1;`), found = []
  for (const name of tables) if ((await rows(`SELECT 1 hit FROM public.${name} t WHERE position(${sql(id)} IN to_jsonb(t)::text) > 0`)).length) found.push(name)
  return found
}
// Every table, private ones included, that still names this identity.
const traces = async id => {
  const tables = await admin(`SELECT to_jsonb(schemaname || '.' || tablename) FROM pg_tables WHERE schemaname IN ('public', 'eights_private') ORDER BY 1;`), found = []
  // A portrait keeps who submitted it, and its save remembers who began it. Those are the record.
  const record = { 'public.combatant_portraits': " - 'submitted_by'", 'eights_private.portrait_saves': " - 'actor_id' - 'result'" }
  for (const name of tables) if ((await rows(`SELECT 1 hit FROM ${name} t WHERE position(${sql(id)} IN (to_jsonb(t)${record[name] ?? ''})::text) > 0`)).length) found.push(name)
  return found
}
const submittedBy = async id => (await rows(`SELECT 1 hit FROM public.combatant_portraits WHERE submitted_by = ${sql(id)}`)).length
// A write the browser makes straight to a table, under row security as this person.
const asPerson = (person, statement) => admin(`DO $do$ BEGIN PERFORM set_config('role', 'anon', true);
  PERFORM set_config('request.headers', ${sql(JSON.stringify({ 'x-eights-session': person.token }))}, true); ${statement}; END $do$;`)
const winAs = async (person, other) => {
  const game = await classic([other, person], 2)
  await start(game)
  await person.call(`public.eights_pick_round(${sql(game.id)}, ${sql((await load(game.id)).rounds[0].id)}, ${sql((await load(game.id)).rounds[0].combatants[1].id)})`)
  await settle(game, { win: 1, evolve: true }); await start(game); await settle(game, { merge: [1, 0] }); await complete(game)
  return game
}
await check('merging two accounts moves every record and closes the retired one', async () => {
  const [kept, dropped, rival] = await table(['Kept', 'Dropped', 'Rival'])
  const game = await winAs(dropped, rival), open = await classic([dropped, rival], 1)
  await start(open)
  const own = [['arenas', `(id, name, owner_id, owner_name) VALUES ('merge-arena', 'Pier', `], ['groups', `(id, name, owner_id, owner_name) VALUES ('merge-group', 'Crew', `], ['leagues', `(id, name, season_count, owner_id, owner_name) VALUES ('merge-league', 'League', 1, `],
    ['arena_playlists', `(name, owner_id, owner_name) VALUES ('List', `], ['seasons', `(id, name, series_count, owner_id, owner_name) VALUES ('merge-season', 'Season', 1, `]]
  for (const [name, start] of own) await admin(`INSERT INTO public.${name} ${start}${sql(dropped.id)}, 'Dropped') RETURNING 'true'::jsonb;`)
  const before = await rows(`SELECT id, wins, losses, draws FROM public.combatants WHERE owner_id = ${sql(dropped.id)} ORDER BY id`)
  // An older client sends only the part of each room it knows how to change, and only some rooms.
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql(dropped.id)}, ${sql(kept.id)}, ${json([{ id: game.id, data: { ...await load(game.id), host: 'nonsense' } }])});`)
  assert.deepEqual(await everywhere(dropped.id), [])
  const room = await load(game.id)
  assert.equal(room.host, rival.id)
  assert.deepEqual([room.rounds[0].winner.ownerId, room.rounds[0].evolution.ownerId, room.rounds[0].picks[kept.id]], [kept.id, kept.id, room.rounds[0].winner.id])
  assert.deepEqual(computeSeriesStandings([room]).find(s => s.playerId === kept.id).wins, 2)
  assert.deepEqual(await awards('player', kept.id), ['most_wins', 'undefeated'])
  assert.deepEqual(await rows(`SELECT id, wins, losses, draws FROM public.combatants WHERE owner_id = ${sql(kept.id)} AND owner_name = 'Kept' ORDER BY id`), before)
  for (const [name] of own) assert.equal((await rows(`SELECT owner_name FROM public.${name} WHERE owner_id = ${sql(kept.id)}`))[0].owner_name, 'Kept', name)
  assert.ok((await kept.call(`public.eights_login('Dropped', '12345')`)).error)
  assert.equal(await kept.call(`public.eights_session(${sql(dropped.token)})`), null)
  await assert.rejects(admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql(rival.id)}, ${sql(kept.id)}, '[]');`), /separate review/)
  await assert.rejects(admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql((await table(['Late']))[0].id)}, ${sql(kept.id)}, ${json([{ id: game.id, data: { ...room, _revision: 1 } }])});`), /refresh/)
})

// Waits until this many calls are held up by someone else's lock, or `settled` says why not.
async function queued(watcher, calls, settled = () => false) {
  for (let i = 0; i < 100; i++) {
    const [waiting] = await watcher.connection.rows('SELECT to_jsonb(count(DISTINCT pid)) FROM pg_locks WHERE NOT granted;')
    if (waiting >= calls) return true
    if (settled()) return false
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  return false
}
await check('a merge that waits for a change to a room judges the room as it is afterwards', async () => {
  const [host, kept, dropped, watcher] = await table(['Lobby Host', 'Joining', 'Seated', 'Watcher'])
  const seat = p => ({ id: p.id, name: p.name }), id = newId('IN')
  await save(host, { id, code: id, host: host.id, seriesOwnerId: host.id, phase: 'lobby', players: [seat(host), seat(dropped)], combatants: {}, rounds: [], currentRound: 0, createdAt: 1, settings: { rosterSize: 1 } })
  // Saves a change, lets the merge reach the locked room, then commits the change.
  const mergeDuring = async (person, change, payload) => {
    const room = await load(id)
    await person.connection.send('BEGIN;')
    await save(person, { ...room, ...change(room) })
    const merge = admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql(dropped.id)}, ${sql(kept.id)}, ${json(payload(room))});`).then(() => 'merged', error => error.message)
    const waiting = await queued(watcher, 1)
    await person.connection.send('COMMIT;')
    const result = await merge
    assert.ok(waiting, 'the merge waited for the change')
    return result
  }
  const current = room => [{ id, data: { ...room, host: 'nonsense' } }]
  assert.match(await mergeDuring(host, () => ({ settings: { rosterSize: 2 } }), current), /refresh/, 'the preview is out of date')
  for (const payload of [() => [], current]) {
    assert.match(await mergeDuring(kept, room => ({ players: [...room.players, seat(kept)] }), payload), /separate review/)
    const room = await load(id)
    assert.deepEqual(room.players.map(p => p.id), [host.id, dropped.id, kept.id], 'both keep their own seat')
    assert.ok(await dropped.call(`public.eights_session(${sql(dropped.token)})`), 'a refused merge retires nobody')
    await save(host, { ...room, players: room.players.slice(0, 2) })
  }
  assert.equal(await mergeDuring(host, () => ({ settings: { rosterSize: 3 } }), () => []), 'merged')
  const room = await load(id)
  assert.deepEqual([room.players.map(p => p.id), room.settings.rosterSize], [[host.id, kept.id], 3], 'the change made meanwhile is kept')
})

const seat = p => ({ id: p.id, name: p.name })
const lobby = (id, host, players, extra = {}) => ({ id, code: id, host: host.id, seriesOwnerId: host.id, phase: 'lobby', players: players.map(seat), spectators: [], combatants: {}, rounds: [], currentRound: 0, createdAt: 1, settings: { rosterSize: 1 }, ...extra })
// The ways to take a seat. Each prepares a table and returns who acts, the room and the call.
const waysIn = {
  'creating a game': async (host, guest) => { const id = newId('IN'); return { person: guest, id, take: () => save(guest, lobby(id, guest, [guest])) } },
  'joining a lobby': async (host, guest) => {
    const id = newId('IN')
    await save(host, lobby(id, host, [host]))
    const room = await load(id)
    return { person: guest, id, take: () => save(guest, { ...room, players: [...room.players, seat(guest)] }) }
  },
  'watching a bracket': async (host, guest) => {
    const id = newId('IN')
    await save(host, { ...lobby(id, host, [host, (await table([newId('Drafter ')]))[0]]), mode: 'brackets', settings: { fieldSize: 4, arenaCount: 1 } })
    await host.now(id, 'start_draft')
    return { person: guest, id, take: () => guest.act(id, 'spectate', { name: guest.name }) }
  },
  'the next game of a series': async (host, guest) => {
    const game = await classic([host, guest], 1), id = newId('IN'), previous = await load(game.id)
    const next = { ...lobby(id, host, [host, guest]), phase: 'draft', players: previous.players, prevRoomId: game.id, seriesId: game.id, seriesIndex: 2 }
    return { person: host, id, take: () => host.call(`public.eights_continue_series(${sql(game.id)}, ${previous._revision}, ${json(next)})`) }
  },
}
// Only an account can sign in from a game a guest played.
const signIn = async (host, account) => {
  const [guest] = await table([newId('Visitor ')], false), game = await classic([host, guest], 1), { _revision } = await load(game.id)
  return { person: account, id: game.id, take: () => account.call(`public.eights_link_room_identity(${sql(game.id)}, ${sql(guest.token)}, ${_revision})`) }
}
const retirements = {
  'an account merge': { registered: true, call: async (from, to) => `public.eights_admin_merge_users(${sql(from.id)}, ${sql(to.id)}, '[]')` },
  'a guest link': { registered: false, call: async (from, to) => {
    const known = await rows(`SELECT id, revision FROM public.rooms WHERE data->'players' @> ${json([{ id: from.id }])}`)
    return `public.eights_admin_link_guest(${sql(from.id)}, ${sql(to.id)}, '', ${json(known.map(r => ({ id: r.id, data: { id: r.id, _revision: r.revision } })))})`
  } },
}
for (const [retirement, { registered, call }] of Object.entries(retirements)) await check(`${retirement} never leaves a new seat under the retired identity`, async () => {
  const [host, watcher] = await table(['Host', 'Watcher'], false), outcome = promise => promise.then(() => 'done', error => error.message)
  for (const [way, prepare] of Object.entries({ ...waysIn, ...registered && { 'signing in from a game': signIn } })) for (const first of ['retirement', 'seat']) {
    const label = `${way}, ${first} first`
    const [kept] = await table([newId('Kept ')]), [dropped] = await table([newId('Dropped ')], registered)
    // Sorts before every other room, so the retirement stops here with the rest still unread.
    const held = newId('AA')
    await save(host, lobby(held, host, [host, dropped]))
    const { person, id, take } = await prepare((await table([newId('Table ')], false))[0], dropped)
    const retire = await call(dropped, kept), blocker = first === 'seat' ? person : host
    await blocker.connection.send('BEGIN;')
    if (first === 'seat') await take()
    else await host.connection.send(`SELECT test.call(${sql(host.token)}, ${sql(`public.eights_save_room_authorized(${sql(held)}, ${json(await load(held))}, 0)`)});`)
    let taken = false
    const retiring = outcome(admin(`SELECT to_jsonb(1) FROM ${retire};`))
    assert.ok(await queued(watcher, 1), `${label}: the retirement waits`)
    const taking = first === 'seat' ? null : outcome(take()).then(result => { taken = true; return result })
    if (taking) await queued(watcher, 2, () => taken)
    // The host's change only held the room. Dropping it lets a guest link go ahead on what it expected.
    await blocker.connection.send(first === 'seat' ? 'COMMIT;' : 'ROLLBACK;')
    const result = await retiring
    if (taking) assert.notEqual(await taking, 'done', `${label}: a retired identity takes no seat`)
    // Guest linking names every room it expects. A room that changed or appeared sends the admin back to look again.
    if (registered || taking) assert.equal(result, 'done', label)
    else if (result !== 'done') {
      assert.match(result, /refresh/i, label)
      await admin(`SELECT to_jsonb(1) FROM ${await call(dropped, kept)};`)
    }
    assert.deepEqual(await everywhere(dropped.id), [], `${label}: nothing keeps the retired identity`)
    if (first === 'seat') { const room = await load(id); assert.ok([...room.players, ...room.spectators ?? []].some(p => p.id === kept.id), `${label}: the seat follows`) }
  }
})

// Writes a retiring identity can have in flight: straight to a table, or through a call that
// takes no room lock. Each returns the statement to run as that person.
const writesInFlight = {
  'a new fighter': person => `INSERT INTO public.combatants (id, name, owner_id, owner_name) VALUES (${sql(newId('late-'))}, 'Late', ${sql(person.id)}, 'x')`,
  'a draft fighter saved by call': person => `SELECT public.eights_upsert_own_draft_combatant(${sql(newId('late-'))}, 'Late', '', ${sql(person.id)}, 'x')`,
  'an arena reaction': (person, ctx) => `INSERT INTO public.arena_reactions (arena_id, user_id, reaction) VALUES (${sql(ctx.arena)}, ${sql(person.id)}, 'like')`,
  'a new group': person => `INSERT INTO public.groups (id, name, owner_id, owner_name) VALUES (${sql(newId('late-group-'))}, 'Late', ${sql(person.id)}, 'x')`,
  'a group membership': (person, ctx) => `SELECT public.eights_replace_combatant_groups(${sql(ctx.fighter)}, ARRAY[${sql(ctx.group)}])`,
  'a season vote': (person, ctx) => `SELECT public.eights_submit_ballot(${sql(ctx.ballot.id)}, 'nomination', ${sql(ctx.ballot.nominee)}, false)`,
  'a bracket submission': (person, ctx) => `SELECT public.eights_bracket_act(${sql(ctx.bracket)}, 'submit_slot', ${json({ slotId: ctx.slot, work: { name: 'Late Entry', bio: 'b' } })}, gen_random_uuid(), NULL)`,
}
// The open ballot and the bracket draft those two need.
async function inFlightTables(write, host, person) {
  if (write === 'a season vote') {
    const seasonId = newId('season')
    await asPerson(host, `INSERT INTO public.seasons (id, name, series_count, owner_id, owner_name) VALUES (${sql(seasonId)}, 'Season', 1, ${sql(host.id)}, 'Host')`)
    const game = await classic([host, person], 1, [], { seasonId }); await start(game); await settle(game, { win: 0 }); await complete(game)
    await admin(`UPDATE public.seasons SET status = 'ended' WHERE id = ${sql(seasonId)} RETURNING 'true'::jsonb;`)
    const [award] = await rows(`SELECT id, ballot_state FROM public.awards WHERE scope_id = ${sql(seasonId)} AND ballot_state IS NOT NULL ORDER BY id LIMIT 1`)
    return { ballot: { id: award.id, nominee: award.ballot_state.nominees[0].id } }
  }
  if (write === 'a bracket submission') {
    const bracket = newId('IN')
    await save(host, { ...lobby(bracket, host, [host, person]), mode: 'brackets', settings: { fieldSize: 4, arenaCount: 1 } })
    await host.now(bracket, 'start_draft')
    return { bracket, slot: (await person.view(bracket)).draft.mine[0].slotId }
  }
  return {}
}
for (const [retirement, { registered, call }] of Object.entries(retirements)) await check(`${retirement} never leaves a write in flight under the retired identity`, async () => {
  const [host, watcher, rival] = await table(['Host', 'Watcher', 'Rival'], false)
  const arena = newId('arena-')
  await asPerson(rival, `INSERT INTO public.arenas (id, name, owner_id, owner_name, status) VALUES (${sql(arena)}, 'Dock', ${sql(rival.id)}, 'Rival', 'published')`)
  for (const [write, statement] of Object.entries(writesInFlight)) for (const first of ['retirement', 'write']) {
    const label = `${write}, ${first} first`
    const [kept] = await table([newId('Kept ')]), [dropped] = await table([newId('Dropped ')], registered)
    const ctx = { arena, fighter: newId('mine-'), group: newId('group-'), ...await inFlightTables(write, host, dropped) }
    await asPerson(dropped, `INSERT INTO public.combatants (id, name, owner_id, owner_name) VALUES (${sql(ctx.fighter)}, 'Mine', ${sql(dropped.id)}, 'x')`)
    await asPerson(dropped, `INSERT INTO public.groups (id, name, owner_id, owner_name) VALUES (${sql(ctx.group)}, 'Mine', ${sql(dropped.id)}, 'x')`)
    const held = newId('AA')
    await save(host, lobby(held, host, [host, dropped]))
    const retire = await call(dropped, kept)
    const writing = `SET LOCAL ROLE anon; SELECT set_config('request.headers', ${sql(JSON.stringify({ 'x-eights-session': dropped.token }))}, true); ${statement(dropped, ctx)};`
    let result, written
    if (first === 'write') {
      await dropped.connection.send(`BEGIN; ${writing}`)
      const retiring = admin(`SELECT to_jsonb(1) FROM ${retire};`).then(() => 'done', e => e.message)
      await queued(watcher, 1, () => false)
      await dropped.connection.send('COMMIT;')
      result = await retiring
      written = 'done'
    } else {
      await host.connection.send(`BEGIN; SELECT test.call(${sql(host.token)}, ${sql(`public.eights_save_room_authorized(${sql(held)}, ${json(await load(held))}, 0)`)});`)
      const retiring = admin(`SELECT to_jsonb(1) FROM ${retire};`).then(() => 'done', e => e.message)
      assert.ok(await queued(watcher, 1), `${label}: the retirement waits`)
      written = await dropped.connection.send(`BEGIN; ${writing} COMMIT;`).then(() => 'done', async e => { await dropped.connection.send('ROLLBACK;'); return e.message })
      await host.connection.send('ROLLBACK;')
      result = await retiring
    }
    // A guest link checks the rooms the admin saw. One that changed meanwhile sends them back to look again.
    if (!registered && /refresh/.test(result)) result = await admin(`SELECT to_jsonb(1) FROM ${await call(dropped, kept)};`).then(() => 'done', e => e.message)
    assert.equal(result, 'done', `${label}: the retirement went ahead (${result})`)
    assert.deepEqual(await traces(dropped.id), [], `${label}: nothing keeps the retired identity (write: ${written})`)
  }
})

await check('merging an account reaches bracket lobbies that never drafted, open or cancelled', async () => {
  const [host, kept, dropped] = await table(['Lobby Keeper', 'Stays', 'Retires']), seat = p => ({ id: p.id, name: p.name })
  const lobby = async (role, cancelled) => {
    const id = newId('IN')
    await save(host, { id, code: id, mode: 'brackets', phase: 'lobby', host: host.id, createdAt: 1, spectators: [], rounds: [], combatants: {}, currentRound: 0, players: [seat(host)], settings: { fieldSize: 4, arenaCount: 1 } })
    const room = await load(id)
    await save(dropped, { ...room, [role]: [...room[role], seat(dropped)] })
    if (cancelled) await save(host, { ...await load(id), phase: 'ended', cancelledAt: 2 })
    return { id, role, before: await load(id) }
  }
  const lobbies = []
  for (const role of ['spectators', 'players']) for (const cancelled of [true, false]) lobbies.push(await lobby(role, cancelled))
  // The browser sends only the rooms where the retired account was a player.
  const payload = lobbies.filter(l => l.role === 'players').map(({ id, before }) => ({ id, data: before }))
  await admin('BEGIN;')
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql(dropped.id)}, ${sql(kept.id)}, ${json(payload)});`)
  await admin('SAVEPOINT merged;')
  await assert.rejects(admin(`UPDATE public.rooms SET data = data || '{"spectators": []}' WHERE id = ${sql(lobbies[0].id)} RETURNING 'true'::jsonb;`), /not available in a bracket/, 'the merge closes the lobby again behind itself')
  await admin('ROLLBACK TO merged;')
  await admin('COMMIT;')
  for (const { id, role, before } of lobbies) {
    const after = await load(id)
    assert.equal(after[role].at(-1).id, kept.id, `${role} of a lobby that is ${before.phase}`)
    assert.deepEqual([after.phase, after.cancelledAt, after.players.length, after.spectators.length], [before.phase, before.cancelledAt, before.players.length, before.spectators.length])
  }
  assert.deepEqual(await everywhere(dropped.id), [])
})

await check('a merged identity keeps one seat in a room where it both played and watched', async () => {
  const roles = { 'kept plays, retired watches': ['players', 'spectators'], 'retired plays, kept watches': ['spectators', 'players'], 'both watch': ['spectators', 'spectators'] }
  for (const [retirement, registered] of [['an account merge', true], ['a guest link', false]]) {
    const [host] = await table([newId('Host ')]), [kept] = await table([newId('Kept ')]), [dropped] = await table([newId('Dropped ')], registered), rooms = []
    for (const [label, [keptRole, droppedRole]] of Object.entries(roles)) for (const mode of ['classic', 'brackets']) {
      const id = newId('IN'), room = lobby(id, host, [host], mode === 'brackets' ? { mode, settings: { fieldSize: 4, arenaCount: 1 } } : {})
      room[keptRole].push(seat(kept)); room[droppedRole].push(seat(dropped))
      await admin(`INSERT INTO public.rooms (id, data, revision) VALUES (${sql(id)}, ${json(room)}, 0) RETURNING 'true'::jsonb;`)
      rooms.push({ id, label: `${retirement}, ${mode}: ${label}`, player: [keptRole, droppedRole].includes('players') })
    }
    const call = await retirements[retirement].call(dropped, kept)
    await admin(`SELECT to_jsonb(1) FROM ${call};`)
    for (const { id, label, player } of rooms) {
      const after = await load(id), seats = [...after.players, ...after.spectators].filter(s => s.id === kept.id)
      assert.deepEqual([seats.length, after.players.some(s => s.id === kept.id)], [1, player], label)
    }
  }
})

await check('an open season ballot keeps one place and one vote for a merged player', async () => {
  const [host, kept, dropped, rival] = await table(['Season Host', 'Voter', 'Voter Two', 'Season Rival'])
  const merge = (from, to) => admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql(from.id)}, ${sql(to.id)}, '[]');`)
  const vote = (person, award, close = false) => person.call(`public.eights_submit_ballot(${sql(award.id)}, 'nomination', ${close ? 'NULL' : sql(award.ballot_state.nominees[0].id)}, ${close})`)
  const ballots = async (seasonId, tables) => {
    await admin(`INSERT INTO public.seasons (id, name, series_count, owner_id, owner_name) VALUES (${sql(seasonId)}, 'Season', 1, ${sql(host.id)}, 'Season Host') RETURNING 'true'::jsonb;`)
    for (const people of tables) { const game = await classic(people, 1, [], { seasonId }); await start(game); await settle(game, { win: 0 }); await complete(game) }
    await admin(`UPDATE public.seasons SET status = 'ended' WHERE id = ${sql(seasonId)} RETURNING 'true'::jsonb;`)
    return rows(`SELECT id, ballot_state FROM public.awards WHERE scope_id = ${sql(seasonId)} AND ballot_state IS NOT NULL ORDER BY type`)
  }
  const read = async award => (await rows(`SELECT ballot_state, recipient_id FROM public.awards WHERE id = ${sql(award.id)}`))[0]
  const votesFor = async award => (await rows(`SELECT voter_id FROM public.votes WHERE award_id = ${sql(award.id)}`)).map(v => v.voter_id)

  // Different games of one season put both accounts on its ballots. Only the retired one voted.
  const shared = await ballots('shared-season', [[host, kept], [rival, dropped]])
  await vote(dropped, shared[0])
  const before = await read(shared[0])
  await assert.rejects(merge(dropped, kept), /Finish voting/)
  assert.deepEqual([await read(shared[0]), await votesFor(shared[0])], [before, [dropped.id]], 'a refused merge changes nothing')
  assert.ok(await dropped.call(`public.eights_session(${sql(dropped.token)})`))
  for (const award of shared) await vote(host, award, true)

  // Only the retired account is on this one: it voted in the first ballot and not in the second.
  const [voted, waiting] = await ballots('single-season', [[host, dropped]])
  await vote(dropped, voted)
  await merge(dropped, kept)
  const { ballot_state: state } = await read(voted)
  assert.deepEqual([Object.keys(state.voters).sort(), state.lockedVoterIds, await votesFor(voted)], [[host.id, kept.id].sort(), [kept.id], [kept.id]])
  await assert.rejects(vote(kept, voted), /already locked in/)
  await vote(kept, waiting)
  for (const award of [voted, waiting]) { await vote(host, award); assert.deepEqual([(await read(award)).ballot_state, (await votesFor(award)).length], [null, 2]) }
})

// A full history: hosting, playing, watching, writing, voting, curating and making things.
async function richHistory(person, rival, label) {
  const made = {}
  const game = await winAs(person, rival)
  made.published = (await load(game.id)).combatants[rival.id][0].id
  // A season ballot the person voted in, and an open lobby they host and keep alive.
  const seasonId = newId('season')
  await asPerson(rival, `INSERT INTO public.seasons (id, name, series_count, owner_id, owner_name) VALUES (${sql(seasonId)}, 'Season', 1, ${sql(rival.id)}, 'Rival')`)
  const seasonGame = await classic([rival, person], 1, [], { seasonId }); await start(seasonGame); await settle(seasonGame, { win: 1 }); await complete(seasonGame)
  await admin(`UPDATE public.seasons SET status = 'ended' WHERE id = ${sql(seasonId)} RETURNING 'true'::jsonb;`)
  for (const award of await rows(`SELECT id, ballot_state FROM public.awards WHERE scope_id = ${sql(seasonId)} AND ballot_state IS NOT NULL`)) {
    await person.call(`public.eights_submit_ballot(${sql(award.id)}, 'nomination', ${sql(award.ballot_state.nominees[0].id)}, false)`)
  }
  // Helping as a Super Host in a game whose host went quiet.
  if (person.superHost) {
    const helped = newId('IN')
    await save(rival, lobby(helped, rival, [rival, person]))
    await admin(`UPDATE eights_private.host_watch SET since = now() - interval '5 minutes' WHERE room_id = ${sql(helped)} RETURNING 'true'::jsonb;`)
    await admin(`DELETE FROM eights_private.room_presence WHERE room_id = ${sql(helped)} RETURNING 'true'::jsonb;`)
    await person.call(`public.eights_room_heartbeat(${sql(helped)})`)
    made.helping = (await person.call(`public.eights_claim_host_assistance(${sql(helped)})`)).acting_host_id === person.id
  }
  const hosted = newId('IN')
  await save(person, lobby(hosted, person, [person]))
  await person.call(`public.eights_room_heartbeat(${sql(hosted)})`)
  // Games they handed to someone else, in both modes.
  for (const extra of [{}, { mode: 'brackets', settings: { fieldSize: 4, arenaCount: 1 } }]) {
    const handed = newId('IN')
    await save(person, { ...lobby(handed, person, [person, rival]), ...extra })
    made[`handoff${extra.mode ?? ''}`] = await person.call(`public.eights_transfer_game_host(${sql(handed)}, ${sql(rival.id)}, ${(await load(handed))._revision})`).then(() => 'handed', e => e.message)
  }
  // The Workshop, groups, arenas, a Playlist, a reaction, a favourite and invitations.
  // The Workshop is for accounts.
  if (person.registered) {
    made.workshop = newId('ws-')
    await person.call(`public.eights_save_workshop_combatant(${sql(made.workshop)}, 'Made Here', 'First', '{}', '{}', true)`)
    await person.call(`public.eights_save_workshop_combatant(${sql(made.workshop)}, 'Made Here', 'Second', '{}', '{}', false, 'stashed', ${json([{ name: 'Made Here', bio: 'First' }])}, 0)`)
  }
  made.group = newId('group-')
  await asPerson(person, `INSERT INTO public.groups (id, name, owner_id, owner_name) VALUES (${sql(made.group)}, 'Crew', ${sql(person.id)}, ${sql(person.name)})`)
  await person.call(`public.eights_replace_group_combatants(${sql(made.group)}, ARRAY[${sql(made.published)}])`)
  made.arena = newId('arena-'); made.rivalArena = newId('arena-')
  await asPerson(person, `INSERT INTO public.arenas (id, name, owner_id, owner_name) VALUES (${sql(made.arena)}, 'Pier', ${sql(person.id)}, ${sql(person.name)})`)
  await asPerson(rival, `INSERT INTO public.arenas (id, name, owner_id, owner_name, status) VALUES (${sql(made.rivalArena)}, 'Dock', ${sql(rival.id)}, 'Rival', 'published')`)
  await asPerson(person, `INSERT INTO public.arena_reactions (arena_id, user_id, reaction) VALUES (${sql(made.rivalArena)}, ${sql(person.id)}, 'like')`)
  await asPerson(person, `INSERT INTO public.arena_playlists (name, owner_id, owner_name) VALUES ('Tour', ${sql(person.id)}, ${sql(person.name)})`)
  const [list] = await rows(`SELECT id FROM public.arena_playlists WHERE owner_id = ${sql(person.id)}`)
  await person.call(`public.eights_replace_playlist_slots(${sql(list.id)}::uuid, ARRAY[${sql(made.arena)}])`)
  await asPerson(person, `UPDATE public.users SET favorite_combatant_id = ${sql(made.published)} WHERE id = ${sql(person.id)}`).catch(() => {})
  await asPerson(rival, `INSERT INTO public.room_invitations (room_id, invitee_id, invitee_name, invited_by) VALUES (${sql(hosted)}, ${sql(person.id)}, ${sql(person.name)}, ${sql(rival.id)})`)
  // A portrait started on their own fighter.
  const own = (await rows(`SELECT id FROM public.combatants WHERE owner_id = ${sql(person.id)} ORDER BY id LIMIT 1`))[0]
  // The portraits edge function makes this call with the player's token.
  const portrait = async (submit, version, finish) => {
    const [request] = await admin('SELECT to_jsonb(gen_random_uuid());')
    const begun = (await admin(`SELECT public.eights_portrait_begin(${sql(person.token)}, ${sql(own.id)}, ${sql(request)}::uuid, ${submit}, ${version});`))[0]
    if (!finish) return begun
    return (await admin(`SELECT public.eights_portrait_finish(${sql(person.token)}, ${sql(request)}::uuid, ${version}, ${sql(`${own.id}/a.psd`)}, ${submit ? sql(`${own.id}/a.png`) : 'NULL'}, 512);`))[0]
  }
  // One submitted and one still in progress.
  made.portrait = [await portrait(true, 0, true), await portrait(false, 1, false)].map(p => p.error ?? 'ok')
  // A championship where they write an evolution, rewrite a bio, chat and vote, and a bracket they watch.
  const id = newId('IN')
  await save(rival, { ...lobby(id, rival, [rival, person]), mode: 'brackets', settings: { fieldSize: 4, arenaCount: 1 } })
  await rival.now(id, 'start_draft')
  for (const who of [rival, person]) for (const slot of (await who.view(id)).draft.mine) await who.act(id, 'submit_slot', { slotId: slot.slotId, work: { name: newId('Entry '), bio: 'b' } })
  for (const action of ['approve_all', 'begin_opening', 'skip_opening']) await rival.now(id, action)
  let round = (await rival.now(id, 'advance')).rounds.find(r => r.status === 'live')
  await person.act(id, 'chat', { roundId: round.id, text: 'hello' })
  const mine = round.combatants.find(c => c.ownerId === person.id)
  if (mine) {
    const { version } = (await person.view(id)).you.bios?.[mine.id] || {}
    made.bio = await person.act(id, 'edit_bio', { roundId: round.id, combatantId: mine.id, bio: 'Rewritten mid-round', from: mine.bio, originalVersion: version }).then(() => 'edited', e => e.message)
  }
  await rival.now(id, 'request_evolution', { roundId: round.id, winnerId: round.combatants[0].id, writerId: person.id })
  await person.act(id, 'write_evolution', { roundId: round.id, name: newId('Grown ') })
  for (let i = 0; i < 2; i++) { round = (await rival.now(id, 'advance')).rounds.find(r => r.status === 'live'); await rival.now(id, 'resolve', { roundId: round.id, winnerId: round.combatants[0].id }) }
  const view = await rival.now(id, 'open_award', { type: 'memorable_round' }), awardId = view.championship.awards.find(a => a.type === 'memorable_round').awardId
  const [award] = await rows(`SELECT ballot_state FROM public.awards WHERE id = ${sql(awardId)}`)
  await person.call(`public.eights_submit_ballot(${sql(awardId)}, 'nomination', ${sql(award.ballot_state.nominees[0].id)}, false)`)
  await rival.call(`public.eights_submit_ballot(${sql(awardId)}, 'nomination', NULL, true)`)
  await rival.now(id, 'publish')
  const watched = newId('IN')
  await save(rival, { ...lobby(watched, rival, [rival, (await table([newId('Other ')]))[0]]), mode: 'brackets', settings: { fieldSize: 4, arenaCount: 1 } })
  await rival.now(watched, 'start_draft')
  await person.act(watched, 'spectate', { name: person.name })
  process.stdout.write(`      ${label}: ${JSON.stringify(made)}\n`)
  return made
}

await check('a merge leaves no trace of the retired account anywhere', async () => {
  const [kept, dropped, rival] = await table([newId('Kept '), newId('Dropped '), newId('Rival ')])
  await admin(`UPDATE public.users SET is_super_host = true WHERE id = ${sql(dropped.id)} RETURNING 'true'::jsonb;`)
  dropped.superHost = true
  const made = await richHistory(dropped, rival, 'merge')
  assert.ok(made.helping, 'the retiring account was helping a host')
  await dropped.call(`public.eights_superhost_combatant_action(${sql(made.published)}, 'induct', NULL, 'note')`)
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql(dropped.id)}, ${sql(kept.id)}, '[]');`)
  assert.deepEqual(await traces(dropped.id), [])
  assert.equal(await submittedBy(dropped.id), 1, 'the portrait still says who submitted it')
})

await check('linking a guest leaves no trace of the guest anywhere', async () => {
  const [kept, rival] = await table([newId('Account '), newId('Rival ')]), [guest] = await table([newId('Guest ')], false)
  const made = await richHistory(guest, rival, 'guest link')
  // A host's recovery link for the guest, and a Classic room the guest only watched.
  const seated = newId('IN'), watched = newId('IN')
  await save(rival, lobby(seated, rival, [rival, guest]))
  made.recovery = await rival.call(`public.eights_issue_guest_recovery(${sql(rival.token)}, ${sql(seated)}, ${sql(guest.id)})`).then(() => 'issued', e => e.message)
  await save(rival, lobby(watched, rival, [rival]))
  const room = await load(watched)
  made.watching = await save(guest, { ...room, spectators: [seat(guest)] }).then(() => 'watching', e => e.message)
  process.stdout.write(`      guest extras: ${JSON.stringify({ recovery: made.recovery, watching: made.watching })}\n`)
  const history = await rows(`SELECT id, revision FROM public.rooms WHERE data->'players' @> ${json([{ id: guest.id }])}`)
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_link_guest(${sql(guest.id)}, ${sql(kept.id)}, '', ${json(history.map(r => ({ id: r.id, data: { id: r.id, _revision: r.revision } })))});`)
  assert.deepEqual(await traces(guest.id), [])
  assert.equal(await submittedBy(guest.id), 1, 'the portrait still says who submitted it')
})

await check('signing in from a game a guest handed on keeps the handoff and names the account', async () => {
  const [account, rival] = await table([newId('Account '), newId('Rival ')]), [guest] = await table([newId('Guest ')], false)
  const id = newId('IN')
  await save(guest, lobby(id, guest, [guest, rival]))
  await guest.call(`public.eights_transfer_game_host(${sql(id)}, ${sql(rival.id)}, ${(await load(id))._revision})`)
  await account.call(`public.eights_link_room_identity(${sql(id)}, ${sql(guest.token)}, ${(await load(id))._revision})`)
  const room = await load(id)
  assert.deepEqual([room.host, room.hostTransitions.map(h => [h.from, h.to])], [rival.id, [[account.id, rival.id]]])
  assert.ok(!JSON.stringify(room).includes(guest.id))
  // Only a handoff adds to the history.
  await assert.rejects(save(rival, { ...room, hostTransitions: [] }), /transfer game host/)
})

await check('merging two full histories adds them up, into a busy account or an empty one', async () => {
  const owned = async id => Object.fromEntries(await Promise.all(['combatants', 'arenas', 'groups', 'arena_playlists', 'seasons'].map(async name =>
    [name, (await rows(`SELECT count(*)::int n FROM public.${name} WHERE owner_id = ${sql(id)}`))[0].n])))
  const records = async id => ({ awards: (await rows(`SELECT count(*)::int n FROM public.awards WHERE recipient_type = 'player' AND recipient_id = ${sql(id)}`))[0].n,
    votes: (await rows(`SELECT count(*)::int n FROM public.votes WHERE voter_id = ${sql(id)}`))[0].n })
  for (const busy of [true, false]) {
    const [kept, dropped, rivalA, rivalB] = await table([newId('Kept '), newId('Dropped '), newId('Rival '), newId('Rival ')])
    if (busy) await richHistory(kept, rivalA, 'kept')
    await richHistory(dropped, rivalB, 'dropped')
    const before = [await owned(kept.id), await owned(dropped.id), await records(kept.id), await records(dropped.id)]
    await admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql(dropped.id)}, ${sql(kept.id)}, '[]');`)
    const sum = (a, b) => Object.fromEntries(Object.keys(a).map(k => [k, a[k] + b[k]]))
    assert.deepEqual([await owned(kept.id), await records(kept.id)], [sum(before[0], before[1]), sum(before[2], before[3])], busy ? 'into a busy account' : 'into an empty account')
    assert.deepEqual(await traces(dropped.id), [])
  }
})

await check('a guest linked during a bracket draft can still fill their slots', async () => {
  const [account, host] = await table([newId('Account '), newId('Host ')]), [guest] = await table([newId('Guest ')], false)
  const id = newId('IN')
  await save(host, { ...lobby(id, host, [host, guest]), mode: 'brackets', settings: { fieldSize: 4, arenaCount: 1 } })
  await host.now(id, 'start_draft')
  const slots = (await guest.view(id)).draft.mine.map(s => s.slotId)
  await guest.act(id, 'save_work', { slotId: slots[0], work: { name: 'Half written', bio: 'b' } })
  const history = await rows(`SELECT id, revision FROM public.rooms WHERE data->'players' @> ${json([{ id: guest.id }])}`)
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_link_guest(${sql(guest.id)}, ${sql(account.id)}, '', ${json(history.map(r => ({ id: r.id, data: { id: r.id, _revision: r.revision } })))});`)
  const mine = (await account.view(id)).draft.mine
  assert.deepEqual(mine.map(s => s.slotId).sort(), [...slots].sort(), 'the account holds the guest\'s slots')
  for (const slot of mine) await account.act(id, 'submit_slot', { slotId: slot.slotId, work: { name: newId('Entry '), bio: 'b' } })
  assert.deepEqual(await traces(guest.id), [])
})

await check('a rejoin link issued to a guest stops working once the guest is linked to an account', async () => {
  const [account, host] = await table([newId('Account '), newId('Host ')]), [guest] = await table([newId('Guest ')], false)
  const id = newId('IN')
  await save(host, lobby(id, host, [host, guest]))
  await guest.call(`public.eights_room_heartbeat(${sql(id)})`)
  const { token } = await host.call(`public.eights_issue_guest_recovery(${sql(host.token)}, ${sql(id)}, ${sql(guest.id)})`)
  assert.ok(token)
  const history = await rows(`SELECT id, revision FROM public.rooms WHERE data->'players' @> ${json([{ id: guest.id }])}`)
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_link_guest(${sql(guest.id)}, ${sql(account.id)}, '', ${json(history.map(r => ({ id: r.id, data: { id: r.id, _revision: r.revision } })))});`)
  const redeemed = await host.call(`public.eights_redeem_guest_recovery(${sql(id)}, ${sql(token)})`)
  assert.match(redeemed.error ?? '', /invalid or expired/)
  assert.deepEqual(await traces(guest.id), [])
})

await check('awards follow a guest to an account, by admin link and by signing in', async () => {
  const [account, second, rival] = await table(['Home', 'Home Two', 'Host'])
  const [guest, visitor] = await table(['Guest', 'Visitor'], false)
  const game = await winAs(guest, rival), room = await load(game.id)
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_link_guest(${sql(guest.id)}, ${sql(account.id)}, 'Home', ${json([{ id: game.id, data: { id: game.id, _revision: room._revision } }])});`)
  assert.deepEqual([await awards('player', account.id), await everywhere(guest.id)], [['most_wins', 'undefeated'], []])
  const [first, other] = [await winAs(visitor, rival), await winAs(visitor, rival)]
  await second.call(`public.eights_link_room_identity(${sql(first.id)}, ${sql(visitor.token)}, ${(await load(first.id))._revision})`)
  assert.deepEqual(await awards('player', second.id), ['most_wins', 'undefeated'])
  assert.deepEqual((await rows(`SELECT DISTINCT scope_id FROM public.awards WHERE recipient_id = ${sql(visitor.id)}`)).map(a => a.scope_id), [other.id], 'one game was linked, so one game moved')
})

// A published championship. `shared` enters earlier creations in place of new ones.
// `publish: false` stops at the review, for a test that publishes it at a chosen moment.
async function championship(people, shared = {}, { settings = {}, publish = true } = {}) {
  const [host] = people, id = newId('IN'), left = { ...shared }
  await save(host, { id, code: id, mode: 'brackets', phase: 'lobby', host: host.id, createdAt: 1, spectators: [], rounds: [], combatants: {}, currentRound: 0, players: people.map(p => ({ id: p.id, name: p.name })), settings: { fieldSize: 4, arenaCount: 1, ...settings } })
  await host.now(id, 'start_draft')
  for (const person of people) for (const slot of (await person.view(id)).draft.mine) {
    const work = left[slot.kind] ? { name: 'x', sourceId: left[slot.kind] } : { name: newId('Entry '), bio: 'b' }
    delete left[slot.kind]
    await person.act(id, 'submit_slot', { slotId: slot.slotId, work })
  }
  for (const action of ['approve_all', 'begin_opening', 'skip_opening']) await host.now(id, action)
  for (let i = 0; i < 3; i++) { const round = (await host.now(id, 'advance')).rounds.find(r => r.status === 'live'); await host.now(id, 'resolve', { roundId: round.id, winnerId: round.combatants[0].id }) }
  if (!publish) return { id, host }
  const { rounds } = await host.now(id, 'publish')
  return { id, host, entries: rounds.flatMap(r => r.combatants), arena: rounds[0].arena.id }
}
const reopen = ({ id }) => admin(`SELECT to_jsonb(1) FROM public.eights_admin_reopen_bracket(${sql(id)});`)

await check('reopening a championship leaves a fighter another finished game also played in The Cast', async () => {
  const [host, ana] = await table(['Reopen', 'Twice']), bracket = await championship([host, ana])
  const mine = bracket.entries.find(c => c.ownerId === host.id), theirs = bracket.entries.find(c => c.ownerId === ana.id)
  const game = await classic([host, ana], 1, [mine])
  await start(game); await settle(game, { win: 0 }); await complete(game)
  await reopen(bracket)
  assert.deepEqual([await statusOf(mine.id), await statusOf(theirs.id)], ['published', 'stashed'])
})

const playlistOf = async (owner, count, status = 'stashed') => {
  const ids = Array.from({ length: count }, () => newId('place-'))
  await asPerson(owner, `INSERT INTO public.arena_playlists (name, owner_id, owner_name, status) VALUES ('Tour', ${sql(owner.id)}, 'x', ${sql(status)})`)
  const [list] = await rows(`SELECT id FROM public.arena_playlists WHERE owner_id = ${sql(owner.id)} ORDER BY created_at DESC LIMIT 1`)
  for (const id of ids) await asPerson(owner, `INSERT INTO public.arenas (id, name, owner_id, owner_name) VALUES (${sql(id)}, 'Place', ${sql(owner.id)}, 'x')`)
  await owner.call(`public.eights_replace_playlist_slots(${sql(list.id)}::uuid, ARRAY[${ids.map(sql)}])`)
  return list.id
}
const playlistStatus = async id => (await rows(`SELECT status FROM public.arena_playlists WHERE id = ${sql(id)}::uuid`))[0].status

await check('a Playlist two championships share leaves The Cast only when the last one is reopened (#166)', async () => {
  for (const order of [['first', 'second'], ['second', 'first']]) {
    const people = await table([newId('Lister '), newId('Guest ')]), list = await playlistOf(people[0], 2)
    const settings = { arenaSource: 'playlist', playlistId: list, arenaCount: 1 }
    const brackets = { first: await championship(people, {}, { settings }) }
    assert.equal(await playlistStatus(list), 'published', 'publishing makes it public')
    brackets.second = await championship(people, {}, { settings })
    await reopen(brackets[order[0]])
    assert.equal(await playlistStatus(list), 'published', `reopening the ${order[0]} leaves it while the ${order[1]} is published`)
    await reopen(brackets[order[1]])
    assert.equal(await playlistStatus(list), 'stashed', 'no published championship is left')
    await brackets[order[1]].host.now(brackets[order[1]].id, 'publish')
    assert.equal(await playlistStatus(list), 'published', 'republishing brings it back')
    await reopen(brackets[order[1]])
    assert.equal(await playlistStatus(list), 'stashed')
  }
  // One its owner published first stays, whatever is reopened.
  const people = await table([newId('Lister '), newId('Guest ')]), list = await playlistOf(people[0], 2, 'published'), other = await playlistOf(people[0], 2)
  const bracket = await championship(people, {}, { settings: { arenaSource: 'playlist', playlistId: list, arenaCount: 1 } })
  await reopen(bracket)
  assert.deepEqual([await playlistStatus(list), await playlistStatus(other)], ['published', 'stashed'])
})

await check('a fighter already in The Cast from a Classic game or The Workshop stays when a championship that used it is reopened', async () => {
  const people = await table([newId('Classic '), newId('Rival ')]), game = await classic(people, 1)
  await start(game); await settle(game, { win: 0 }); await complete(game)
  const fighter = (await load(game.id)).combatants[people[0].id][0].id
  assert.equal(await statusOf(fighter), 'published')
  const bracket = await championship(people, { combatant: fighter })
  await reopen(bracket)
  assert.equal(await statusOf(fighter), 'published')
  await assert.rejects(reopen(bracket), /not ended/, 'a second reopening is refused')
  // One its owner published from The Workshop stays too.
  const made = newId('ws-')
  await people[0].call(`public.eights_save_workshop_combatant(${sql(made)}, 'Made Here', 'Words', '{}', '{}', true, 'published')`)
  const second = await championship(people, { combatant: made })
  await reopen(second)
  assert.equal(await statusOf(made), 'published')
})

await check('reopening at the same moment another game makes a shared arena public keeps it public', async () => {
  const [watcher] = await table(['Watcher'], false)
  const arenaStatus = async id => (await rows(`SELECT status FROM public.arenas WHERE id = ${sql(id)}`))[0].status
  // Each way another game can make the arena public. Returns the statement that does it and how to take it back.
  const others = {
    'a championship': async (people, arena) => {
      const other = await championship(people, { arena }, { publish: false })
      const { _revision } = await other.host.view(other.id)
      return { person: other.host, statement: `public.eights_bracket_act(${sql(other.id)}, 'publish', '{}', gen_random_uuid(), ${_revision})`, undo: () => reopen(other) }
    },
    'a Classic game': async (people, arena) => {
      const game = await classic(people, 1)
      await start(game)
      const room = await load(game.id)
      room.rounds[0].arena = { id: arena, name: 'Shared' }
      await save(game.host, room)
      await settle(game, { win: 0 })
      return { person: game.host, statement: `public.eights_save_room_authorized(${sql(game.id)}, ${json({ ...await load(game.id), phase: 'ended' })}, ${(await load(game.id))._revision})`, undo: null }
    },
  }
  for (const [kind, prepare] of Object.entries(others)) for (const first of ['other game', 'reopen']) {
    const label = `${kind}, ${first} first`
    const people = await table([newId('Host '), newId('Rival ')]), bracket = await championship(people), { arena } = bracket
    const { person, statement, undo } = await prepare(people, arena)
    if (first === 'other game') {
      await person.connection.send(`BEGIN; SELECT test.call(${sql(person.token)}, ${sql(statement)});`)
      const reopening = reopen(bracket).then(() => 'done', e => e.message)
      await queued(watcher, 1, () => false)
      await person.connection.send('COMMIT;')
      assert.equal(await reopening, 'done', label)
    } else {
      await admin(`BEGIN; SELECT to_jsonb(1) FROM public.eights_admin_reopen_bracket(${sql(bracket.id)});`)
      const publishing = person.call(statement).then(() => 'done', e => e.message)
      await queued(watcher, 1, () => false)
      await admin('COMMIT;')
      assert.equal(await publishing, 'done', label)
    }
    assert.equal(await arenaStatus(arena), 'published', `${label}: the other game is public, so its arena is`)
    if (undo) { await undo(); assert.equal(await arenaStatus(arena), 'stashed', `${label}: and reopening that one too takes it back`) }
  }
})

await check('publishing and reopening the same championship at once never deadlocks', async () => {
  const [watcher] = await table(['Watcher'], false)
  const people = await table([newId('Race Host '), newId('Race Rival ')]), bracket = await championship(people, {}, { publish: false })
  const { _revision } = await bracket.host.view(bracket.id)
  const holder = harness.open()
  await holder.send(`BEGIN; SELECT 1 FROM public.rooms WHERE id = ${sql(bracket.id)} FOR UPDATE;`)
  const publishing = bracket.host.call(`public.eights_bracket_act(${sql(bracket.id)}, 'publish', '{}', gen_random_uuid(), ${_revision})`).then(() => 'done', e => e.message)
  assert.ok(await queued(watcher, 1), 'publish queued behind the room lock')
  const reopening = reopen(bracket).then(() => 'done', e => e.message)
  assert.ok(await queued(watcher, 2), 'reopen queued behind publish on the room lock')
  await holder.send('COMMIT;')
  assert.deepEqual([await publishing, await reopening], ['done', 'done'])
  assert.equal((await bracket.host.view(bracket.id)).phase, 'review', 'reopen runs cleanly after publish')
})

await check('a room that only mentions a retired ID in a non-identity field keeps its revision', async () => {
  const [host, kept] = await table([newId('Text Host '), newId('Text Kept ')])
  for (const [way, registered] of [['merge', true], ['link', false]]) {
    const [retired] = await table([newId('Text Old ')], registered)
    const game = await classic([host, kept], 1)
    await start(game)
    const room = await load(game.id)
    room.combatants[host.id][0].bio = retired.id
    room.rounds[0].combatants[0].bio = retired.id
    await save(host, room)
    const before = (await rows(`SELECT revision FROM public.rooms WHERE id = ${sql(game.id)}`))[0].revision
    if (way === 'merge') await admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql(retired.id)}, ${sql(kept.id)}, '[]');`)
    else await admin(`SELECT to_jsonb(1) FROM public.eights_admin_link_guest(${sql(retired.id)}, ${sql(kept.id)}, ${sql(kept.name)}, '[]');`)
    const after = (await rows(`SELECT revision FROM public.rooms WHERE id = ${sql(game.id)}`))[0].revision
    assert.equal(after, before, `${way}: unchanged room keeps its revision`)
  }
})

await check('a game that was never played does not keep a reopened fighter in The Cast', async () => {
  for (const [name, ending] of Object.entries({ 'a cancelled draft': { cancelledAt: 2 }, 'a game closed before its first round': {} })) {
    const people = await table([newId('Drafts '), newId('Rival ')]), bracket = await championship(people)
    const mine = bracket.entries.find(c => c.ownerId === people[0].id), game = await classic(people, 1, [mine])
    await save(game.host, { ...await load(game.id), phase: 'ended', ...ending })
    assert.equal((await load(game.id)).combatants[people[0].id][0].id, mine.id, 'the roster is kept')
    await reopen(bracket)
    assert.equal(await statusOf(mine.id), 'stashed', name)
  }
})

await check('a creation two championships share leaves The Cast only when the last one is reopened', async () => {
  const people = await table(['Shared', 'Between']), first = await championship(people)
  const fighter = first.entries[0].id, { arena } = first
  const second = await championship(people, { combatant: fighter, arena })
  assert.ok(second.arena === arena && second.entries.some(c => c.id === fighter), 'both creations came back')
  const status = async () => [await statusOf(fighter), (await rows(`SELECT status FROM public.arenas WHERE id = ${sql(arena)}`))[0].status]
  const kept = ['published', 'published'], gone = ['stashed', 'stashed']
  await reopen(first)
  assert.deepEqual(await status(), kept, 'the second championship still holds them')
  await first.host.now(first.id, 'publish')
  await reopen(second)
  assert.deepEqual(await status(), kept, 'the first championship is published again')
  await second.host.now(second.id, 'publish')
  await reopen(first)
  assert.deepEqual(await status(), kept)
  await reopen(second)
  assert.deepEqual(await status(), gone, 'no published championship is left')
  await second.host.now(second.id, 'publish')
  assert.deepEqual(await status(), kept, 'publishing brings them back')
  await reopen(second)
  assert.deepEqual(await status(), gone)
})

await check('upgrading a database played on the previous schema', async () => {
  const current = harness
  harness = await startHarness({ before: '20261221000000' })
  try {
    // Two championships that share a Playlist and its arena, published on the old schema.
    const people = await table([newId('Lister '), newId('Guest ')]), list = await playlistOf(people[0], 1)
    const settings = { arenaSource: 'playlist', playlistId: list, arenaCount: 1 }
    const first = await championship(people, {}, { settings }), second = await championship(people, {}, { settings })
    // A guest who handed a game on, watched another and is part way through a draft.
    const [guest] = await table([newId('Guest ')], false), [account, host] = await table([newId('Account '), newId('Host ')])
    const handed = newId('IN'), watched = newId('IN'), drafting = newId('IN')
    await save(guest, lobby(handed, guest, [guest, host]))
    await guest.call(`public.eights_transfer_game_host(${sql(handed)}, ${sql(host.id)}, ${(await load(handed))._revision})`)
    await save(host, lobby(watched, host, [host]))
    await save(guest, { ...await load(watched), spectators: [seat(guest)] })
    await save(host, { ...lobby(drafting, host, [host, guest]), mode: 'brackets', settings: { fieldSize: 4, arenaCount: 1 } })
    await host.now(drafting, 'start_draft')
    // An account with a membership it added, to be merged.
    const [kept, dropped] = await table([newId('Kept '), newId('Dropped ')])
    const group = newId('group-'), fighter = newId('mine-')
    await asPerson(dropped, `INSERT INTO public.groups (id, name, owner_id, owner_name) VALUES (${sql(group)}, 'Crew', ${sql(dropped.id)}, 'x')`)
    await asPerson(dropped, `INSERT INTO public.combatants (id, name, owner_id, owner_name) VALUES (${sql(fighter)}, 'Mine', ${sql(dropped.id)}, 'x')`)
    await dropped.call(`public.eights_replace_combatant_groups(${sql(fighter)}, ARRAY[${sql(group)}])`)

    harness.upgrade()

    // Reopening works on what the old schema recorded.
    await reopen(first)
    assert.equal(await playlistStatus(list), 'published', 'the second championship still holds the Playlist')
    await reopen(second)
    assert.equal(await playlistStatus(list), 'stashed')
    // Games keep saving through the new entry points.
    await save(host, { ...await load(watched), settings: { rosterSize: 2 } })
    // Linking and merging reach everything the old schema stored.
    const history = await rows(`SELECT id, revision FROM public.rooms WHERE data->'players' @> ${json([{ id: guest.id }])}`)
    await admin(`SELECT to_jsonb(1) FROM public.eights_admin_link_guest(${sql(guest.id)}, ${sql(account.id)}, '', ${json(history.map(r => ({ id: r.id, data: { id: r.id, _revision: r.revision } })))});`)
    assert.deepEqual(await traces(guest.id), [])
    assert.equal((await account.view(drafting)).draft.mine.length > 0, true, 'the account holds the guest\'s draft')
    await admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql(dropped.id)}, ${sql(kept.id)}, '[]');`)
    assert.deepEqual(await traces(dropped.id), [])
  } finally {
    harness.stop()
    harness = current
  }
})

// ── The last inspected-only cases, exercised ─────────────────────────────────
// A bracket in its draft, with one person drafting beside the host.
const draftingBracket = async (host, person) => {
  const id = newId('IN')
  await save(host, { ...lobby(id, host, [host, person]), mode: 'brackets', settings: { fieldSize: 4, arenaCount: 1 } })
  await host.now(id, 'start_draft')
  const slotId = (await person.view(id)).draft.mine[0].slotId
  return { id, slotId, entry: { slotId, work: { name: newId('Entry '), bio: 'A bio' } } }
}
const copiesOf = (id, name) => rows(`SELECT submitted_by AS by, count(*)::int AS copies FROM eights_private.bracket_forms
  WHERE room_id = ${sql(id)} AND snapshot->>'name' = ${sql(name)} GROUP BY 1`)
const linkFromGame = async (account, id, guest) =>
  account.call(`public.eights_link_room_identity(${sql(id)}, ${sql(guest.token)}, ${(await load(id))._revision})`)
const adminLink = async (guest, account) => {
  const known = await rows(`SELECT id, revision FROM public.rooms WHERE data->'players' @> ${json([{ id: guest.id }])}`)
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_link_guest(${sql(guest.id)}, ${sql(account.id)}, '', ${json(known.map(r => ({ id: r.id, data: { id: r.id, _revision: r.revision } })))});`)
}
const becomeAccount = {
  'signing in from the game': { registered: false, run: (guest, account, id) => linkFromGame(account, id, guest) },
  'an admin guest link': { registered: false, run: (guest, account) => adminLink(guest, account) },
  'an account merge': { registered: true, run: (guest, account) => admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql(guest.id)}, ${sql(account.id)}, '[]');`) },
}
const refusal = promise => promise.then(() => 'done', error => error.message)

await check('a bracket entry whose reply was lost is saved once when retried after the player becomes an account', async () => {
  for (const [way, { registered, run }] of Object.entries(becomeAccount)) {
    const [host, account] = await table([newId('Host '), newId('Account ')]), [person] = await table([newId('Drafter ')], registered)
    const { id, entry } = await draftingBracket(host, person), requestId = crypto.randomUUID()
    await person.act(id, 'submit_slot', entry, { requestId })
    await run(person, account, id)
    const answer = await account.act(id, 'submit_slot', entry, { requestId })
    assert.ok(answer.draft, `${way}: the retry answers with the bracket`)
    assert.deepEqual(await copiesOf(id, entry.work.name), [{ by: account.id, copies: 1 }], `${way}: one entry, now the account's`)
    // The old session either ended or no longer speaks for this request.
    assert.match(await refusal(person.act(id, 'submit_slot', entry, { requestId })), registered || way === 'an admin guest link' ? /session has ended/ : /could not be read/, way)
    assert.equal((await account.view(id)).draft.mine.find(s => s.slotId === entry.slotId)?.status, 'submitted', `${way}: the account sees its entry`)
    if (way !== 'signing in from the game') assert.deepEqual(await traces(person.id), [], way)
  }
})

await check('signing in from a bracket while the guest submits at the same moment saves the entry once', async () => {
  const [watcher] = await table(['Watcher'])
  for (const first of ['submission', 'sign-in']) {
    const [host, account] = await table([newId('Host '), newId('Account ')]), [guest] = await table([newId('Guest ')], false)
    const { id, entry } = await draftingBracket(host, guest), requestId = crypto.randomUUID(), revision = (await load(id))._revision
    const signIn = () => account.call(`public.eights_link_room_identity(${sql(id)}, ${sql(guest.token)}, ${revision})`)
    const holder = first === 'submission' ? guest : account
    await holder.connection.send('BEGIN;')
    await (first === 'submission' ? guest.act(id, 'submit_slot', entry, { requestId }) : signIn())
    const second = refusal(first === 'submission' ? signIn() : guest.act(id, 'submit_slot', entry, { requestId }))
    assert.ok(await queued(watcher, 1), `${first} first: the other waits for the room`)
    await holder.connection.send('COMMIT;')
    const result = await second
    if (first === 'submission') {
      assert.match(result, /changed since it was loaded/, 'the sign-in sees a newer bracket and asks to reload')
      await linkFromGame(account, id, guest)
    } else assert.match(result, /Only players/, 'the guest seat has moved, so the late submission is refused')
    // The account's screen resends what it had in flight.
    await account.act(id, 'submit_slot', entry, { requestId })
    assert.deepEqual(await copiesOf(id, entry.work.name), [{ by: account.id, copies: 1 }], `${first} first`)
    assert.ok(!(await load(id)).players.some(p => p.id === guest.id), `${first} first: the seat is the account's`)
  }
})

await check('signing in from a Classic game while the guest edits a fighter loses no edit silently', async () => {
  const [watcher] = await table(['Watcher'])
  for (const write of ['an edit to a fighter in the game', 'a new fighter elsewhere']) for (const first of ['write', 'sign-in']) {
    const label = `${write}, ${first} first`
    const [host, account] = await table([newId('Host '), newId('Account ')]), [guest] = await table([newId('Guest ')], false)
    const game = await classic([host, guest], 1), fighter = (await load(game.id)).combatants[guest.id][0].id, elsewhere = newId('elsewhere-')
    const [{ v }] = await rows(`SELECT text_version v FROM public.combatants WHERE id = ${sql(fighter)}`)
    const statement = write.startsWith('an edit')
      ? `WITH w AS (UPDATE public.combatants SET bio = 'Edited', updated_at = now() WHERE id = ${sql(fighter)} AND text_version = ${v} RETURNING id) SELECT to_jsonb(count(*)) FROM w;`
      : `WITH w AS (INSERT INTO public.combatants (id, name, owner_id, owner_name) VALUES (${sql(elsewhere)}, 'Elsewhere', ${sql(guest.id)}, 'x') RETURNING id) SELECT to_jsonb(count(*)) FROM w;`
    const asGuest = `SET LOCAL ROLE anon; SELECT set_config('request.headers', ${sql(JSON.stringify({ 'x-eights-session': guest.token }))}, true);`
    const revision = (await load(game.id))._revision
    const signIn = () => account.call(`public.eights_link_room_identity(${sql(game.id)}, ${sql(guest.token)}, ${revision})`)
    let saved
    if (first === 'write') {
      await guest.connection.send(`BEGIN; ${asGuest}`)
      ;[saved] = await guest.connection.rows(statement)
      const linking = refusal(signIn())
      const waited = await queued(watcher, 1)
      await guest.connection.send('COMMIT;')
      assert.equal(await linking, 'done', label)
      if (write.startsWith('an edit')) assert.ok(waited, `${label}: the sign-in waits for the edit`)
    } else {
      await account.connection.send('BEGIN;')
      await signIn()
      await guest.connection.send(`BEGIN; ${asGuest}`)
      const writing = guest.connection.rows(statement)
      if (write.startsWith('an edit')) assert.ok(await queued(watcher, 1), `${label}: the edit waits for the sign-in`)
      await account.connection.send('COMMIT;')
      ;[saved] = await writing
      await guest.connection.send('COMMIT;')
    }
    const [now] = await rows(`SELECT owner_id, bio FROM public.combatants WHERE id = ${sql(fighter)}`)
    assert.equal(now.owner_id, account.id, `${label}: the fighter from the game is the account's`)
    if (write.startsWith('an edit')) {
      // A refused edit returns no row, which the browser reports as not saved (updateGlobalCombatant).
      assert.deepEqual([saved, now.bio], first === 'write' ? [1, 'Edited'] : [0, 'A bio'], label)
    } else {
      assert.equal(saved, 1, label)
      assert.deepEqual(await rows(`SELECT owner_id FROM public.combatants WHERE id = ${sql(elsewhere)}`), [{ owner_id: guest.id }], `${label}: a fighter from no game stays the guest's`)
    }
  }
})

await check('a player removed from a bracket stays removed through a merge, a guest link or signing in', async () => {
  for (const [way, { registered, run }] of Object.entries(becomeAccount)) {
    const [host, account] = await table([newId('Host '), newId('Account ')]), [person] = await table([newId('Removed ')], registered)
    const { id, entry } = await draftingBracket(host, person)
    await person.act(id, 'save_work', { slotId: entry.slotId, work: entry.work })
    await host.now(id, 'remove_player', { playerId: person.id })
    await run(person, account, id)
    const room = await load(id)
    assert.deepEqual(room.players.filter(p => [person.id, account.id].includes(p.id)).map(p => [p.id, p.left]), [[account.id, true]], `${way}: one seat, still removed`)
    assert.match(await refusal(account.act(id, 'submit_slot', entry)), /Only players/, `${way}: a removed seat cannot draft`)
    assert.deepEqual((await account.view(id)).draft?.mine ?? [], [], `${way}: no slot is held for them`)
    if (way !== 'signing in from the game') assert.deepEqual(await traces(person.id), [], way)
  }
})

await check('two games that resolve rounds with the same fighters at the same moment both count', async () => {
  const [a, b, watcher] = await table(['Ann', 'Ben', 'Watcher'])
  const f = newId('shared-f'), g = newId('shared-g')
  await asPerson(a, `INSERT INTO public.combatants (id, name, owner_id, owner_name) VALUES (${sql(f)}, 'Shared F', ${sql(a.id)}, 'Ann')`)
  await asPerson(b, `INSERT INTO public.combatants (id, name, owner_id, owner_name) VALUES (${sql(g)}, 'Shared G', ${sql(b.id)}, 'Ben')`)
  // Each game seats both shared fighters, in opposite orders, so a lock taken per seat would deadlock.
  const game = async (host, people) => {
    const made = await classic(people, 1), room = await load(made.id)
    room.combatants[a.id][0] = { ...room.combatants[a.id][0], id: f, name: 'Shared F' }
    room.combatants[b.id][0] = { ...room.combatants[b.id][0], id: g, name: 'Shared G' }
    await save(host, room)
    await start(made)
    return made
  }
  const first = await game(a, [a, b]), second = await game(b, [b, a])
  const record = async () => (await rows(`SELECT id, wins, losses, status FROM public.combatants WHERE id IN (${sql(f)}, ${sql(g)}) ORDER BY id`))
    .map(({ wins, losses, status }) => [wins, losses, status])
  // First game: F beats G. Second game, at the same moment: G beats F.
  await a.connection.send('BEGIN;')
  await settle(first, { win: 0 })
  const racing = settle(second, { win: 0 })
  assert.ok(await queued(watcher, 1), 'the second result waits for the first')
  await a.connection.send('COMMIT;')
  await racing
  assert.deepEqual(await record(), [[1, 1, 'published'], [1, 1, 'published']], 'each fighter has one win and one loss and is published on final round')
  // Undo one while the other game ends and publishes both.
  await a.connection.send('BEGIN;')
  await undo(first)
  const ending = (async () => { await complete(second); await publish(second) })()
  assert.ok(await queued(watcher, 1), 'the ending waits for the undo')
  await a.connection.send('COMMIT;')
  await ending
  assert.deepEqual(await record(), [[0, 1, 'published'], [1, 0, 'published']], 'only the second game counts, and both are in The Cast')
  await publish(second)
  assert.deepEqual(await record(), [[0, 1, 'published'], [1, 0, 'published']], 'publishing again changes nothing')
})

await check('a delegated writer holds the reveal until it expires or is released, and follows the player', async () => {
  for (const [way, { registered, run }] of Object.entries(becomeAccount)) {
    const [host, kept] = await table([newId('Reveal Host '), newId('Writer Account ')]), [player] = await table([newId('Writer ')], registered)
    const game = await classic([host, player], 2)
    await start(game)
    await settle(game, { win: 1 })
    const round = (await load(game.id)).rounds.at(-1), mine = round.combatants[1].id
    const writers = (person, editor, fighter) => person.call(`public.eights_round_writers(${sql(game.id)}, ${sql(round.id)}, ${editor ? `${sql(editor)}::uuid` : 'NULL'}, ${fighter ? sql(fighter) : 'NULL'})`)
    const editor = crypto.randomUUID()
    assert.deepEqual(await writers(player, editor, mine), [player.id], `${way}: the owner is writing`)
    assert.equal(await refusal(writers(host, crypto.randomUUID(), mine)), 'done', `${way}: the host may write too`)
    assert.match(await refusal(start(game)), /still editing/, `${way}: the next round waits for the writers`)
    // The player becomes an account while they still hold the writer.
    await run(player, kept, game.id)
    game.people = [host, kept]
    if (way !== 'signing in from the game') assert.deepEqual(await traces(player.id), [], `${way}: nothing keeps the retired writer`)
    assert.deepEqual((await writers(kept)).sort(), [host.id, kept.id].sort(), `${way}: the writer follows the account`)
    // Releasing from the same screen frees it, and the host's own hold runs out.
    await writers(kept, editor)
    assert.deepEqual(await writers(kept), [host.id], `${way}: the released writer is gone`)
    await admin(`UPDATE eights_private.round_writers SET expires_at = now() - interval '1 second' WHERE room_id = ${sql(game.id)} RETURNING 'true'::jsonb;`)
    assert.deepEqual(await writers(kept), [], `${way}: an expired writer no longer counts`)
    await start(game)
    assert.deepEqual(await rows(`SELECT actor FROM eights_private.round_writers WHERE room_id = ${sql(game.id)}`), [], `${way}: the reveal clears every writer`)
    assert.match(await refusal(writers(kept, editor, mine)), /no longer editable/, `${way}: a screen left on the old round cannot hold the new one`)
  }
})

await check('JavaScript and SQL agree on every shared round-result case', async () => {
  const cases = JSON.parse(readFileSync(new URL('../src/roundResultCases.json', import.meta.url), 'utf8'))
  for (const tc of cases) {
    const js = roundResultFor(tc.round, tc.combatantId)
    const roundSql = tc.round === null ? 'NULL::jsonb' : json(tc.round)
    const idSql = tc.combatantId === null ? 'NULL::text' : sql(tc.combatantId)
    const [db] = await admin(`SELECT coalesce(to_jsonb(eights_private.round_result(${roundSql}, ${idSql})), 'null'::jsonb);`)
    assert.equal(js, tc.expected, `JS mismatch for "${tc.name}"`)
    assert.equal(db, tc.expected, `SQL mismatch for "${tc.name}"`)
    assert.equal(js, db, `JS/SQL divergence for "${tc.name}"`)
  }
})

// Every player-ID column in public and eights_private must either be moved during
// an account merge or listed below with a reason it is not moved.
// Adding a new entry here also requires seeding it in richHistory so traces() verifies it moves.
const MERGED_PLAYER_ID_COLUMNS = {
  'public.combatants.owner_id': 'eights_admin_merge_users',
  'public.arenas.owner_id': 'eights_admin_merge_users',
  'public.groups.owner_id': 'eights_admin_merge_users',
  'public.arena_playlists.owner_id': 'eights_admin_merge_users',
  'public.seasons.owner_id': 'eights_admin_merge_users',
  'public.leagues.owner_id': 'eights_admin_merge_users',
  'public.awards.recipient_id': 'eights_private.move_player_records (when recipient_type = player)',
  'public.votes.voter_id': 'eights_private.move_player_records',
  'public.arena_reactions.user_id': 'eights_private.move_player_records',
  'public.room_invitations.invitee_id': 'eights_private.move_player_records',
  'public.room_invitations.invited_by': 'eights_private.move_player_records',
  'public.combatant_groups.added_by': 'eights_private.move_player_records',
  'eights_private.round_writers.actor': 'eights_private.move_player_records',
  'eights_private.bracket_forms.submitted_by': 'eights_private.relink_all_brackets',
  'eights_private.bracket_slots.assignee': 'eights_private.relink_all_brackets',
  'eights_private.bracket_slots.submitted_by': 'eights_private.relink_all_brackets',
  'eights_private.bracket_work.author': 'eights_private.relink_all_brackets',
  'eights_private.bracket_requests.actor': 'eights_private.relink_all_brackets',
}
const PLAYER_ID_COLUMN_EXCEPTIONS = {
  'public.users.id': 'retired account row is deleted by eights_admin_merge_users',
  'eights_private.identities.id': 'retired identity row is deleted by eights_admin_merge_users',
  'eights_private.sessions.identity_id': 'ON DELETE CASCADE from eights_private.identities(id)',
  'eights_private.guest_recovery.identity_id': 'ON DELETE CASCADE from eights_private.identities(id)',
  'eights_private.host_assists.identity_id': 'ON DELETE CASCADE from eights_private.identities(id)',
  'eights_private.room_presence.identity_id': 'ON DELETE CASCADE from eights_private.identities(id)',
  'public.combatant_portraits.submitted_by': 'historical record of who submitted the portrait image',
  'eights_private.portrait_saves.actor_id': 'idempotency log of who started a portrait save',
  'public.combatants.inducted_by': 'stores display username (actor_name), not a player ID',
  'public.combatants.removed_by': 'stores display username (actor_name), not a player ID',
  'public.votes.nominee_id': 'current ballot RPCs only nominate combatants, rounds, or arenas',
}
const NON_PLAYER_ID_COLUMNS = {
  'eights_private.bracket_forms.room_id': 'room reference',
  'eights_private.bracket_requests.request_id': 'client request idempotency key',
  'eights_private.bracket_requests.room_id': 'room reference',
  'eights_private.bracket_rounds.advance_id': 'advancing combatant reference',
  'eights_private.bracket_rounds.arena_id': 'arena reference',
  'eights_private.bracket_rounds.room_id': 'room reference',
  'eights_private.bracket_slots.entity_id': 'combatant or arena reference',
  'eights_private.bracket_slots.room_id': 'room reference',
  'eights_private.bracket_work.slot_id': 'bracket slot reference',
  'eights_private.brackets.room_id': 'room reference',
  'eights_private.game_mvp_records.award_id': 'award reference',
  'eights_private.game_mvp_records.combatant_id': 'combatant reference',
  'eights_private.game_mvp_records.room_id': 'room reference',
  'eights_private.guest_recovery.room_id': 'room reference',
  'eights_private.host_assists.room_id': 'room reference',
  'eights_private.host_watch.room_id': 'room reference',
  'eights_private.portrait_drawings.combatant_id': 'combatant reference',
  'eights_private.portrait_saves.combatant_id': 'combatant reference',
  'eights_private.portrait_saves.request_id': 'client request idempotency key',
  'eights_private.room_presence.room_id': 'room reference',
  'eights_private.round_writers.room_id': 'room reference',
  'eights_private.round_writers.round_id': 'round reference',
  'eights_private.sessions.recovery_room_id': 'room reference',
  'eights_private.withheld_creations.room_id': 'room reference',
  'public.arena_playlist_slots.arena_id': 'arena reference',
  'public.arena_playlist_slots.playlist_id': 'playlist reference',
  'public.arena_reactions.arena_id': 'arena reference',
  'public.arenas.parent_id': 'parent arena reference',
  'public.arenas.root_id': 'root arena reference',
  'public.awards.ballot_room_id': 'room reference',
  'public.awards.scope_id': 'season, series, or room scope reference',
  'public.combatant_groups.combatant_id': 'combatant reference',
  'public.combatant_groups.group_id': 'group reference',
  'public.combatant_portraits.combatant_id': 'combatant reference',
  'public.room_invitations.room_id': 'room reference',
  'public.seasons.league_id': 'league reference',
  'public.users.favorite_combatant_id': 'combatant reference',
  'public.votes.award_id': 'award reference',
}
const PLAYER_ID_COLUMN_PATTERN =
  '(_id|_ids|_by)$|(^|_)(actor|author|assignee|owner|player|user|host|voter|invitee|recipient|assistant|creator|member|nominee|writer|sender)$'

const findPlayerIdColumns = async (run = admin) => {
  return run(`
    SELECT to_jsonb(col) FROM (
      SELECT DISTINCT c.table_schema || '.' || c.table_name || '.' || c.column_name AS col
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema IN ('public', 'eights_private')
        AND c.data_type IN ('text', 'character varying', 'uuid', 'ARRAY', 'jsonb')
        AND (
          c.column_name ~ ${sql(PLAYER_ID_COLUMN_PATTERN)}
          OR (c.table_schema = 'public' AND c.table_name = 'users' AND c.column_name = 'id')
          OR (c.table_schema = 'eights_private' AND c.table_name = 'identities' AND c.column_name = 'id')
        )
      UNION
      SELECT DISTINCT n.nspname || '.' || cl.relname || '.' || a.attname AS col
      FROM pg_constraint con
      JOIN pg_class cl ON cl.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = cl.relnamespace
      JOIN pg_class ref_cl ON ref_cl.oid = con.confrelid
      JOIN pg_namespace ref_n ON ref_n.oid = ref_cl.relnamespace
      JOIN unnest(con.conkey) AS k(attnum) ON true
      JOIN pg_attribute a ON a.attrelid = cl.oid AND a.attnum = k.attnum
      WHERE con.contype = 'f'
        AND n.nspname IN ('public', 'eights_private')
        AND ref_n.nspname || '.' || ref_cl.relname IN ('public.users', 'eights_private.identities')
      ORDER BY 1
    ) q;
  `)
}

const unhandledPlayerIdColumns = columns =>
  columns.filter(col =>
    !Object.hasOwn(MERGED_PLAYER_ID_COLUMNS, col)
    && !Object.hasOwn(PLAYER_ID_COLUMN_EXCEPTIONS, col)
    && !Object.hasOwn(NON_PLAYER_ID_COLUMNS, col))

await check('every player-ID column in public and eights_private is merged or has a documented exception', async () => {
  const discovered = await findPlayerIdColumns()
  const unhandled = unhandledPlayerIdColumns(discovered)
  assert.deepEqual(unhandled, [], `Unhandled player-ID column(s): ${unhandled.join(', ')}`)
  const discoveredSet = new Set(discovered)
  const stale = [
    ...Object.keys(MERGED_PLAYER_ID_COLUMNS),
    ...Object.keys(PLAYER_ID_COLUMN_EXCEPTIONS),
    ...Object.keys(NON_PLAYER_ID_COLUMNS),
  ].filter(col => !discoveredSet.has(col))
  assert.deepEqual(stale, [], `Stale player-ID registry entries: ${stale.join(', ')}`)
  for (const [col, reason] of [...Object.entries(PLAYER_ID_COLUMN_EXCEPTIONS), ...Object.entries(NON_PLAYER_ID_COLUMNS)]) {
    assert.ok(typeof reason === 'string' && reason.trim().length > 0, `Entry missing reason: ${col}`)
  }
  // Prove that adding new unhandled player-ID columns fails the check.
  const probe = harness.open()
  await probe.send('BEGIN;')
  try {
    await probe.send('CREATE TABLE eights_private._merge_probe (guest_id text, approved_by text);')
    const withProbe = await findPlayerIdColumns(q => probe.rows(q))
    const unhandledProbe = unhandledPlayerIdColumns(withProbe)
    assert.ok(unhandledProbe.includes('eights_private._merge_probe.guest_id'), 'guest_id probe column must be detected as unhandled')
    assert.ok(unhandledProbe.includes('eights_private._merge_probe.approved_by'), 'approved_by probe column must be detected as unhandled')
  } finally {
    await probe.send('ROLLBACK;')
  }
})

await check('Classic publishing runs solely from the publish_completed_game trigger', async () => {
  const [host, guest] = await table(['Pub Host', 'Pub Guest'])
  const arenaId = newId('pub-arena-')
  await asPerson(host, `INSERT INTO public.arenas (id, name, owner_id, owner_name, status) VALUES (${sql(arenaId)}, 'Pub Arena', ${sql(host.id)}, 'Pub Host', 'stashed')`)
  const [playlistId] = await admin(`INSERT INTO public.arena_playlists (name, owner_id, owner_name, status) VALUES ('Pub List', ${sql(host.id)}, 'Pub Host', 'stashed') RETURNING to_jsonb(id::text);`)
  const game = await classic([host, guest], 2, [], { settings: { rosterSize: 2, arenaMode: 'playlist', arenaConfig: { playlistId } } })
  const statsOf = async id => (await rows(`SELECT wins, losses, draws, status FROM public.combatants WHERE id = ${sql(id)}`))[0]
  // Round 1 of 2: win + evolution on Pub Arena stays stashed.
  await start(game)
  const room1 = await load(game.id)
  room1.rounds[0].arena = { id: arenaId, name: 'Pub Arena' }
  await save(host, room1)
  const evolved = await settle(game, { win: 0, evolve: true })
  const afterR1 = [...game.tally.flat().map(f => f.id), evolved.id]
  assert.deepEqual(new Set(await Promise.all(afterR1.map(statusOf))), new Set(['stashed']))
  assert.equal((await rows(`SELECT status FROM public.arenas WHERE id = ${sql(arenaId)}`))[0].status, 'stashed')
  assert.equal((await rows(`SELECT status FROM public.arena_playlists WHERE id = ${sql(playlistId)}`))[0].status, 'stashed')
  // Round 2 of 2: merge publishes immediately while still in phase = 'battle'.
  await start(game)
  const merged = await settle(game, { merge: [0, 1] })
  const fighters = [...new Set([...game.tally.flat().map(f => f.id), evolved.id, merged.id])]
  assert.equal((await load(game.id)).phase, 'battle')
  assert.deepEqual(new Set(await Promise.all(fighters.map(statusOf))), new Set(['published']))
  assert.equal((await rows(`SELECT status FROM public.arenas WHERE id = ${sql(arenaId)}`))[0].status, 'published')
  assert.equal((await rows(`SELECT status FROM public.arena_playlists WHERE id = ${sql(playlistId)}`))[0].status, 'published')
  const r2f0 = game.tally[1][0].id, r2f1 = game.tally[1][1].id
  assert.deepEqual(await statsOf(r2f0), { wins: 1, losses: 0, draws: 0, status: 'published' })
  assert.deepEqual(await statsOf(r2f1), { wins: 1, losses: 0, draws: 0, status: 'published' })
  // Undo + fix + republish Round 2 without closing the room.
  await undo(game)
  assert.equal(await statusOf(merged.id), 'stashed')
  assert.deepEqual(await statsOf(r2f0), { wins: 0, losses: 0, draws: 0, status: 'published' })
  assert.deepEqual(await statsOf(r2f1), { wins: 0, losses: 0, draws: 0, status: 'published' })
  await start(game)
  const fixedForm = await settle(game, { win: 1, evolve: true })
  assert.equal(await statusOf(merged.id), 'stashed')
  assert.equal(await statusOf(fixedForm.id), 'published')
  assert.deepEqual(await statsOf(r2f0), { wins: 0, losses: 1, draws: 0, status: 'published' })
  assert.deepEqual(await statsOf(r2f1), { wins: 1, losses: 0, draws: 0, status: 'published' })
  // Acting Super Host resolves the final round of an unclosed game -> publishes immediately.
  const [silentHost, helper] = await table(['Silent Host', 'Super Helper'])
  await admin(`UPDATE public.users SET is_super_host = true WHERE id = ${sql(helper.id)} RETURNING 'true'::jsonb;`)
  const assisted = await classic([silentHost, helper], 1)
  await start(assisted)
  await admin(`UPDATE eights_private.host_watch SET since = now() - interval '5 minutes' WHERE room_id = ${sql(assisted.id)} RETURNING 'true'::jsonb;`)
  await admin(`DELETE FROM eights_private.room_presence WHERE room_id = ${sql(assisted.id)} RETURNING 'true'::jsonb;`)
  await helper.call(`public.eights_room_heartbeat(${sql(assisted.id)})`)
  const claim = await helper.call(`public.eights_claim_host_assistance(${sql(assisted.id)})`)
  assert.equal(claim.acting_host_id, helper.id)
  const aRoom = await load(assisted.id)
  const aRound = { ...aRoom.rounds[0], winner: aRoom.rounds[0].combatants[0], resolvedAt: 1, picks: { [helper.id]: aRoom.rounds[0].combatants[0].id } }
  const aNext = { ...aRoom, rounds: [aRound], combatants: applyWinner(aRoom, aRound, aRound.winner.id), phase: 'battle' }
  await save(helper, aNext)
  assert.equal((await load(assisted.id)).phase, 'battle')
  assert.deepEqual(new Set(await Promise.all(aRound.combatants.map(c => statusOf(c.id)))), new Set(['published']))
  // Admin "End game" updates public.rooms directly as service_role (no eights_private schema grant).
  // Match hosted Supabase where service_role has BYPASSRLS (reset immediately afterwards).
  // Test both phase = 'voting' (guard_round_picks is SECURITY DEFINER) and phase = 'battle'.
  const adminBattle = await classic([host, guest], 2)
  await start(adminBattle)
  await settle(adminBattle, { win: 0 })
  const adminVoting = await classic([host, guest], 2)
  await start(adminVoting)
  const adminBattleEnded = { ...(await load(adminBattle.id)), phase: 'ended', endedEarly: true, endedByAdmin: true }
  const adminVotingEnded = { ...(await load(adminVoting.id)), phase: 'ended', endedEarly: true, endedByAdmin: true }
  await admin(`ALTER ROLE service_role BYPASSRLS;`)
  try {
    await admin(`DO $do$ BEGIN SET LOCAL ROLE service_role; UPDATE public.rooms SET data = ${json(adminBattleEnded)}, updated_at = now() WHERE id = ${sql(adminBattle.id)}; UPDATE public.rooms SET data = ${json(adminVotingEnded)}, updated_at = now() WHERE id = ${sql(adminVoting.id)}; END $do$;`)
  } finally {
    await admin(`ALTER ROLE service_role NOBYPASSRLS;`)
  }
  assert.equal((await load(adminBattle.id)).phase, 'ended')
  assert.deepEqual(new Set(await Promise.all((await load(adminBattle.id)).combatants[host.id].map(c => statusOf(c.id)))), new Set(['stashed']))
  assert.equal((await load(adminVoting.id)).phase, 'ended')
  assert.deepEqual(new Set(await Promise.all((await load(adminVoting.id)).combatants[host.id].map(c => statusOf(c.id)))), new Set(['stashed']))
  // Pre-upgrade already-complete game still in battle with stashed creations publishes when closed to ended.
  const preUpgrade = await classic([host, guest], 1)
  await start(preUpgrade)
  await settle(preUpgrade, { win: 0 })
  const preIds = preUpgrade.tally[0].map(f => f.id)
  await admin(`UPDATE public.combatants SET status = 'stashed' WHERE id IN (${preIds.map(sql).join(',')}) RETURNING 'true'::jsonb;`)
  assert.deepEqual(new Set(await Promise.all(preIds.map(statusOf))), new Set(['stashed']))
  await complete(preUpgrade)
  assert.deepEqual(new Set(await Promise.all(preIds.map(statusOf))), new Set(['published']))
})

await check('a Classic game rejects duplicate combatant IDs across players and deduplicates round stats (#169)', async () => {
  const [host, guest] = await table([newId('DupHost '), newId('DupGuest ')])
  const makeFighter = async (owner, id, name, status = 'stashed') => {
    await asPerson(owner, `INSERT INTO public.combatants (id, name, bio, owner_id, owner_name, status) VALUES (${sql(id)}, ${sql(name)}, 'b', ${sql(owner.id)}, ${sql(owner.name)}, ${sql(status)})`)
    return { id, name, bio: 'b', ownerId: owner.id, ownerName: owner.name, wins: 0, losses: 0, draws: 0, battles: [] }
  }
  const shared = await makeFighter(host, newId('dup-shared-'), 'Shared', 'published')
  const hostOther = await makeFighter(host, newId('dup-host-'), 'HostTwo')
  const guestOther = await makeFighter(guest, newId('dup-guest-'), 'GuestTwo')
  const guestSwap = await makeFighter(guest, newId('dup-swap-'), 'GuestSwap')
  const roomId = newId('DUP')
  const players = [{ id: host.id, name: host.name }, { id: guest.id, name: guest.name }]
  await save(host, { id: roomId, code: roomId, host: host.id, seriesOwnerId: host.id, phase: 'draft', players, combatants: {}, rounds: [], currentRound: 0, createdAt: 1, settings: { rosterSize: 2 } })
  // Host locks in with [shared, hostOther].
  await save(host, { ...await load(roomId), combatants: { [host.id]: [shared, hostOther] } })
  // Guest tries to lock in with the same published combatant ID -> rejected.
  const guestDup = { ...shared, ownerId: guest.id, ownerName: guest.name }
  await assert.rejects(
    save(guest, { ...await load(roomId), combatants: { [host.id]: [shared, hostOther], [guest.id]: [guestDup, guestOther] } }),
    /already in this game/,
  )
  // Self-duplicate in a single roster -> rejected.
  const selfRoomId = newId('SELF')
  await save(host, { id: selfRoomId, code: selfRoomId, host: host.id, seriesOwnerId: host.id, phase: 'draft', players, combatants: {}, rounds: [], currentRound: 0, createdAt: 1, settings: { rosterSize: 2 } })
  await assert.rejects(
    save(host, { ...await load(selfRoomId), combatants: { [host.id]: [hostOther, { ...hostOther }] } }),
    /already in this game/,
  )
  // Guest swaps to a unique combatant and locks in -> succeeds and enters battle.
  await save(guest, { ...await load(roomId), phase: 'battle', combatants: { [host.id]: [shared, hostOther], [guest.id]: [guestSwap, guestOther] } })
  assert.equal((await load(roomId)).phase, 'battle')
  // Round duplicate check -> rejected.
  const battleRoom = await load(roomId)
  await assert.rejects(
    save(host, { ...battleRoom, phase: 'voting', currentRound: 1, rounds: [{ id: newId('round'), number: 1, combatants: [shared, { ...shared }], picks: {}, winner: null }] }),
    /twice in the same round/,
  )
  // Backstop check on eights_private.apply_round_stats for legacy duplicate rounds.
  const statsOf = async id => (await rows(`SELECT wins, losses, draws, reactions_heart FROM public.combatants WHERE id = ${sql(id)}`))[0]
  const dupWinRound = { id: newId('lw'), combatants: [shared, { ...shared, ownerId: guest.id }], winner: shared, playerReactions: { [host.id]: { [shared.id]: 'heart' } } }
  await admin(`SELECT to_jsonb(1) FROM eights_private.apply_round_stats(${json(dupWinRound)}, 1);`)
  assert.deepEqual(await statsOf(shared.id), { wins: 1, losses: 0, draws: 0, reactions_heart: 1 })
  await admin(`SELECT to_jsonb(1) FROM eights_private.apply_round_stats(${json(dupWinRound)}, -1);`)
  assert.deepEqual(await statsOf(shared.id), { wins: 0, losses: 0, draws: 0, reactions_heart: 0 })
  const dupLossRound = { id: newId('ll'), combatants: [shared, { ...shared, ownerId: guest.id }, guestSwap], winner: guestSwap }
  await admin(`SELECT to_jsonb(1) FROM eights_private.apply_round_stats(${json(dupLossRound)}, 1);`)
  assert.deepEqual(await statsOf(shared.id), { wins: 0, losses: 1, draws: 0, reactions_heart: 0 })
  await admin(`SELECT to_jsonb(1) FROM eights_private.apply_round_stats(${json(dupLossRound)}, -1);`)
  const dupDrawRound = { id: newId('ld'), combatants: [shared, { ...shared, ownerId: guest.id }], draw: true }
  await admin(`SELECT to_jsonb(1) FROM eights_private.apply_round_stats(${json(dupDrawRound)}, 1);`)
  assert.deepEqual(await statsOf(shared.id), { wins: 0, losses: 0, draws: 1, reactions_heart: 0 })
  await admin(`SELECT to_jsonb(1) FROM eights_private.apply_round_stats(${json(dupDrawRound)}, -1);`)
  // Legacy room non-wedging check: a pre-existing room with duplicate IDs can still resolve,
  // start another round with the pre-existing duplicate, undo/replay it, accept a 3rd player's
  // valid roster, remove an uninvolved player, and let a Super Host resolve a round.
  const [third, helper] = await table([newId('Third '), newId('DupHelper ')])
  await admin(`UPDATE public.users SET is_super_host = true WHERE id = ${sql(helper.id)} RETURNING 'true'::jsonb;`)
  const thirdA = await makeFighter(third, newId('dup-t1-'), 'ThirdOne')
  const thirdB = await makeFighter(third, newId('dup-t2-'), 'ThirdTwo')
  const helperA = await makeFighter(helper, newId('dup-h1-'), 'HelperOne')
  const helperB = await makeFighter(helper, newId('dup-h2-'), 'HelperTwo')

  // Returning champion reservation: host cannot draft guest's active prevWinner,
  // but can once guest is removed from players.
  const champRoomId = newId('CHAMP')
  const guestChamp = await makeFighter(guest, newId('dup-champ-'), 'GuestChamp', 'published')
  await save(host, { id: champRoomId, code: champRoomId, host: host.id, seriesOwnerId: host.id, phase: 'draft', players, combatants: {}, rounds: [], currentRound: 0, createdAt: 1, settings: { rosterSize: 2 }, prevWinners: { [guest.id]: [{ id: guestChamp.id, name: guestChamp.name, bio: 'b' }] } })
  await assert.rejects(
    save(host, { ...await load(champRoomId), combatants: { [host.id]: [{ ...guestChamp, ownerId: host.id, ownerName: host.name }, hostOther] } }),
    /returning champion/,
  )
  await save(host, { ...await load(champRoomId), players: [{ id: host.id, name: host.name }], combatants: { [host.id]: [{ ...guestChamp, ownerId: host.id, ownerName: host.name }, hostOther] } })
  assert.equal((await load(champRoomId)).combatants[host.id][0].id, guestChamp.id)

  // Legacy draft: 3rd player can lock in a valid roster and an uninvolved player can be removed,
  // while adding a 3rd copy of the duplicate ID is rejected.
  const legacyDraftId = newId('LEGD')
  const draftPlayers = [...players, { id: third.id, name: third.name }, { id: helper.id, name: helper.name }]
  const legacyDraftData = { id: legacyDraftId, code: legacyDraftId, host: host.id, seriesOwnerId: host.id, phase: 'draft', players: draftPlayers, combatants: { [host.id]: [shared, hostOther], [guest.id]: [guestDup, guestOther] }, rounds: [], currentRound: 0, createdAt: 1, settings: { rosterSize: 2 }, _revision: 0 }
  await admin(`ALTER TABLE public.rooms DISABLE TRIGGER guard_classic_combatants;`)
  try {
    await admin(`INSERT INTO public.rooms (id, data, revision, updated_at) VALUES (${sql(legacyDraftId)}, ${json(legacyDraftData)}, 0, now()) RETURNING 'true'::jsonb;`)
  } finally {
    await admin(`ALTER TABLE public.rooms ENABLE TRIGGER guard_classic_combatants;`)
  }
  await assert.rejects(
    save(third, { ...await load(legacyDraftId), combatants: { ...(await load(legacyDraftId)).combatants, [third.id]: [{ ...shared, ownerId: third.id, ownerName: third.name }, thirdB] } }),
    /already in this game/,
  )
  await save(third, { ...await load(legacyDraftId), combatants: { ...(await load(legacyDraftId)).combatants, [third.id]: [thirdA, thirdB] } })
  const afterThird = await load(legacyDraftId)
  await save(host, { ...afterThird, players: [...players, { id: third.id, name: third.name }] })
  assert.equal((await load(legacyDraftId)).players.length, 3)

  // Legacy active game: resolve round 1 via Super Host, start round 2 with [shared, shared], undo and replay it.
  const legacyId = newId('LEG')
  const legacyRound = { id: newId('lr'), number: 1, combatants: [shared, { ...shared, ownerId: guest.id }, helperA], picks: {}, winner: null }
  const legacyPlayers = [...players, { id: helper.id, name: helper.name }]
  const legacyData = { id: legacyId, code: legacyId, host: host.id, seriesOwnerId: host.id, phase: 'voting', players: legacyPlayers, combatants: { [host.id]: [shared, hostOther], [guest.id]: [guestDup, guestOther], [helper.id]: [helperA, helperB] }, rounds: [legacyRound], currentRound: 1, createdAt: 1, settings: { rosterSize: 2 }, _revision: 0 }
  await admin(`ALTER TABLE public.rooms DISABLE TRIGGER guard_classic_combatants;`)
  try {
    await admin(`INSERT INTO public.rooms (id, data, revision, updated_at) VALUES (${sql(legacyId)}, ${json(legacyData)}, 0, now()) RETURNING 'true'::jsonb;`)
  } finally {
    await admin(`ALTER TABLE public.rooms ENABLE TRIGGER guard_classic_combatants;`)
  }
  await admin(`UPDATE eights_private.host_watch SET since = now() - interval '5 minutes' WHERE room_id = ${sql(legacyId)} RETURNING 'true'::jsonb;`)
  await admin(`DELETE FROM eights_private.room_presence WHERE room_id = ${sql(legacyId)} RETURNING 'true'::jsonb;`)
  await helper.call(`public.eights_room_heartbeat(${sql(legacyId)})`)
  const legClaim = await helper.call(`public.eights_claim_host_assistance(${sql(legacyId)})`)
  assert.equal(legClaim.acting_host_id, helper.id)
  const loadedLegacy = await load(legacyId)
  const resolvedR1 = { ...legacyRound, winner: shared, resolvedAt: 1, picks: { [helper.id]: shared.id } }
  await save(helper, { ...loadedLegacy, phase: 'battle', rounds: [resolvedR1], combatants: applyWinner(loadedLegacy, resolvedR1, shared.id) })
  assert.equal((await load(legacyId)).phase, 'battle')
  // Start round 2 repeating the pre-existing duplicate ID, undo it, and start it again.
  const legR2 = { id: newId('lr2'), number: 2, combatants: [shared, { ...shared, ownerId: guest.id }], picks: {}, winner: null }
  await save(host, { ...await load(legacyId), phase: 'voting', currentRound: 2, rounds: [resolvedR1, legR2] })
  await save(host, { ...await load(legacyId), phase: 'battle', currentRound: 1, rounds: [resolvedR1] })
  await save(host, { ...await load(legacyId), phase: 'voting', currentRound: 2, rounds: [resolvedR1, legR2] })
  assert.equal((await load(legacyId)).currentRound, 2)

  // Super Host draw, delegated merge, and delegated merge decline in a legacy duplicate round.
  const seedLegacyVoting = async (round, extra = {}) => {
    const rid = newId('LEGX')
    const data = { id: rid, code: rid, host: host.id, seriesOwnerId: host.id, phase: 'voting', players: legacyPlayers, combatants: { [host.id]: [shared, hostOther], [guest.id]: [guestDup, guestOther], [helper.id]: [helperA, helperB] }, rounds: [round], currentRound: 1, createdAt: 1, settings: { rosterSize: 2 }, _revision: 0, ...extra }
    await admin(`ALTER TABLE public.rooms DISABLE TRIGGER guard_classic_combatants;`)
    try {
      await admin(`INSERT INTO public.rooms (id, data, revision, updated_at) VALUES (${sql(rid)}, ${json(data)}, 0, now()) RETURNING 'true'::jsonb;`)
    } finally {
      await admin(`ALTER TABLE public.rooms ENABLE TRIGGER guard_classic_combatants;`)
    }
    return rid
  }
  const claimHelper = async rid => {
    await admin(`UPDATE eights_private.host_watch SET since = now() - interval '5 minutes' WHERE room_id = ${sql(rid)} RETURNING 'true'::jsonb;`)
    await admin(`DELETE FROM eights_private.room_presence WHERE room_id = ${sql(rid)} RETURNING 'true'::jsonb;`)
    await helper.call(`public.eights_room_heartbeat(${sql(rid)})`)
    await helper.call(`public.eights_claim_host_assistance(${sql(rid)})`)
  }
  // 1) Super Host draw with deduplicated combatantIds
  const drawRound = { id: newId('ldx'), number: 1, combatants: [shared, guestDup, helperA], picks: {}, winner: null }
  const drawRoomId = await seedLegacyVoting(drawRound)
  await claimHelper(drawRoomId)
  const drawLoaded = await load(drawRoomId)
  const drawResolved = { ...drawRound, draw: { combatantIds: [shared.id, helperA.id] }, resolvedAt: 1 }
  await save(helper, { ...drawLoaded, phase: 'battle', rounds: [drawResolved], combatants: applyDraw(drawLoaded, drawResolved) })
  assert.equal((await load(drawRoomId)).phase, 'battle')
  // 2) Delegated merge on a legacy duplicate round
  const mergePending = { fromIds: [shared.id, helperA.id], primaryOwnerId: helper.id, requestedFrom: helper.id }
  const mergeRound = { id: newId('lmx'), number: 1, combatants: [shared, guestDup, helperA], picks: {}, winner: null, mergePending }
  const mergeRoomId = await seedLegacyVoting(mergeRound)
  const mergeLoaded = await load(mergeRoomId)
  const mergedId = newId('merged-')
  const mergeResolved = {
    ...mergeRound,
    draw: { combatantIds: [shared.id, helperA.id] },
    drawOutcome: 'all_advance',
    resolvedAt: 1,
    merge: { fromIds: [shared.id, helperA.id], fromNames: [shared.name, helperA.name], toId: mergedId, toName: newId('Merged '), toBio: 'm', primaryOwnerId: helper.id, primaryOwnerName: helper.name, coOwnerIds: [host.id], coOwnerNames: [host.name], authorId: helper.id },
  }
  delete mergeResolved.mergePending
  await saveVariant(helper, { ...mergeLoaded, phase: 'battle', rounds: [mergeResolved], combatants: applyMerge(mergeLoaded, mergeResolved) }, {
    id: mergedId, name: mergeResolved.merge.toName, bio: 'm', ownerId: helper.id, ownerName: helper.name,
    lineage: { rootId: helperA.id, parentId: helperA.id, generation: 1, bornFrom: { opponentName: shared.name, gameCode: mergeRoomId, roundNumber: 1, parentName: helperA.name } },
  })
  assert.equal((await load(mergeRoomId)).phase, 'battle')
  // 3) Delegated merge decline on a legacy duplicate round
  const declineRound = { id: newId('ldc'), number: 1, combatants: [shared, guestDup, helperA], picks: {}, winner: null, mergePending }
  const declineRoomId = await seedLegacyVoting(declineRound)
  const declineLoaded = await load(declineRoomId)
  const declineResolved = { ...declineRound, draw: { combatantIds: [shared.id, helperA.id] }, drawOutcome: 'all_advance', resolvedAt: 1 }
  delete declineResolved.mergePending
  await save(helper, { ...declineLoaded, phase: 'battle', rounds: [declineResolved], combatants: applyDraw(declineLoaded, declineResolved) })
  assert.equal((await load(declineRoomId)).phase, 'battle')
  // 4) Delegated merge to the owner of the second copy of a duplicated ID (guest owns guestDup)
  const guestPending = { fromIds: [shared.id, helperA.id], primaryOwnerId: guest.id, requestedFrom: guest.id }
  const guestMergeRound = { id: newId('lgm'), number: 1, combatants: [shared, guestDup, helperA], picks: {}, winner: null, mergePending: guestPending }
  const guestMergeRoomId = await seedLegacyVoting(guestMergeRound)
  const guestMergeLoaded = await load(guestMergeRoomId)
  const guestMergedId = newId('gmerged-')
  const guestMergeResolved = {
    ...guestMergeRound,
    draw: { combatantIds: [shared.id, helperA.id] },
    drawOutcome: 'all_advance',
    resolvedAt: 1,
    merge: { fromIds: [shared.id, helperA.id], fromNames: [guestDup.name, helperA.name], toId: guestMergedId, toName: newId('GMerged '), toBio: 'm', primaryOwnerId: guest.id, primaryOwnerName: guest.name, coOwnerIds: [helper.id], coOwnerNames: [helper.name], authorId: guest.id },
  }
  delete guestMergeResolved.mergePending
  await saveVariant(guest, { ...guestMergeLoaded, phase: 'battle', rounds: [guestMergeResolved], combatants: applyMerge(guestMergeLoaded, guestMergeResolved) }, {
    id: guestMergedId, name: guestMergeResolved.merge.toName, bio: 'm', ownerId: guest.id, ownerName: guest.name,
    lineage: { rootId: guestDup.id, parentId: guestDup.id, generation: 1, bornFrom: { opponentName: helperA.name, gameCode: guestMergeRoomId, roundNumber: 1, parentName: guestDup.name } },
  })
  assert.equal((await load(guestMergeRoomId)).phase, 'battle')
  // 5) Super Host draw on [X, X] (2 entries, 1 distinct ID) succeeds; single draw ID on 2 distinct IDs fails
  const samePairRound = { id: newId('lxx'), number: 1, combatants: [shared, guestDup], picks: {}, winner: null }
  const samePairRoomId = await seedLegacyVoting(samePairRound)
  await claimHelper(samePairRoomId)
  const samePairLoaded = await load(samePairRoomId)
  const samePairResolved = { ...samePairRound, draw: { combatantIds: [shared.id] }, resolvedAt: 1 }
  await save(helper, { ...samePairLoaded, phase: 'battle', rounds: [samePairResolved], combatants: applyDraw(samePairLoaded, samePairResolved) })
  assert.equal((await load(samePairRoomId)).phase, 'battle')
  const twoDistinctRound = { id: newId('l2d'), number: 1, combatants: [shared, helperA], picks: {}, winner: null }
  const twoDistinctRoomId = await seedLegacyVoting(twoDistinctRound)
  await claimHelper(twoDistinctRoomId)
  const twoDistinctLoaded = await load(twoDistinctRoomId)
  const badSingleDraw = { ...twoDistinctRound, draw: { combatantIds: [shared.id] }, resolvedAt: 1 }
  await assert.rejects(
    save(helper, { ...twoDistinctLoaded, phase: 'battle', rounds: [badSingleDraw], combatants: applyDraw(twoDistinctLoaded, badSingleDraw) }),
    /not permitted/,
  )

  // Duplicate check stays active even when eights.identity_rewrite = 'on'.
  const rwRoomId = newId('RWDUP')
  const rwData = { id: rwRoomId, code: rwRoomId, host: host.id, seriesOwnerId: host.id, phase: 'draft', players, combatants: { [host.id]: [shared, hostOther], [guest.id]: [{ ...shared, ownerId: guest.id, ownerName: guest.name }, guestOther] }, rounds: [], currentRound: 0, createdAt: 1, settings: { rosterSize: 2 } }
  await assert.rejects(
    admin(`DO $do$ BEGIN PERFORM set_config('eights.identity_rewrite', 'on', true); INSERT INTO public.rooms (id, data, revision, updated_at) VALUES (${sql(rwRoomId)}, ${json(rwData)}, 0, now()); END $do$;`),
    /already in this game/,
  )

  // Identity rewrites in legacy series rooms where one player holds another's returning champion
  // must not be blocked by the returning-champion reservation check.
  const seedLegacyChamp = async (holder, champOwner, champ) => {
    const rid = newId('LCHP')
    const rPlayers = [{ id: champOwner.id, name: champOwner.name }, { id: holder.id, name: holder.name }]
    const hFighter = { ...champ, ownerId: holder.id, ownerName: holder.name }
    const data = {
      id: rid, code: rid, host: champOwner.id, seriesOwnerId: champOwner.id, phase: 'battle',
      players: rPlayers, combatants: { [champOwner.id]: [hostOther, thirdA], [holder.id]: [hFighter, thirdB] },
      rounds: [], currentRound: 0, createdAt: 1, settings: { rosterSize: 2 },
      prevWinners: { [champOwner.id]: [{ id: champ.id, name: champ.name, bio: 'b' }] }, _revision: 0,
    }
    await admin(`ALTER TABLE public.rooms DISABLE TRIGGER guard_classic_combatants;`)
    try {
      await admin(`INSERT INTO public.rooms (id, data, revision, updated_at) VALUES (${sql(rid)}, ${json(data)}, 0, now()) RETURNING 'true'::jsonb;`)
    } finally {
      await admin(`ALTER TABLE public.rooms ENABLE TRIGGER guard_classic_combatants;`)
    }
    return rid
  }
  const [linkGuest] = await table([newId('Lg ')], false)
  const [linkAcct] = await table([newId('La ')])
  const linkRoomId = await seedLegacyChamp(linkGuest, host, guestChamp)
  await linkAcct.call(`public.eights_link_room_identity(${sql(linkRoomId)}, ${sql(linkGuest.token)}, 0)`)
  assert.ok((await load(linkRoomId)).combatants[linkAcct.id], 'eights_link_room_identity succeeded')

  const [admGuest] = await table([newId('Ag ')], false)
  const [admAcct] = await table([newId('Aa ')])
  const admRoomId = await seedLegacyChamp(admGuest, host, guestChamp)
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_link_guest(${sql(admGuest.id)}, ${sql(admAcct.id)}, ${sql(admAcct.name)}, ${json([{ id: admRoomId, data: { id: admRoomId, _revision: 0 } }])});`)
  assert.ok((await load(admRoomId)).combatants[admAcct.id], 'eights_admin_link_guest succeeded')

  const [dropAcct, keepAcct] = await table([newId('Drop '), newId('Keep ')])
  const mergeChampRoomId = await seedLegacyChamp(dropAcct, host, guestChamp)
  await admin(`SELECT to_jsonb(1) FROM public.eights_admin_merge_users(${sql(dropAcct.id)}, ${sql(keepAcct.id)}, ${json([{ id: mergeChampRoomId, data: { id: mergeChampRoomId, _revision: 0 } }])});`)
  assert.ok((await load(mergeChampRoomId)).combatants[keepAcct.id], 'eights_admin_merge_users succeeded')
})

harness.stop()
process.stdout.write(failures.length ? `\n${failures.length} failed: ${failures.join('; ')}\n` : `\n${passed} integrity checks passed\n`)
process.exit(failures.length ? 1 : 0)
