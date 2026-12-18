import { expect } from '@playwright/test'
import { api, button, capture, ok, test, text } from './live-fixtures.js'

const save = '**/rest/v1/rpc/eights_save_room_authorized'
const pulse = '**/rest/v1/rpc/eights_room_heartbeat'
const claim = page => button(page, 'Assist absent host')
const notice = page => page.getByText(/temporarily acting for/)
const transfer = page => button(page, 'Transfer game host')

test.describe.configure({ mode: 'parallel' })

// Start at a particular phase through the same authorized RPC as CreateRoom.
// Only public seat attributes go into the room. Tokens stay in the fixtures.
async function seed(table, code, seats, phase, spectator) {
  function publicSeat(page) {
    const { id, name, isGuest } = table.actor(page)
    return { id, name, isGuest, color: '#73509c' }
  }
  const players = seats.map(publicSeat)
  const host = players[0].id
  const combatants = {}
  const rounds = []
  if (phase === 'voting') {
    for (const p of players) {
      combatants[p.id] = ['Owl', 'Fox', 'Bear'].map((animal, i) => ({
        id: code + p.id + i, name: p.name + ' ' + animal, ownerId: p.id, ownerName: p.name,
        wins: 0, losses: 0, draws: 0, bio: '',
      }))
    }
    rounds.push({ id: code + '1', number: 1, combatants: players.map(p => combatants[p.id][0]),
      picks: {}, winner: null, createdAt: Date.now(), arena: null })
  }
  const game = { id: code, code, host, seriesOwnerId: host, players, phase, combatants, rounds,
    currentRound: rounds.length, spectators: spectator ? [publicSeat(spectator)] : [],
    settings: { rosterSize: 3 }, createdAt: Date.now() }
  await ok(api.rpc('eights_save_room_authorized', { p_id: code, p_data: game, p_expected_revision: null })
    .setHeader('x-eights-session', table.actor(seats[0]).token))
  async function enter(page) {
    await page.goto('/?join=' + code)
    await button(page, 'Join room').click()
  }
  const read = async () => (await ok(api.from('rooms').select('data').eq('id', code).single())).data
  await Promise.all([...seats, ...(spectator ? [spectator] : [])].map(enter))
  await expect(transfer(seats[0])).toBeVisible()
  return { read, enter }
}

test('voting survives competing helpers, a second disconnect and a stale resolution', async ({ table }) => {
  const host = await table.seat({ username: 'Tess' })
  const helpers = await Promise.all(['Ada', 'Finn'].map(username => table.seat({ username, superHost: true })))
  const { enter, read } = await seed(table, 'RACE', [host, ...helpers], 'voting')
  const pulses = []
  host.on('response', response => {
    if (response.url().endsWith('/eights_room_heartbeat')) pulses.push(Date.now())
  })
  // Ignore the initial Strict Mode effect replay, then measure two idle ticks.
  const mounted = Date.now()
  await host.waitForResponse(r => r.url().endsWith('/eights_room_heartbeat') && Date.now() - mounted > 2000, { timeout: 16_000 })
  await host.waitForResponse(pulse, { timeout: 16_000 })
  expect(pulses.at(-1) - pulses.at(-2)).toBeGreaterThan(8000)
  await host.goto('/')
  await Promise.all(helpers.map(page => expect(claim(page)).toBeVisible({ timeout: 85_000 })))
  expect(Date.now() - pulses.at(-1)).toBeGreaterThanOrEqual(59_000)
  const results = await Promise.all(helpers.map(async page => {
    const response = page.waitForResponse('**/rest/v1/rpc/eights_claim_host_assistance')
    await claim(page).click()
    return (await response).json()
  }))
  expect(results.filter(r => r.acting_host_id)).toHaveLength(1)
  const winner = helpers.findIndex(page => table.actor(page).id === results.find(r => r.acting_host_id).acting_host_id)
  expect(winner).toBeGreaterThanOrEqual(0)
  const first = helpers[winner]
  const next = helpers[1 - winner]
  await expect(notice(first)).toBeVisible()
  await expect(notice(next)).toBeVisible({ timeout: 16_000 })
  await first.close()
  await expect(claim(next)).toBeVisible({ timeout: 50_000 })
  await claim(next).click()
  await expect(notice(next)).toContainText(table.actor(next).name)
  await expect(transfer(next)).toHaveCount(0)
  await text(next, 'Tess Owl').click()
  await capture(next, 'Second helper after succession')

  // Hold the real save in flight until the original host has checked in.
  const errors = []
  next.on('pageerror', error => errors.push(error.message))
  const held = next.waitForRequest(save)
  const release = Promise.withResolvers()
  await next.route(save, async route => {
    await release.promise
    await route.continue()
  }, { times: 1 })
  const rejected = next.waitForResponse(save, { timeout: 30_000 })
  try {
    await button(next, /Confirm win/).click()
    await held
    const returned = host.waitForResponse(pulse)
    await enter(host)
    expect((await (await returned).json()).acting_host_id).toBeNull()
  } finally {
    release.resolve()
  }
  expect((await rejected).ok()).toBe(false)
  await expect(next.getByText(/Could not confirm the save/)).toBeVisible()
  await expect(notice(next)).toHaveCount(0, { timeout: 16_000 })
  await expect(button(next, /Confirm win/)).toHaveCount(0)
  expect(errors).toEqual([])
  expect((await read()).rounds[0].winner).toBeNull()
  await text(host, 'Tess Owl').click()
  await button(host, /Confirm win/).click()
  await expect(button(host, /Round 2/)).toBeVisible()
  const resolved = await read()
  expect(resolved.host).toBe(table.actor(host).id)
  expect(resolved.rounds[0].winner.name).toBe('Tess Owl')
})

