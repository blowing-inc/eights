import { expect } from '@playwright/test'
import { api, button, capture, openCard, pick, seed, test, text } from './live-fixtures.js'

const save = '**/rest/v1/rpc/eights_save_room_authorized'
const pulse = '**/rest/v1/rpc/eights_room_heartbeat'
const claim = page => button(page, 'Assist absent host')
const notice = page => page.getByText(/temporarily acting for/)
const transfer = page => button(page, 'Transfer game host')
const alarm = page => page.getByText(/Could not confirm the save/)

test.describe.configure({ mode: 'parallel' })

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
  await host.goto('about:blank')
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
  await pick(next, 'Tess Owl').click()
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
    await button(next, /Confirm .* as winner/).click()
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
  await expect(button(next, /Confirm .* as winner/)).toHaveCount(0)
  expect(errors).toEqual([])
  expect((await read()).rounds[0].winner).toBeNull()
  await pick(host, 'Tess Owl').click()
  await button(host, /Confirm .* as winner/).click()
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
  await host.goto('about:blank')
  await guest.context().setOffline(true)
  await guest.getByPlaceholder('Combatant 2').fill('Blackbird')
  await expect(guest.getByText(/Draft not saved/)).toBeVisible({ timeout: 15_000 })
  await expect(first).toHaveValue('Weather Vane')
  const stay = guest.waitForEvent('dialog').then(dialog => dialog.dismiss())
  await guest.goBack()
  await stay
  await expect.poll(() => guest.evaluate(() => history.state.eights.page)).toBe('game')
  await expect(guest.getByPlaceholder('Combatant 2')).toHaveValue('Blackbird')
  await guest.context().setOffline(false)
  await guest.getByPlaceholder('Combatant 3').fill('Gale')
  await expect(guest.getByText(/Draft saved/)).toBeVisible({ timeout: 10_000 })
  const revision = (await read())._revision
  await guest.reload()
  // Reload restores the verified guest seat directly, without another join write.
  await expect(guest.getByText(/Draft restored/)).toBeVisible()
  await guest.goBack()
  await expect(button(guest, /My open lobbies/)).toBeVisible()
  await guest.goForward()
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
  const { read } = await seed(table, 'TALE', [host, owner, other], 'voting', { spectator: viewer })
  await expect(text(viewer, 'Orin Owl')).toBeVisible()
  await viewer.reload()
  await expect(text(viewer, 'Orin Owl')).toBeVisible()
  await expect(button(viewer, /Confirm .* as winner/)).toHaveCount(0)
  await pick(host, 'Orin Owl').click()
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
    await expect(text(viewer, 'Orin Owl wins')).toHaveCount(0)
  } finally {
    disconnected = false
    await mobile.send('Page.setWebLifecycleState', { state: 'active' })
  }
  await missed.close({ code: 1001 })
  await expect(text(viewer, 'Orin Owl wins')).toBeVisible({ timeout: 20_000 })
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
  await button(host, /Orin.*Fox[)]$/).click()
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
  // One is refused, and that player's page saves again on top of the other's without asking.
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
  for (const page of players) await expect(text(page, 'Draft submitted!')).toBeVisible()
  for (const page of players) await expect(alarm(page)).toHaveCount(0)
  await expect(button(helper, /Start with 2/)).toHaveCount(0)
  const room = await read()
  expect(room.phase).toBe('draft')
  expect(room.host).toBe(table.actor(host).id)
  for (const page of players) {
    const { name, id } = table.actor(page)
    expect(room.combatants[id].map(c => c.name)).toEqual([1, 2, 3].map(i => name + ' Bird ' + i))
  }
})

