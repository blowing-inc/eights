import { expect } from '@playwright/test'

// One live round shared by any number of seats, against a stand-in server. It
// keeps the room, checks revisions and sends Realtime rows, so a vote on one page
// reaches the others. game.live.js covers the real server.

const owners = ['Robin', 'Morgan', 'Sage', 'June', 'Kit', 'August', 'River', 'Finch']
const names = ['Moss', 'Nova', 'Wet Sock', 'Tuesday', 'Gerald', 'The Moon', 'Lamp', 'Fog']
const bios = ['Grows on the north side of every argument.', 'Arrives early and burns out late.',
  'Has never once been dry. Will not say why.', 'Not the worst day. Knows it.']
const colors = ['#63c8f2', '#e0262b', '#9bdc3c', '#f5b83d', '#b68cff', '#ff8ac1', '#48c9b0', '#c0c0c0']

export const longText = {
  name: 'The Last Cartographer of the Unreasonably Distant Moon 🌙',
  unbroken: 'Llanfairpwllgwyngyllgogerychwyrndrobwll',
  bio: 'Carries a map that redraws itself each time someone tells a lie.\n' + 'Nobody has seen the original coastline. 🗺️ '.repeat(6),
  rules: 'No touching the floor. The floor is also a participant and may object. '.repeat(5).trim(),
}
export const laundromat = { id: 'a1', name: 'The Laundromat', description: 'Midnight. Every machine is spinning.', houseRules: 'No touching the floor.' }

export function buildRoom({ count = 3, settings, round, long, ...room } = {}) {
  const players = owners.slice(0, count).map((name, i) => ({ id: 'p' + i, name, color: '#73509c', isGuest: false }))
  const fighters = players.map((p, i) => ({ id: 'f' + i, name: names[i], bio: bios[i % bios.length],
    ownerId: p.id, ownerName: p.name, wins: 0, losses: 0, draws: 0, battles: [] }))
  if (long) {
    Object.assign(fighters[0], { name: longText.name, bio: longText.bio })
    Object.assign(fighters[1], { name: longText.unbroken })
  }
  return { id: 'MOON', code: 'MOON', _revision: 1, host: 'p0', phase: 'voting', players, spectators: [{ id: 's', name: 'Jules' }],
    currentRound: 1, createdAt: 1, combatants: Object.fromEntries(fighters.map(c => [c.ownerId, [c, c]])),
    rounds: [{ id: 'r1', number: 1, createdAt: 1, combatants: fighters, picks: {}, arena: null, ...round }],
    ...room, settings: { rosterSize: 2, ...settings } }
}

export const portrait = (fighter, revision = 1) => ({ id: fighter + '-' + revision, combatant_id: fighter,
  image_path: fighter + '-' + revision + '.png', submitted_at: new Date(Date.UTC(2026, 0, revision)).toISOString(), removed_at: null })

