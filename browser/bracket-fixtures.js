import { expect } from '@playwright/test'

// Brackets views as the server would redact them for one player, and a stand-in that
// serves them to the real app. It records what was asked and answers with the next view.
// It proves presentation and recovery only. The stack suites prove secrecy and rules.

const PLAYERS = ['Robin', 'Morgan', 'Sage', 'June', 'Kit', 'TheInfiniteStoryteller']
const NAMES = ['Moss', 'Nova', 'Wet Sock', 'Tuesday', 'Gerald', 'The Moon', 'Lamp', 'Fog', 'Steve', 'Greg', 'A Reasonable Goose', 'Aunt Carol',
  'The Last Cartographer of the Unreasonably Distant Moon', 'Beans', 'Doorbell', 'Llanfairpwllgwyngyllgogerychwyrndrobwll',
  'Static', 'Gravy', 'Uncle Wind', 'Nine Crabs', 'The Intern', 'Velvet', 'Mild Regret', 'Sir Loin', 'Ping', 'Plaster Saint', 'Cousin Ted', 'Low Battery', 'Ham Radio', 'Puddle', 'Dr. Maybe', 'Echo']
const BIOS = ['Grows on the north side of every argument.', 'Arrives early and burns out late.', 'Has never once been dry. Will not say why.', 'Not the worst day. Knows it.']
const PLACES = [['The Laundromat', 'Midnight. Every machine is spinning.', 'No touching the floor.'], ['Flooded Library', 'The returns desk is a waterfall.', 'Whisper or drown.'],
  ['Tim’s House', 'His parents are home.', ''], ['The Moon’s Parking Lot', 'Low gravity. High fees.', 'Validate your ticket.'], ['Escalator', 'It only goes down.', ''],
  ['A Wedding', 'Not yours.', 'Do not outshine the bride.'], ['Server Room', 'Cold, loud, full of secrets.', ''], ['The Good Couch', 'You may not sit on it.', 'Shoes off.']]

export const settings = { fieldSize: 16, arenaCount: 8, arenaSource: 'players', playerArenaCount: 4, playlistId: null, playlistName: null, arenaDeal: 'stage', revealField: 'announce',
  hideArenaPool: false, isPublic: false, spectatorsAllowed: true, anonymousCombatants: false, blindVoting: false, biosRequired: false, allowEvolutions: true, arenaEvolutionEnabled: true, allowMerges: true }
export const players = PLAYERS.map((name, i) => ({ id: 'p' + i, name, color: ['#7F77DD', '#1D9E75', '#D85A30', '#378ADD', '#D4537E', '#639922'][i], isGuest: false }))
export const arenas = PLACES.map(([name, description, houseRules], i) => ({ id: 'a' + i, name, description, houseRules, tags: [] }))
const portrait = id => ({ id: 'img-' + id, combatant_id: id, image_path: id + '.png', submitted_at: '2026-01-01T00:00:00Z', removed_at: null })
export const combatant = (i, isDrawn = i % 3 !== 2) => ({ id: 'c' + i, name: NAMES[i], bio: BIOS[i % BIOS.length], ownerId: 'p' + i % 6, ownerName: PLAYERS[i % 6],
  wins: 0, losses: 0, draws: 0, ...(isDrawn && { portrait: portrait('c' + i) }) })

/**
 * A bracket with the first `decided` rounds resolved. The first entrant always wins.
 *   evolve  round numbers whose winner became someone new
 *   merge   round numbers that ended in a merge
 */