test('everyone joins, drafts, locks, chats and reacts at the same moment', async ({ table }) => {
  const host = await table.seat({ username: 'Odette' })
  const guests = await Promise.all(['Bram', 'Cass', 'Dov'].map(guestName => table.seat({ guestName, phone: true })))
  const pages = [host, ...guests]
  // An idle Realtime server says a channel is ready about two seconds before it sends changes.
  // This test is about saves, so it starts once the changes are flowing.
  const live = guests[0].waitForEvent('websocket', socket => socket.url().includes('/realtime/')).then(socket =>
    socket.waitForEvent('framereceived', frame => String(frame.payload).includes('Subscribed to PostgreSQL')))
  const { read } = await seed(table, 'RUSH', [host, guests[0]], 'lobby')
  await live
  // Holds everyone's save until all of them are on the way, so all but one are refused.
  async function together(group, act) {
    const release = Promise.withResolvers()
    let requests
    try {
      requests = await Promise.all(group.map(async page => {
        await page.route(save, async route => {
          await release.promise
          await route.continue()
        }, { times: 1 })
        const sent = page.waitForRequest(save)
        await act(page)
        return sent
      }))
    } finally {
      release.resolve()
    }
    // Ask each held request for its own reply. A page can still be receiving the reply to an earlier save.
    const replies = await Promise.all(requests.map(request => request.response()))
    expect(replies.filter(reply => reply.ok())).toHaveLength(1)
  }
  const id = page => table.actor(page).id
  const names = page => ['Newt', 'Lynx', 'Crow'].map(animal => table.actor(page).name + ' ' + animal)

  await together(guests.slice(1), async page => {
    await page.goto('/?join=RUSH')
    await page.getByPlaceholder('Enter your name').fill(table.actor(page).name)
    await button(page, 'Join room').click()
  })
  await expect.poll(async () => (await read()).players.map(p => p.id).sort()).toEqual(pages.map(id).sort())
  await button(host, /Start game/).click()
  // The host's own start must land before the next saves are held.
  for (const page of pages) await expect(page.getByPlaceholder('Combatant 1')).toBeVisible()

  await together(pages, async page => {
    for (const [i, name] of names(page).entries()) await page.getByPlaceholder('Combatant ' + (i + 1)).fill(name)
  })
  for (const page of pages) await expect(page.getByText(/Draft saved/)).toBeVisible()
  const { drafts } = await read()
  for (const page of pages) expect(drafts[id(page)].names).toEqual(names(page))

  await together(pages, page => button(page, /Lock in my 3/).click())
  await button(host, /Begin Round 1/).click()
  for (const page of pages) await expect(pick(page, 'Odette Newt')).toBeVisible()
  const { combatants } = await read()
  for (const page of pages) expect(combatants[id(page)].map(c => c.name)).toEqual(names(page))

  await together(pages, async page => {
    await page.getByLabel('Round message', { exact: true }).fill('Vote for ' + names(page)[0])
    await button(page, 'Send message').click()
  })
  await expect.poll(async () => (await read()).rounds[0].chat.map(m => m.text).sort())
    .toEqual(pages.map(page => 'Vote for ' + names(page)[0]).sort())

  await together(pages, page => button(page, /love for Odette Newt/).click())
  await expect.poll(async () => Object.keys((await read()).rounds[0].playerReactions).sort()).toEqual(pages.map(id).sort())
  for (const page of pages) await expect(alarm(page)).toHaveCount(0)
})

test('a double tap on Confirm, Reveal or Undo counts once', async ({ table }) => {
  const host = await table.seat({ username: 'Tapio' })
  const { read } = await seed(table, 'TAPS', [host, await table.seat({ guestName: 'Suvi' })], 'voting')
  let saves = 0
  host.on('request', request => { if (request.url().endsWith('/eights_save_room_authorized')) saves++ })
  await pick(host, 'Tapio Owl').click()
  await button(host, /Confirm .* as winner/).dblclick()
  await expect(button(host, /Round 2/)).toBeVisible()
  expect((await read()).combatants[table.actor(host).id][0]).toMatchObject({ wins: 1 })
  await button(host, /Undo last round/).click()
  await button(host, 'Yes, undo it').dblclick()
  await button(host, /Begin Round 1/).dblclick()
  await pick(host, 'Tapio Owl').click()
  await button(host, /Confirm .* as winner/).click()
  await button(host, /Round 2/).dblclick()
  await expect(pick(host, 'Tapio Fox')).toBeVisible()
  expect((await read()).rounds).toHaveLength(2)
  expect(saves).toBe(5)
  await expect(alarm(host)).toHaveCount(0)
})