export function createTable(room, { portraits = [], actingHost = null, season = null } = {}) {
  const channels = []
  const table = {
    room, portraits, picks: [], saves: [], arenaReactions: [], brokenImages: new Set(),
    round: () => table.room.rounds[table.room.currentRound - 1],
    // Commits a change the way another player's save would.
    update(change) {
      const next = structuredClone(table.room)
      change(next.rounds[next.currentRound - 1], next)
      next._revision++
      table.room = next
      send('rooms', { id: next.id, data: next })
      return next
    },
    submitPortrait(row) {
      table.portraits = [...table.portraits, row]
      send('combatant_portraits', row)
    },
    removePortrait(id) {
      const row = { ...table.portraits.find(p => p.id === id), removed_at: '2026-02-01T00:00:00Z' }
      table.portraits = table.portraits.map(p => p.id === id ? row : p)
      send('combatant_portraits', row)
    },
    // Later updates would be missed by a page whose channels are still joining.
    live: page => listens(page, ['rooms', 'combatant_portraits']),
    listens,
    // Like a server nobody has used for a while: it accepts pages at once and sends them no changes yet.
    sleep: () => { table.idle = [] },
    wake() { for (const start of table.idle.splice(0)) start(); table.idle = null },
    // Cuts one page off. Its live messages are lost, and it reads the room again when it reconnects.
    drop: page => Promise.all(channels.splice(0, Infinity, ...channels.filter(c => c.page !== page)).map(c => c.socket.close())),
    seat,
  }

  // One page gets live messages about these tables.
  function listens(page, names) {
    return expect.poll(() => names.every(name =>
      channels.some(c => c.page === page && c.changes.some(change => change.table === name)))).toBe(true)
  }

  function send(name, record) {
    for (const { socket, isArray, topic, changes } of channels) {
      const ids = changes.filter(change => change.table === name).map(change => change.id)
      if (!ids.length) continue
      const payload = { ids, data: { schema: 'public', table: name, type: 'UPDATE', errors: null, commit_timestamp: '2026-02-01T00:00:00Z',
        columns: Object.keys(record).map(key => ({ name: key, type: key === 'data' ? 'jsonb' : 'text' })), record } }
      socket.send(JSON.stringify(isArray ? [null, null, topic, 'postgres_changes', payload] : { topic, event: 'postgres_changes', payload, ref: null }))
    }
  }

  async function seat(page, actor, landmark = 'Round ' + table.room.currentRound) {
    const { id, name } = [...table.room.players, ...table.room.spectators].find(p => p.id === actor)
    await page.routeWebSocket('**/realtime/**', socket => socket.onMessage(message => {
      const data = JSON.parse(message), isArray = Array.isArray(data)
      const [joinRef, ref, topic, event, payload] = isArray ? data : [data.join_ref, data.ref, data.topic, data.event, data.payload]
      const changes = (payload?.config?.postgres_changes || []).map((change, i) => ({ id: i + 1, ...change }))
      const reply = { status: 'ok', response: event === 'phx_join' ? { postgres_changes: changes } : {} }
      socket.send(JSON.stringify(isArray ? [joinRef, ref, topic, 'phx_reply', reply] : { join_ref: joinRef, ref, topic, event: 'phx_reply', payload: reply }))
      if (event === 'phx_join') {
        const start = () => {
          channels.push({ page, socket, isArray, topic, changes })
          const ready = { extension: 'postgres_changes', status: 'ok', message: 'Subscribed to PostgreSQL', channel: topic.replace('realtime:', '') }
          if (changes.length) socket.send(JSON.stringify(isArray ? [null, null, topic, 'system', ready] : { topic, event: 'system', payload: ready, ref: null }))
        }
        if (table.idle) table.idle.push(start)
        else start()
      }
      if (event === 'phx_leave') channels.splice(0, Infinity, ...channels.filter(c => c.page !== page || c.topic !== topic))
    }))
    await page.route('**/storage/v1/object/public/portraits/*', route => {
      if ([...table.brokenImages].some(id => route.request().url().endsWith(id + '.png'))) return route.abort()
      const [, fighter, revision] = route.request().url().match(/f(\d+)-(\d+)\.png/)
      return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" width="512" height="512"><path fill="#fff" d="M0 0h8v8H0z"/><path fill="${
        colors[(Number(fighter) + Number(revision) - 1) % colors.length]}" stroke="#000" stroke-width=".3" d="M1 7V3l2-2h2l2 2v4z"/><path d="M2.5 3.5h1v1h-1zm2 0h1v1h-1z"/></svg>` })
    })
    await page.route('**/rest/v1/**', route => {
      const request = route.request()
      const endpoint = new URL(request.url()).pathname.split('/').pop()
      const body = request.method() === 'POST' ? request.postDataJSON() : null
      const conflict = () => route.fulfill({ status: 409, json: { code: '40001', message: 'The room changed' } })
      if (endpoint === 'eights_pick_round') {
        table.picks.push({ actor, fighter: body.p_fighter_id })
        // The real function refuses a spectator too.
        if (!table.room.players.some(p => p.id === actor)) return route.fulfill({ status: 403, json: { message: 'Not a player' } })
        if (body.p_round_id !== table.round().id) return conflict()
        return route.fulfill({ json: table.update(round => {
          round.picks ??= {}
          if (body.p_fighter_id === null) delete round.picks[actor]
          else round.picks[actor] = body.p_fighter_id
        }) })
      }
      if (endpoint === 'eights_save_room_authorized') {
        if (body.p_expected_revision !== table.room._revision) return conflict()
        table.saves.push({ actor, room: body.p_data })
        table.room = { ...body.p_data, _revision: table.room._revision + 1 }
        send('rooms', { id: table.room.id, data: table.room })
        return route.fulfill({ json: table.room._revision })
      }
      if (endpoint === 'arena_reactions' && body) table.arenaReactions.push({ actor, reaction: body.reaction })
      const status = { revision: table.room._revision, host_id: table.room.host, acting_host_id: actingHost }
      return route.fulfill({ json: {
        eights_session: { id, username: name }, rooms: [{ data: table.room }],
        eights_room_heartbeat: status, eights_spectator_host_status: status,
        combatant_portraits: table.portraits, seasons: season,
      }[endpoint] ?? [] })
    })
    await page.addInitScript(() => localStorage.setItem('eights_session_token', 'fixture'))
    const watching = table.room.spectators.some(s => s.id === actor)
    await page.goto((watching ? '/?spectate=' : '/?join=') + table.room.id)
    await page.getByRole('button', { name: 'Join room' }).click()
    await expect(page.getByText(landmark, { exact: false }).first()).toBeVisible()
  }
  return table
}

// The only place that knows the markup of a live round.
export const cards = page => page.locator('.matchup > li')
export const card = (page, name) => cards(page).filter({ has: page.getByRole('heading', { name, exact: true }) })
export const disclosure = scope => scope.locator('.matchup-expand')
export const vote = scope => scope.getByRole('button', { name: /^Vote|Your pick/ })
export const reaction = (scope, emoji) => scope.getByRole('button', { name: new RegExp(emoji) })
export const artwork = scope => scope.locator('.portrait img[data-loaded=true]')
export const indicator = scope => scope.locator('.matchup-drawn')
export const sidebar = page => page.getByRole('complementary', { name: 'Around the table' })
export const arena = page => page.getByRole('region', { name: 'Arena' })

export async function expand(scope) {
  await disclosure(scope).click()
  await expect(disclosure(scope)).toHaveAttribute('aria-expanded', 'true')
}
// After a win the other cards stand turned away behind the front one, which can cover them.
export const bringForward = (page, name) => page.getByRole('group', { name: 'Bring to the front' }).getByRole('button', { name, exact: true }).click()
export const expansion = page => disclosure(cards(page)).evaluateAll(buttons => buttons.map(b => b.getAttribute('aria-expanded') === 'true'))