export function buildBracket({ decided = 0, live = false, evolve = [2], merge = [], as = 'p0', role, ...options } = {}) {
  const own = { ...settings, ...options.settings }
  const size = own.fieldSize
  const stageCount = Math.log2(size)
  const rounds = []
  let number = 0
  const ends = new Map()
  for (let stage = 0; stage < stageCount; stage++) for (let slot = 0; slot < size / 2 ** (stage + 1); slot++) {
    number++
    const feeders = [slot * 2, slot * 2 + 1].map(s => stage ? rounds.find(r => r.stage === stage - 1 && r.slot === s).id : null)
    const isHidden = own.revealField === 'meet' && number > decided + (live ? 1 : 0)
    const entering = feeders.map((id, i) => stage ? ends.get(id) : combatant(slot * 2 + i))
    const entrants = entering.map((c, i) => ({ state: !c ? 'pending' : isHidden && !stage ? 'hidden' : 'known', ...(c && !(isHidden && !stage) && { combatantId: c.id }), ...(feeders[i] && { fromRoundId: feeders[i] }) }))
    const combatants = entering.filter((c, i) => c && entrants[i].combatantId)
    const round = { id: 'r' + number, number, stage, slot, status: 'waiting', entrants, combatants }
    if (number <= decided) {
      const [a, b] = entering
      Object.assign(round, { status: 'resolved', arena: arenas[(number - 1) % 8], voteNumber: 1, picks: { p0: a.id, p1: a.id, p2: b.id }, resolvedAt: Date.UTC(2026, 1, number), serverResolvedAt: Date.UTC(2026, 1, number),
        playerReactions: { p1: { [a.id]: 'heart' }, p2: { [a.id]: 'cry', [b.id]: 'angry' } }, chat: [{ playerName: 'Morgan', text: 'I said what I said.' }] })
      const next = { ...a, id: a.id + 'x' + number, name: merge.includes(number) ? a.name + ' & ' + b.name : a.name.startsWith('Big ') ? 'The ' + a.name + ', Again' : 'Big ' + a.name, bio: 'Took something from ' + b.name + ' and will not give it back.', portrait: undefined }
      if (merge.includes(number)) {
        Object.assign(round, { draw: { combatantIds: [a.id, b.id] }, drawOutcome: 'all_advance', merge: { fromIds: [a.id, b.id], fromNames: [a.name, b.name], toId: next.id, toName: next.name, toBio: next.bio, primaryOwnerId: a.ownerId, primaryOwnerName: a.ownerName } })
        ends.set(round.id, next)
      } else {
        round.winner = a
        if (evolve.includes(number)) round.evolution = { fromId: a.id, fromName: a.name, toId: next.id, toName: next.name, toBio: next.bio, ownerId: a.ownerId, ownerName: a.ownerName, authorId: 'p3', authorName: 'June' }
        ends.set(round.id, evolve.includes(number) ? next : a)
      }
    } else if (number === decided + 1) {
      round.status = live ? 'live' : 'ready'
      if (live) Object.assign(round, { arena: arenas[decided % 8], voteNumber: 1, picks: {}, playerReactions: {}, chat: [] })
    }
    rounds.push(round)
  }
  const watching = role === 'spectator'
  return {
    id: 'BRKT', code: 'BRKT', mode: 'brackets', _revision: 5, host: 'p0', players, spectators: [{ id: 's', name: 'Jules' }], createdAt: Date.UTC(2026, 1, 1),
    phase: 'play', currentRound: decided + (live ? 1 : 0), rounds, combatants: {},
    opening: { step: 'done', index: 1, total: 1, combatants: own.revealField === 'announce' ? Array.from({ length: size }, (_, i) => combatant(i)) : [], arenas: own.hideArenaPool ? [] : arenas.slice(0, own.arenaCount) },
    stages: Array.from({ length: stageCount }, (_, index) => ({ index, size: size / 2 ** index, roundIds: rounds.filter(r => r.stage === index).map(r => r.id) })),
    championship: null, ...options, settings: own,
    you: { id: watching ? 's' : as, role: role || 'player', isHost: as === 'p0' && !watching, canHost: as === 'p0' && !watching, pick: null, writing: [], ...options.you },
  }
}