test('a vote cast offline says so plainly until the connection returns', async ({ table }) => {
  const host = await table.seat({ username: 'Vera' })
  const guest = await table.seat({ guestName: 'Emil', phone: true })
  const { read } = await seed(table, 'WIFI', [host, guest], 'voting')
  const notice = guest.getByText(/Could not confirm your vote/)
  await guest.context().setOffline(true)
  await pick(guest, 'Vera Owl').click()
  await expect(notice).toBeVisible()
  await expect(guest.getByText(/Failed to fetch/)).toHaveCount(0)
  await guest.context().setOffline(false)
  await expect(notice).toHaveCount(0)
  await pick(guest, 'Vera Owl').click()
  await expect(pick(guest, 'Vera Owl')).toHaveAttribute('aria-pressed', 'true')
  expect(Object.keys((await read()).rounds[0].picks)).toEqual([table.actor(guest).id])
})

test('a failed chat send keeps the message and keyboard voting survives checking a record', async ({ table }) => {
  const host = await table.seat({ username: 'Hollis' })
  const guest = await table.seat({ guestName: 'Ashby', phone: true })
  const other = await table.seat({ username: 'Mira' })
  const { read } = await seed(table, 'CHAT', [host, guest, other], 'voting')
  const input = guest.getByLabel('Round message', { exact: true })
  await input.fill('Can an owl win by sleeping through this?')
  await guest.route(save, route => route.fulfill({ status: 503, json: {} }), { times: 1 })
  await input.press('Enter')
  await expect(guest.getByText(/Message unconfirmed/)).toBeVisible()
  await expect(input).toHaveValue(/an owl/)
  await button(guest, 'Dismiss').click()
  await button(guest, 'Send message').click()
  await expect(input).toHaveValue('')
  await expect(host.getByText(/Can an owl/)).toBeVisible()
  expect((await read()).rounds[0].chat).toHaveLength(1)
  const choice = pick(guest, 'Hollis Owl')
  await choice.press('Enter')
  await expect(choice).toHaveAttribute('aria-pressed', 'true')
  await openCard(guest, 'Hollis Owl')
  await button(guest, 'View stats for Hollis Owl').click()
  await expect(guest.getByRole('dialog')).toBeVisible()
  await guest.goBack()
  await expect(guest.getByRole('dialog')).toHaveCount(0)
  await expect(guest.locator('.matchup').getByRole('button', { name: 'More about Hollis Owl', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(choice).toHaveAttribute('aria-pressed', 'true')
})

test('a bio holds the reveal through resolution and refresh for players and spectators', async ({ table }) => {
  const host = await table.seat({ username: 'Selby' })
  const writer = await table.seat({ guestName: 'Pip', phone: true })
  const viewer = await table.seat({ guestName: 'Lookout' })
  const { read } = await seed(table, 'HOLD', [host, writer], 'voting', { spectator: viewer })
  await openCard(writer, 'Pip Owl')
  await button(writer, 'Edit Pip Owl').click()
  const editor = writer.getByRole('dialog', { name: 'Edit combatant' })
  await editor.getByLabel('Bio').fill('Retired after a narrow escape.')
  await expect(editor.getByText(/Waiting for an editing hold/)).toHaveCount(0)
  await pick(host, 'Selby Owl').click()
  await button(host, /Confirm .* as winner/).click()
  const reveal = button(host, 'Reveal Round 2')
  await expect(host.getByText(/Pip is editing/)).toBeVisible()
  await expect(reveal).toBeDisabled()
  const game = await read()
  const next = { id: 'next', number: 2, picks: {}, winner: null, createdAt: Date.now(),
    combatants: game.players.map(p => game.combatants[p.id][1]), arena: null }
  const params = { p_id: game.id, p_expected_revision: game._revision,
    p_data: { ...game, phase: 'voting', currentRound: 2, rounds: [...game.rounds, next] } }
  const blocked = await api.rpc('eights_save_room_authorized', params).setHeader('x-eights-session', table.actor(host).token)
  expect(blocked.error?.message).toContain('still editing')
  const unauthorized = await api.rpc('eights_override_reveal', params).setHeader('x-eights-session', table.actor(writer).token)
  expect(unauthorized.error?.message).toContain('Game host required')
  await host.reload()
  await expect(host.getByText(/Pip is editing/)).toBeVisible()
  await button(host, /Reveal anyway/).click()
  await expect(reveal).toBeDisabled()
  for (const page of [host, viewer]) {
    await button(page, 'Review').click()
    const dialog = page.getByRole('dialog', { name: 'Game review' })
    await dialog.getByRole('button', { name: 'Bring Pip Owl to the front' }).press('Enter') // lost, so it stands at the side
    await dialog.getByRole('button', { name: 'More about Pip Owl', exact: true }).click()
    await expect(page.getByText(/Pip Fox/)).toHaveCount(0)
    await dialog.getByRole('button', { name: 'View stats for Pip Owl' }).click()
    await expect(page.getByRole('dialog', { name: 'Combatant stats' })).toBeVisible()
    await page.goBack()
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Close' }).click()
  }
  await expect(editor.getByLabel('Bio')).toHaveValue('Retired after a narrow escape.')
  await editor.getByRole('button', { name: 'Save changes' }).click()
  await expect(editor).toHaveCount(0)
  await openCard(host, 'Pip Owl')
  await expect(host.getByText(/Retired after/)).toBeVisible()
  await expect(reveal).toBeEnabled()
  expect((await read()).rounds).toHaveLength(1)
  await reveal.click()
  for (const page of [host, writer, viewer]) await expect(text(page, 'Pip Fox')).toBeVisible()
  await pick(host, 'Selby Fox').click()
  await button(host, /Confirm .* as winner/).click()
  await openCard(writer, 'Pip Fox')
  await button(writer, 'View stats for Pip Fox').click()
  await button(writer, 'Edit in this round').click()
  await editor.getByLabel('Bio').fill('Still writing')
  await expect(host.getByText(/Pip is editing/)).toBeVisible()
  host.once('dialog', dialog => dialog.accept())
  await button(host, /Reveal anyway/).click()
  await expect(text(viewer, 'Pip Bear')).toBeVisible()
  await expect(editor.getByLabel('Bio')).toHaveValue('Still writing')
  await expect(editor.getByRole('button', { name: 'Save changes' })).toBeDisabled()
})

test('a host can inspect recovery by keyboard and cancel revocation', async ({ table }) => {
  const host = await table.seat({ username: 'Halley' })
  const guest = await table.seat({ guestName: 'Juniper', phone: true })
  await seed(table, 'KEYS', [host, guest], 'voting')
  let revoked = false
  await host.route('**/rpc/eights_revoke_guest_recovery', route => {
    revoked = true
    return route.fulfill({ json: true })
  })
  const opener = button(host, /Juniper.*rejoin options/)
  await opener.press('Enter')
  const revoke = button(host, 'Revoke recovery access')
  await expect(revoke).toBeVisible()
  const confirmation = host.waitForEvent('dialog')
  const press = revoke.press('Enter')
  const dialog = await confirmation
  const message = dialog.message()
  await dialog.dismiss()
  await press
  expect(message).toContain('Juniper')
  await revoke.press('Escape')
  await expect(opener).toBeFocused()
  await expect(revoke).toHaveCount(0)
  expect(revoked).toBe(false)
})