test('a guest keeps a draft across host loss, failed writes and a phone reload', async ({ table }) => {
  const host = await table.seat({ username: 'Eden' })
  const guest = await table.seat({ guestName: 'Pip', phone: true })
  const { read, enter } = await seed(table, 'INKS', [host, guest], 'draft')
  const first = guest.getByPlaceholder('Combatant 1')
  await first.fill('Weather Vane')
  await expect(guest.getByText(/Draft saved/)).toBeVisible()
  await host.goto('/')
  await guest.context().setOffline(true)
  await guest.getByPlaceholder('Combatant 2').fill('Blackbird')
  await expect(guest.getByText(/Draft not saved/)).toBeVisible({ timeout: 15_000 })
  await expect(first).toHaveValue('Weather Vane')
  await guest.context().setOffline(false)
  await guest.getByPlaceholder('Combatant 3').fill('Gale')
  await expect(guest.getByText(/Draft saved/)).toBeVisible({ timeout: 10_000 })
  const revision = (await read())._revision
  await guest.reload()
  await button(guest, /My open lobbies/).click()
  await button(guest, /Rejoin/).click()
  await expect(guest.getByText(/Draft restored/)).toBeVisible()
  expect((await read())._revision).toBe(revision)
  const names = ['Weather Vane', 'Blackbird', 'Gale']
  for (const [i, name] of names.entries()) await expect(guest.getByPlaceholder('Combatant ' + (i + 1))).toHaveValue(name)
  const lock = button(guest, /Lock in my 3/)
  await guest.route(save, route => route.fulfill({ status: 503, json: { message: 'Test outage' } }), { times: 1 })
  await lock.click()
  await expect(guest.getByText(/Could not confirm your roster lock/)).toBeVisible()
  await expect(first).toHaveValue(names[0])
  const id = table.actor(guest).id
  expect((await read()).combatants[id]).toBeUndefined()
  await capture(guest, 'Failed roster lock keeps the entries')
  await button(guest, 'Dismiss').click()
  await lock.click()
  await expect(guest.getByText('Draft submitted!')).toBeVisible()
  await enter(host)
  await expect(transfer(host)).toBeVisible()
  const saved = await read()
  expect(saved.players.filter(p => p.id === id)).toHaveLength(1)
  expect(saved.combatants[id].map(c => c.name)).toEqual(names)
  expect(saved.combatants[id].every(c => c.ownerId === id)).toBe(true)
})