const slot = (slotId, kind, number, rest = {}) => ({ slotId, kind, number, status: 'open', work: null, entry: null, ...rest })
export function buildDraft({ as = 'p0', role, review, ...options } = {}) {
  const base = buildBracket({ as, role })
  const isHost = as === 'p0' && !role
  return { ...base, phase: 'draft', currentRound: 0, rounds: [], opening: null, stages: [],
    draft: {
      total: 24, submitted: 15, approved: 9,
      mine: role ? [] : [
        slot('s1', 'combatant', 1, { status: 'approved', entry: combatant(0) }),
        slot('s2', 'combatant', 2, { status: 'submitted', entry: { ...combatant(12), ownerId: as } }),
        slot('s3', 'combatant', 3, { work: { name: 'Half an Idea', bio: 'The other half is worse.', houseRules: '', sourceId: null } }),
        slot('s4', 'arena', 1, { status: 'vetoed', vetoNote: 'We already have a moon.' }),
      ],
      block: [{ slotId: 'b1', kind: 'combatant' }, { slotId: 'b2', kind: 'arena' }],
      players: players.map((p, i) => ({ playerId: p.id, assigned: i === 5 ? 0 : 4, submitted: [2, 4, 3, 4, 2, 0][i] })),
      ...(isHost && { review: review || [...[0, 1, 12, 3, 4, 15].map((c, i) => ({ slotId: 'v' + i, kind: 'combatant', entry: combatant(c), submittedBy: 'p' + i, status: i < 3 ? 'approved' : 'submitted', approved: i < 3 })),
        ...arenas.slice(0, 3).map((entry, i) => ({ slotId: 'w' + i, kind: 'arena', entry: { ...entry, ownerId: 'p' + i, ownerName: PLAYERS[i] }, submittedBy: 'p' + i, status: 'submitted', approved: false })),
        { slotId: 'o1', kind: 'combatant', status: 'open', approved: false, assignee: 'p1' }, { slotId: 'o2', kind: 'arena', status: 'vetoed', approved: false, assignee: 'p5' },
        { slotId: 'b1', kind: 'combatant', status: 'open', approved: false }, { slotId: 'b2', kind: 'arena', status: 'open', approved: false }] }),
      ...options.draft,
    } }
}

export function buildOpening({ step = 'combatants', index = 3, as = 'p0', role, ...options } = {}) {
  const base = buildBracket({ as, role, ...options })
  const isTree = step === 'bracket'
  return { ...base, phase: 'opening', currentRound: 0, rounds: base.rounds.map(r => isTree || r.stage ? r : { ...r, entrants: r.entrants.map(() => ({ state: 'hidden' })), combatants: [] }),
    opening: { step, index, total: step === 'combatants' ? 16 : 8, combatants: step === 'combatants' ? base.opening.combatants.slice(0, index) : base.opening.combatants,
      arenas: step === 'combatants' ? [] : step === 'arenas' ? base.opening.arenas.slice(0, index) : base.opening.arenas } }
}

const nominee = c => ({ id: c.id, name: c.name })
export const award = (id, change = {}) => ({ id, result: null, co_award: false, votes: [], ...change,
  ballot_state: { phase: 'nomination', lockedVoterIds: ['p1'], runoffPool: null, nominees: [combatant(0), combatant(8), combatant(9)].map(nominee), voters: Object.fromEntries(players.map(p => [p.id, p.name])), ...change.ballot_state } })

/**
 * Serves `view` to the app. answer(action, payload, view) returns the next view, or
 * { refuse: code, message, next } to say no, or 'lost' to save without replying.
 */
export async function serveBracket(page, view, { answer = (_action, _payload, current) => current, awards = {}, preview, searches = {} } = {}) {
  const table = { view, actions: [], awards }
  const actor = view.you.id
  const name = [...view.players, ...view.spectators].find(p => p.id === actor).name
  const commit = next => { table.view = { ...next, _revision: table.view._revision + 1 }; return table.view }
  const sockets = []
  await page.routeWebSocket('**/realtime/**', socket => socket.onMessage(message => {
    const data = JSON.parse(message), isArray = Array.isArray(data)
    const [joinRef, ref, topic, event, payload] = isArray ? data : [data.join_ref, data.ref, data.topic, data.event, data.payload]
    const changes = (payload?.config?.postgres_changes || []).map((change, i) => ({ id: i + 1, ...change }))
    const reply = { status: 'ok', response: event === 'phx_join' ? { postgres_changes: changes } : {} }
    socket.send(JSON.stringify(isArray ? [joinRef, ref, topic, 'phx_reply', reply] : { join_ref: joinRef, ref, topic, event: 'phx_reply', payload: reply }))
    const ready = { extension: 'postgres_changes', status: 'ok', message: 'Subscribed to PostgreSQL', channel: topic.replace('realtime:', '') }
    if (changes.length) socket.send(JSON.stringify(isArray ? [null, null, topic, 'system', ready] : { topic, event: 'system', payload: ready, ref: null }))
    // Everyone but Kit is at the table.
    if (event === 'phx_join' && payload.config?.presence?.key !== undefined) {
      const here = Object.fromEntries(view.players.filter(p => p.name !== 'Kit').map(p => [p.id, { metas: [{ phx_ref: p.id, userId: p.id }] }]))
      socket.send(JSON.stringify(isArray ? [null, null, topic, 'presence_state', here] : { topic, event: 'presence_state', payload: here, ref: null }))
    }
    if (event === 'phx_join' && changes.some(c => c.table === 'rooms')) sockets.push({ socket, isArray, topic, ids: changes.filter(c => c.table === 'rooms').map(c => c.id) })
  }))
  // The public row says that something changed and nothing about what.
  const row = () => ({ ...table.view, you: undefined, draft: undefined })
  table.update = async change => {
    await expect.poll(() => sockets.length).toBeGreaterThan(0)
    commit(typeof change === 'function' ? change(structuredClone(table.view)) : change)
    for (const { socket, isArray, topic, ids } of sockets) {
      const payload = { ids, data: { schema: 'public', table: 'rooms', type: 'UPDATE', errors: null, commit_timestamp: '2026-02-01T00:00:00Z', columns: [{ name: 'id', type: 'text' }, { name: 'data', type: 'jsonb' }], record: { id: view.id, data: row() } } }
      socket.send(JSON.stringify(isArray ? [null, null, topic, 'postgres_changes', payload] : { topic, event: 'postgres_changes', payload, ref: null }))
    }
  }
  await page.route('**/storage/v1/object/public/portraits/*', route => {
    const seed = Number(route.request().url().match(/c(\d+)/)?.[1] || 0)
    return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" width="512" height="512"><path fill="hsl(${seed * 47 % 360} 45% 88%)" d="M0 0h8v8H0z"/><path fill="hsl(${
      seed * 47 % 360} 65% 55%)" stroke="#222" stroke-width=".25" d="${['M1.5 7V4a2.5 2.5 0 0 1 5 0v3z', 'M1 7l3-6 3 6z', 'M2 2h4v5H2z', 'M4 1a3 3 0 1 1 0 6 3 3 0 0 1 0-6z'][seed % 4]}"/><circle cx="3.2" cy="4.4" r=".4"/><circle cx="4.8" cy="4.4" r=".4"/></svg>` })
  })
  await page.route('**/rest/v1/**', route => {
    const request = route.request()
    const url = new URL(request.url())
    const endpoint = url.pathname.split('/').pop()
    const body = request.method() === 'POST' ? request.postDataJSON() : null
    if (endpoint === 'eights_bracket_act') {
      const { p_action: action, p_payload: payload, p_request_id: requestId } = body
      const isRepeat = table.actions.some(a => a.requestId === requestId)
      table.actions.push({ action, payload, requestId, isRepeat })
      if (isRepeat) return route.fulfill({ json: table.view })
      const next = answer(action, payload, structuredClone(table.view))
      if (next === 'lost') return route.abort()
      if (next.refuse) {
        if (next.next) commit(next.next)
        return route.fulfill({ status: 400, json: { code: 'P0001', message: next.message, details: next.refuse, hint: next.hint ? JSON.stringify(next.hint) : null } })
      }
      return route.fulfill({ json: commit(next) })
    }
    if (endpoint === 'eights_bracket_preview') { table.actions.push({ action: 'preview', payload: body.p_payload }); return route.fulfill({ json: preview }) }
    if (endpoint === 'eights_save_room_authorized') {
      table.actions.push({ action: 'lobby_save', payload: body.p_data })
      return route.fulfill({ json: commit({ ...body.p_data, you: view.you })._revision })
    }
    if (endpoint === 'awards') return route.fulfill({ json: table.awards[url.searchParams.get('id')?.slice(3)] || [] })
    const status = { revision: table.view._revision, host_id: table.view.host, acting_host_id: table.view.actingHost || null }
    return route.fulfill({ json: { eights_session: { id: actor, username: name }, rooms: [{ data: row() }], eights_bracket_view: table.view, eights_room_heartbeat: status, eights_spectator_host_status: status, ...searches }[endpoint] ?? [] })
  })
  await page.addInitScript(() => localStorage.setItem('eights_session_token', 'fixture'))
  // Opens where a returning player would land, without joining again.
  await page.addInitScript(([id, isWatching]) => { if (!history.state) history.replaceState({ eights: { page: isWatching ? 'spectate' : 'game', id, index: 1 } }, '') }, [view.id, view.you.role === 'spectator'])
  await page.goto('/')
  table.asked = action => table.actions.filter(a => a.action === action)
  return table
}