test('lost delegates can be skipped and a disconnected spectator catches up', async ({ table }) => {
  const host = await table.seat({ username: 'Vale' })
  const owner = await table.seat({ username: 'Orin', phone: true })
  const other = await table.seat({ guestName: 'Ari' })
  const viewer = await table.seat({ guestName: 'Watcher', phone: true })
  // Drop room broadcasts until the connection breaks. The new subscription
  // must recover the missed resolution even if nobody else writes again.
  let disconnected = false
  let missed
  await viewer.routeWebSocket('**/realtime/**', socket => {
    const server = socket.connectToServer()
    server.onMessage(message => {
      if (disconnected && String(message).includes('postgres_changes')) missed = socket
      else socket.send(message)
    })
  })
  const { read } = await seed(table, 'TALE', [host, owner, other], 'voting', viewer)
  await expect(text(viewer, 'Orin Owl')).toBeVisible()
  await text(host, 'Orin Owl').click()
  await button(host, /Evolve/).click()
  await button(host, /Let Orin write/).click()
  const confirm = button(owner, /Confirm evolution/)
  await expect(confirm).toBeVisible({ timeout: 15_000 })
  const mobile = await owner.context().newCDPSession(owner)
  await mobile.send('Page.setWebLifecycleState', { state: 'frozen' })
  disconnected = true
  try {
    await button(host, /Skip .*just confirm/).click()
    await expect(button(host, /Round 2/)).toBeVisible()
    await expect.poll(() => !!missed).toBe(true)
    await expect(text(viewer, 'The Scene')).toHaveCount(0)
  } finally {
    disconnected = false
    await mobile.send('Page.setWebLifecycleState', { state: 'active' })
  }
  await missed.close({ code: 1001 })
  await expect(text(viewer, 'The Scene')).toBeVisible({ timeout: 20_000 })
  await expect(transfer(viewer)).toHaveCount(0)
  await expect(confirm).toHaveCount(0)
  const win = (await read()).rounds[0]
  expect(win.winner.name).toBe('Orin Owl')
  expect(win.evolutionPending).toBeUndefined()
  expect(win.evolution).toBeFalsy()

  await button(host, /Round 2/).click()
  await button(host, /Declare draw/).click()
  await button(host, /Next/).click()
  await button(host, /All advance/).click()
  await button(host, /^Merge/).click()
  await button(host, /Orin.*Fox/).click()
  await button(host, /Next/).click()
  await button(host, /Let Orin write/).click()
  await owner.getByPlaceholder('What are they called now?').fill('Unsent idea')
  await owner.close()
  await button(host, /Skip merge/).click()
  await expect(button(host, /Round 3/)).toBeVisible()
  const draw = (await read()).rounds[1]
  expect(draw.drawOutcome).toBe('all_advance')
  expect(draw.mergePending).toBeUndefined()
  expect(draw.merge).toBeFalsy()
})

test('a helper starts the lobby and concurrent draft locks recover without excluding the host', async ({ table }) => {
  const host = await table.seat({ username: 'Rene' })
  const helper = await table.seat({ username: 'Wren', superHost: true })
  const guest = await table.seat({ guestName: 'Ivy' })
  const players = [helper, guest]
  const { read, enter } = await seed(table, 'LOCK', [host, ...players], 'lobby')
  await host.close()
  await expect(claim(helper)).toBeVisible({ timeout: 85_000 })
  await claim(helper).click()
  await expect(notice(helper)).toBeVisible()
  await expect(helper.getByTitle('Remove player')).toHaveCount(0)
  await expect(transfer(helper)).toHaveCount(0)
  await button(helper, /Start game/).click()
  for (const page of players) {
    for (let i = 1; i <= 3; i++) {
      await page.getByPlaceholder('Combatant ' + i).fill(table.actor(page).name + ' Bird ' + i)
    }
    await expect(page.getByText(/Draft saved/)).toBeVisible({ timeout: 10_000 })
  }
  // Rejoin to observe the guest's autosave before racing the two locks.
  await enter(helper)
  await expect(helper.getByText(/Draft restored/)).toBeVisible()
  await expect(notice(helper)).toBeVisible()
  // Send two locks against the same revision, independent of network timing.
  const release = Promise.withResolvers()
  const lock = page => button(page, /Lock in my 3/)
  const responses = players.map(page => page.waitForResponse(save))
  try {
    const revisions = await Promise.all(players.map(async page => {
      await page.route(save, async route => {
        await release.promise
        await route.continue()
      }, { times: 1 })
      const sent = page.waitForRequest(save)
      await lock(page).click()
      return (await sent).postDataJSON().p_expected_revision
    }))
    expect(revisions).toEqual(Array(2).fill((await read())._revision))
  } finally {
    release.resolve()
  }
  const results = await Promise.all(responses)
  expect(results.filter(r => r.ok())).toHaveLength(1)
  const retry = players[results.findIndex(r => !r.ok())]
  await expect(retry.getByText(/Could not confirm your roster lock/)).toBeVisible()
  await button(retry, 'Dismiss').click()
  const retried = retry.waitForResponse(save)
  await lock(retry).click()
  const result = await retried
  expect(result.ok(), await result.text()).toBe(true)
  for (const page of players) await expect(text(page, 'Draft submitted!')).toBeVisible()
  await expect(button(helper, /Start with 2/)).toHaveCount(0)
  const room = await read()
  expect(room.phase).toBe('draft')
  expect(room.host).toBe(table.actor(host).id)
  for (const page of players) {
    const { name, id } = table.actor(page)
    expect(room.combatants[id].map(c => c.name)).toEqual([1, 2, 3].map(i => name + ' Bird ' + i))
  }
})
