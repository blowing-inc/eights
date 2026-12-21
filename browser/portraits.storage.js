import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { expect } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { api, button, capture, ok, openCard, pick, seed, test, text } from './live-fixtures.js'
import { bracketTable, career } from './bracket-live.js'

// Runs against the isolated stack with Storage and the real portraits function.
const url = 'http://supabase_kong_' + process.env.EIGHTS_STACK + ':8000'
const as = actor => createClient(url, process.env.SUPABASE_ANON_KEY,
  { auth: { persistSession: false }, global: { headers: { 'x-eights-session': actor.token } } })
const submitted = id => ok(api.from('combatant_portraits').select('id, image_path').eq('combatant_id', id).order('submitted_at'))
const ask = (actor, combatantId) => fetch(url + '/functions/v1/portraits', {
  method: 'POST', headers: { 'content-type': 'application/json', apikey: process.env.SUPABASE_ANON_KEY, authorization: 'Bearer ' + process.env.SUPABASE_ANON_KEY },
  body: JSON.stringify({ action: 'open', token: actor.token, combatantId }),
}).then(async r => ({ status: r.status, ...await r.json() }))

const editor = page => page.frameLocator('iframe[title="Eights Portrait Editor"]')
const tool = (page, name) => editor(page).getByRole('button', ['Background', 'Frame'].includes(name) ? { name: new RegExp(`^${name} `) } : { name, exact: true })
const isOpen = page => expect(page.locator('iframe[title="Eights Portrait Editor"]:not([inert])')).toBeVisible({ timeout: 30_000 })
async function openEditor(page, name) {
  await openCard(page, name)
  await button(page, 'View record for ' + name).click()
  await button(page, '✏️ Draw portrait').click()
}
// Real touch events, as a finger would send them.
async function stroke(page, points) {
  const box = await editor(page).locator('#stage').boundingBox()
  const r = Math.min(box.width, box.height) / 2
  const at = ([x, y]) => [{ x: box.x + box.width / 2 + x * r, y: box.y + box.height / 2 + y * r }]
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(points[0]) })
  for (const point of points.slice(1)) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(point) })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}
const circle = radius => Array.from({ length: 49 }, (_, i) => [radius * Math.cos(i / 24 * Math.PI), radius * Math.sin(i / 24 * Math.PI)])
async function drawFace(page, color = 'Red') {
  await tool(page, 'Black').tap()
  await stroke(page, circle(.6))
  await tool(page, color).tap()
  await tool(page, 'Fill').tap()
  await stroke(page, [[0, 0]])
}
async function finish(page, action, title) {
  await tool(page, action).tap()
  await expect(page.getByRole('heading', { name: title })).toBeVisible({ timeout: 30_000 })
}
const done = page => button(page, 'Done').click()
// A live matchup card, once open, or a card in the resolved round.
const portraitOf = (page, name) => page.locator('.matchup-card, .combatant-card').filter({ hasText: name }).locator('img[data-loaded=true]')
const pixels = (page, src) => page.evaluate(async src => {
  const image = await createImageBitmap(await (await fetch(src)).blob())
  const canvas = new OffscreenCanvas(image.width, image.height), x = canvas.getContext('2d')
  x.drawImage(image, 0, 0)
  return { width: image.width, data: Array.from(x.getImageData(0, 0, image.width, image.height).data) }
}, src)

async function voting(table, settings, hostClock = 0) {
  const code = 'A' + Math.random().toString(36).slice(2, 7).toUpperCase()
  const host = await table.seat({ username: 'host' + code })
  if (hostClock) await host.addInitScript(skew => { const now = Date.now; Date.now = () => now() + skew }, hostClock)
  const artist = await table.seat({ guestName: 'Artist' + code, phone: true })
  const voter = await table.seat({ guestName: 'Voter' + code, phone: true })
  const id = code + table.actor(artist).id + '0'
  const name = 'Artist' + code + ' Owl'
  await ok(as(table.actor(artist)).from('combatants').insert({ id, name, owner_id: table.actor(artist).id, owner_name: 'Artist', status: 'stashed' }))
  const fetched = []
  for (const page of [host, voter]) page.on('request', request => fetched.push(request.url()))
  const game = await seed(table, code, [host, artist, voter], 'voting', { settings })
  return { host, artist, voter, id, name, game, fetched, owner: table.actor(artist) }
}

test('a portrait drawn during a vote reaches everyone without disturbing it', async ({ table }) => {
  const { host, artist, voter, id, name, game, fetched, owner } = await voting(table)
  await artist.addInitScript(() => { if (window !== window.parent) { window.heard = []; addEventListener('message', e => window.heard.push(JSON.stringify(e.data))) } })
  await artist.reload()
  await openEditor(artist, name)
  await isOpen(artist)
  await drawFace(artist)
  await capture(artist, 'Drawing on a phone')
  await finish(artist, 'Save for later', 'Saved for later')
  await capture(artist, 'Saved for later')

  // Private: no public row, and nobody else can open it or learn about it.
  expect(await submitted(id)).toEqual([])
  expect((await ask(owner, id)).version).toBe(1)
  for (const page of [host, voter]) expect(await ask(table.actor(page), id)).toEqual({ status: 403, error: 'not_owner' })
  const hint = await artist.frames().find(f => f.url().includes('portrait-editor')).evaluate(() => window.heard.join())
  expect(hint).toContain('"open"')
  expect(hint).not.toContain(owner.token)

  await button(artist, 'Keep drawing').click()
  await host.evaluate(() => { window.unchanged = true })
  await pick(voter, name).tap()
  await expect(pick(voter, name)).toHaveAttribute('aria-pressed', 'true')
  // A tapped button springs back for a moment; measure the settled layout.
  const settled = page => page.waitForFunction(() => !document.getAnimations().some(a => a.playState === 'running' && a.effect.getComputedTiming().endTime < Infinity))
  const controls = async page => await settled(page) && page.locator('button:visible').evaluateAll(all => all.map(b => [b.innerText, ...Object.values(b.getBoundingClientRect().toJSON()).map(Math.round)]))
  await expect(host.getByText('1 of 3 picked')).toBeVisible() // the vote has arrived
  const before = [await controls(host), await controls(voter)]
  await finish(artist, 'Submit', 'Portrait submitted')
  for (const page of [host, voter]) await expect(page.locator('.matchup-drawn')).toBeVisible()
  expect([await controls(host), await controls(voter)]).toEqual(before)
  await expect(pick(voter, name)).toHaveAttribute('aria-pressed', 'true')
  expect(await host.evaluate(() => window.unchanged)).toBe(true)
  for (const page of [host, voter]) {
    await openCard(page, name)
    await expect(portraitOf(page, name)).toBeVisible()
  }
  await done(artist)
  await button(artist, 'Close record').click()
  await capture(voter, 'Voting with a portrait')

  // The card image is a lossless 512 PNG without a light halo inside the outline.
  const [first] = await submitted(id)
  const card = await pixels(artist, '/storage/v1/object/public/portraits/' + first.image_path)
  expect(card.width).toBe(512)
  let light = 0
  for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
    if (Math.hypot(x - 256, y - 256) < 256 * .6 && card.data[(y * 512 + x) * 4 + 1] > 60) light++
  }
  expect(light).toBe(0)

  // The host resolves the round while the owner is drawing again.
  await openEditor(artist, name)
  await isOpen(artist)
  await tool(artist, 'Yellow').tap()
  await tool(artist, 'Fill').tap()
  await stroke(artist, [[.9, .9]])
  await pick(host, name).click()
  await button(host, /Confirm .* as winner/).click()
  await expect.poll(async () => Boolean((await game.read()).rounds[0].winner)).toBe(true)
  await isOpen(artist)
  await finish(artist, 'Submit', 'Portrait submitted')
  await done(artist)

  // The resolved round keeps the earlier image, with a switch to the current one.
  for (const page of [host, voter]) {
    const then = page.getByRole('button', { name: new RegExp('^Then\\. Show ' + name) })
    await expect(then).toBeVisible()
    const image = portraitOf(page, name)
    await expect(image).toHaveAttribute('src', new RegExp(first.image_path))
    await then.click()
    await expect(page.getByRole('button', { name: new RegExp('^Now\\. Show ' + name) })).toBeVisible()
    await expect(image).not.toHaveAttribute('src', new RegExp(first.image_path))
  }
  await capture(voter, 'Then and Now')
  expect(await submitted(id)).toHaveLength(2)
  expect(fetched.filter(u => /portrait-editor|PortraitEditor|portraitApi|portrait-drawings|\.psd/.test(u))).toEqual([])
})

test('a drawing moves between devices, and a newer save is never overwritten silently', async ({ table, browser, baseURL }) => {
  const { artist, id, name, game, owner } = await voting(table)
  await openEditor(artist, name)
  await isOpen(artist)
  await drawFace(artist)
  await tool(artist, 'Layers').tap()
  await editor(artist).locator('#layers').getByTitle(/New Layer/i).first().tap()
  await stroke(artist, [[0, -.95], [0, -.95]])
  await tool(artist, 'Pen').tap()
  await tool(artist, 'Blue').tap()
  await stroke(artist, [[-.3, 0], [.3, 0]])
  await tool(artist, 'Background').tap()
  await tool(artist, 'Night background').tap()
  await tool(artist, 'Frame').tap()
  await tool(artist, 'Gold circle frame').tap()
  // Saving finishes a move that is still open.
  await tool(artist, 'Select').tap()
  await tool(artist, 'Whole layer').tap()
  await stroke(artist, [[0, -.4], [0, -.1]])
  await finish(artist, 'Save for later', 'Saved for later')
  await button(artist, 'Keep drawing').click()

  const second = await browser.newPage({ baseURL, viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true,
    storageState: { cookies: [], origins: [{ origin: baseURL, localStorage: [{ name: 'eights_session_token', value: owner.token }] }] } })
  try {
    await game.enter(second)
    await openEditor(second, name)
    await isOpen(second)
    await tool(second, 'Layers').tap()
    await expect(editor(second).locator('#layers').locator('.kl-layer')).toHaveCount(4)
    for (const layer of ['Frame · Gold circle', 'Layer 1', 'Drawing', 'Background']) await expect(editor(second).locator('#layers').getByText(layer)).toBeVisible()
    await tool(second, 'Background').tap()
    await expect(tool(second, 'Night background')).toHaveAttribute('aria-pressed', 'true')
    await capture(second, 'Reopened on a tablet')
    await finish(second, 'Submit', 'Portrait submitted')
    await done(second)

    // The first device still has version 1 open.
    await finish(artist, 'Submit', 'A newer drawing is saved')
    await capture(artist, 'Conflict')
    expect(await submitted(id)).toHaveLength(1)
    await button(artist, 'Back to drawing').click()
    await finish(artist, 'Submit', 'A newer drawing is saved')
    await button(artist, 'Replace it with mine').click()
    await expect(artist.getByRole('heading', { name: 'Portrait submitted' })).toBeVisible()

    // Both devices exported the same saved layers, so the pictures match.
    const [a, b] = await submitted(id)
    const [x, y] = await Promise.all([a, b].map(p => pixels(second, '/storage/v1/object/public/portraits/' + p.image_path)))
    expect(x.data).toEqual(y.data)
    // The stored card image is see-through outside the circle, and only there.
    expect([x.data[3], x.data[x.data.length - 1], x.data[(256 * 512 + 256) * 4 + 3]]).toEqual([0, 0, 255])

    // Reloading the newer one discards the local changes.
    await button(second, '✏️ Draw portrait').click()
    await isOpen(second)
    await button(artist, 'Keep drawing').click()
    await finish(artist, 'Save for later', 'Saved for later')
    await stroke(second, [[-.8, -.8], [-.7, -.8]])
    await finish(second, 'Save for later', 'A newer drawing is saved')
    await button(second, 'Discard mine and open the saved one').click()
    await isOpen(second)
    await finish(second, 'Save for later', 'Saved for later')
  } finally { await second.context().close() }
})

test('lost replies, stopped saves and a lost tab never lose or repeat work', async ({ table }) => {
  const { artist, id, name, owner } = await voting(table)
  await openEditor(artist, name)
  await isOpen(artist)
  await drawFace(artist)

  // The server saves, but its reply never arrives.
  let lose = true
  await artist.route('**/functions/v1/portraits', async route => {
    if (!lose || route.request().postDataJSON().action !== 'finish') return route.fallback()
    lose = false
    await route.fetch()
    await route.abort()
  })
  await finish(artist, 'Submit', 'Not saved')
  await capture(artist, 'Failed save')
  expect(await submitted(id)).toHaveLength(1)
  await button(artist, 'Try again').click()
  await expect(artist.getByRole('heading', { name: 'Portrait submitted' })).toBeVisible()
  expect(await submitted(id)).toHaveLength(1)
  await button(artist, 'Keep drawing').click()

  // Stop while the upload is waiting. The saved drawing stays as it was.
  let release
  const held = new Promise(resolve => { release = resolve })
  await artist.route('**/storage/v1/object/upload/**', async route => { await held; await route.continue() })
  await tool(artist, 'Sky').tap()
  await tool(artist, 'Fill').tap()
  await stroke(artist, [[0, 0]])
  await capture(artist, 'Recolored')
  await tool(artist, 'Submit').tap()
  await button(artist, 'Stop').click()
  release()
  await isOpen(artist)
  expect((await ask(owner, id)).version).toBe(1)
  expect(await submitted(id)).toHaveLength(1)
  await artist.unrouteAll({ behavior: 'wait' })

  // The copy on this device brings the drawing back after a reload.
  artist.on('dialog', dialog => dialog.accept())
  await artist.reload()
  await expect(artist.getByRole('heading', { name: 'Restore your drawing?' })).toBeVisible({ timeout: 30_000 })
  await capture(artist, 'Restore')
  await button(artist, 'Restore it').click()
  await isOpen(artist)
  await finish(artist, 'Submit', 'Portrait submitted')
  const images = await submitted(id)
  expect(images).toHaveLength(2)
  const restored = await pixels(artist, '/storage/v1/object/public/portraits/' + images[1].image_path)
  expect(restored.data.slice((256 * 512 + 256) * 4, (256 * 512 + 256) * 4 + 3)).toEqual([99, 200, 242])
  await done(artist)
  await button(artist, '✏️ Draw portrait').click()
  await isOpen(artist) // nothing left to restore
})

test('the next game starting mid-drawing keeps the drawing for later', async ({ table }) => {
  const { host, artist, id, name, owner } = await voting(table, { rosterSize: 1 })
  await openEditor(artist, name)
  await isOpen(artist)
  await drawFace(artist)
  await pick(host, name).click()
  await button(host, /Confirm .* as winner/).click()
  await expect(button(host, /Next Game/)).toBeVisible()
  await isOpen(artist) // the result does not interrupt
  await tool(artist, 'Sky').tap()
  await tool(artist, 'Fill').tap()
  await stroke(artist, [[0, 0]])
  await button(host, /Next Game/).click()

  // The game moves everyone on. Nothing was saved or published for the artist.
  await expect(artist.locator('iframe')).toHaveCount(0)
  await expect(text(artist, name).first()).toBeVisible()
  await capture(artist, 'Moved to the next game')
  expect((await ask(owner, id)).version).toBe(0)
  expect(await submitted(id)).toEqual([])

  await artist.getByPlaceholder('Combatant 1').click()
  await button(artist, new RegExp(name)).click()
  await expect(artist.getByText(/Draft saved/)).toBeVisible({ timeout: 10_000 })
  await button(artist, /Lock in my 1/).click()
  await button(artist, 'Draw ' + name).click()
  await button(artist, 'Restore it').click()
  await isOpen(artist)
  await finish(artist, 'Submit', 'Portrait submitted')
  const [image] = await submitted(id)
  const card = await pixels(artist, '/storage/v1/object/public/portraits/' + image.image_path)
  expect(card.data.slice((256 * 512 + 256) * 4, (256 * 512 + 256) * 4 + 3)).toEqual([99, 200, 242])
})

for (const [clock, skew, result] of [['ahead', 3600_000, 'win'], ['behind', -3600_000, 'draw']]) {
  test(`a ${result} resolved on a device with its clock ${clock} keeps the portrait from that time`, async ({ table }) => {
    const { host, artist, voter, id, name, game } = await voting(table, {}, skew)
    await openEditor(artist, name)
    await isOpen(artist)
    await drawFace(artist)
    await finish(artist, 'Submit', 'Portrait submitted')
    const [first] = await submitted(id)
    for (const page of [host, voter]) {
      await openCard(page, name)
      await expect(portraitOf(page, name)).toBeVisible()
    }
    if (result === 'win') {
      await pick(host, name).click()
      await button(host, /Confirm .* as winner/).click()
    } else {
      await button(host, /Declare draw/).click()
      await button(host, /^Next/).click()
      await button(host, /Neither advances|No one advances/).click()
    }
    await expect.poll(async () => Boolean((await game.read()).rounds[0].serverResolvedAt)).toBe(true)
    const [round] = (await game.read()).rounds
    expect(Math.abs(round.resolvedAt - round.serverResolvedAt)).toBeGreaterThan(3000_000) // the host's clock really was wrong
    // The image was there at the time, so nothing says it came later.
    for (const page of [host, voter]) await expect(page.locator('.portrait-time')).toHaveCount(0)

    await button(artist, 'Keep drawing').click()
    await isOpen(artist)
    await tool(artist, 'Yellow').tap()
    await tool(artist, 'Fill').tap()
    await stroke(artist, [[.9, .9]])
    await finish(artist, 'Submit', 'Portrait submitted')
    for (const page of [host, voter]) {
      await expect(page.getByRole('button', { name: new RegExp('^Then\\. Show ' + name) })).toBeVisible()
      await expect(portraitOf(page, name)).toHaveAttribute('src', new RegExp(first.image_path))
    }
  })
}

const opened = (page, name) => page.getByRole('button', { name, exact: true })
const held = page => page.getByRole('img', { name: 'Your new drawing' })

test('a combatant drawn before it is created keeps its image and layers', async ({ table }) => {
  const code = 'W' + Math.random().toString(36).slice(2, 7).toUpperCase(), name = 'Sketch ' + code
  const page = await table.seat({ username: 'maker' + code, phone: true })
  const mine = () => ok(api.from('combatants').select('id, status').eq('owner_id', table.actor(page).id))
  await page.goto('/')
  await button(page, /The Workshop/).click()
  await button(page, '+ New combatant').click()
  await opened(page, '✏️ Draw portrait').click()
  await isOpen(page)
  await drawFace(page)
  await tool(page, 'Done').tap()
  await expect(held(page)).toBeVisible()
  await capture(page, 'New combatant with a drawing')
  expect(await mine()).toEqual([])

  await page.getByPlaceholder('What is this fighter called?').fill(name)
  await button(page, 'Add to stash').click()
  await expect(text(page, name)).toBeVisible()
  const [{ id, status }] = await mine()
  expect(status).toBe('stashed')
  await expect.poll(async () => (await submitted(id)).length, { timeout: 30_000 }).toBe(1)
  expect((await ask(table.actor(page), id)).version).toBe(1)
  await expect(page.locator('.portrait img[data-loaded=true]')).toBeVisible()

  // The form opens the same layers. Canceling leaves the saved drawing as it was.
  await button(page, 'Edit').click()
  await opened(page, '✏️ Draw portrait').click()
  await isOpen(page)
  await tool(page, 'Sky').tap()
  await tool(page, 'Fill').tap()
  await stroke(page, [[0, 0]])
  await tool(page, 'Done').tap()
  await expect(held(page)).toBeVisible()
  page.once('dialog', dialog => dialog.accept())
  await button(page, 'Cancel').click()
  await expect(text(page, name)).toBeVisible()
  expect((await ask(table.actor(page), id)).version).toBe(1)

  await button(page, 'Edit').click()
  await opened(page, '✏️ Draw portrait').click()
  await isOpen(page)
  await tool(page, 'Sky').tap()
  await tool(page, 'Fill').tap()
  await stroke(page, [[0, 0]])
  await tool(page, 'Done').tap()
  await expect(held(page)).toBeVisible()
  await capture(page, 'Editing with a new drawing')
  await button(page, 'Save').click()
  await expect.poll(async () => (await submitted(id)).length, { timeout: 30_000 }).toBe(2)
  const center = async path => (await pixels(page, '/storage/v1/object/public/portraits/' + path)).data.slice((256 * 512 + 256) * 4, (256 * 512 + 256) * 4 + 3)
  const [first, second] = await submitted(id)
  expect(await center(second.image_path)).toEqual([99, 200, 242]) // the new fill, inside the first outline
  expect(await center(first.image_path)).not.toEqual([99, 200, 242])
})

test('draft drawings reach the stash and the revealed round', async ({ table }) => {
  const code = 'D' + Math.random().toString(36).slice(2, 7).toUpperCase()
  const host = await table.seat({ username: 'host' + code })
  const artist = await table.seat({ username: 'artist' + code, phone: true })
  const game = await seed(table, code, [host, artist], 'draft', { settings: { rosterSize: 1 } })
  const actor = table.actor(artist)
  const mine = () => ok(api.from('combatants').select('id, name, status').eq('owner_id', actor.id).order('name'))
  const drawSlot = async () => {
    await button(artist, 'Draw portrait for combatant 1').click()
    await isOpen(artist)
    await drawFace(artist)
    await tool(artist, 'Done').tap()
    await expect(held(artist)).toBeVisible()
  }
  await drawSlot()
  await artist.getByPlaceholder('Combatant 1').fill('A stashed ' + code)
  await capture(artist, 'Draft slot with a drawing')
  await artist.getByTitle('Clear this entry').click()
  await button(artist, /Stash it/).click()
  await expect(artist.getByPlaceholder('Combatant 1')).toHaveValue('')
  const [stashed] = await mine()
  expect(stashed.status).toBe('stashed')
  await expect.poll(async () => (await submitted(stashed.id)).length, { timeout: 30_000 }).toBe(1)

  await drawSlot()
  await artist.getByPlaceholder('Combatant 1').fill('B drafted ' + code)
  await host.getByPlaceholder('Combatant 1').fill('C rival ' + code)
  await button(host, /Lock in my 1/).click()
  expect(JSON.stringify(await game.read())).not.toMatch(/psd|portrait/)
  // The last lock moves everyone on at once. The drawing still arrives.
  // Locking just after someone else can need a second try, which keeps the drawing.
  await expect(async () => {
    if (await button(artist, 'Dismiss').isVisible()) await button(artist, 'Dismiss').click()
    if (await button(artist, /Lock in my 1/).isVisible()) await button(artist, /Lock in my 1/).click({ timeout: 2000 })
    await expect(button(host, /Begin Round 1/)).toBeVisible({ timeout: 3000 })
  }).toPass({ timeout: 30_000 })
  await button(host, /Begin Round 1/).click()
  const drafted = (await game.read()).combatants[actor.id][0]
  await expect.poll(async () => (await submitted(drafted.id)).length, { timeout: 30_000 }).toBe(1)
  for (const page of [host, artist]) {
    await openCard(page, drafted.name)
    await expect(portraitOf(page, drafted.name)).toBeVisible()
  }
  expect((await ask(actor, drafted.id)).version).toBe(1)
  expect((await ask(table.actor(host), drafted.id)).error).toBe('not_owner')
  expect((await submitted(stashed.id))).toHaveLength(1)
  expect(await mine()).toHaveLength(2)
})

test('a bracket portrait upload can fail and retry without revealing its maker', async ({ table }) => {
  const host = await table.seat({ username: 'PortraitHost' })
  const artist = await table.seat({ username: 'PortraitMaker', phone: true })
  const bracket = bracketTable(table, 'INKP')
  await bracket.create([host, artist], { fieldSize: 4, arenaCount: 2, revealField: 'meet' })
  await bracket.act(host, 'start_draft')
  await bracket.enter(artist)
  const form = artist.getByRole('region', { name: 'Combatant 1' })
  await form.getByLabel('Combatant 1 name').fill('Hidden Portrait')
  await button(artist, 'Draw portrait for combatant 1').click()
  await isOpen(artist)
  await drawFace(artist)
  await tool(artist, 'Done').tap()
  await expect(held(artist)).toBeVisible()
  await artist.route('**/storage/v1/object/upload/**', route => route.abort('internetdisconnected'))
  await form.getByRole('button', { name: 'Submit', exact: true }).click()
  await expect(artist.getByRole('alert').filter({ hasText: 'portrait is not' })).toBeVisible({ timeout: 30_000 })
  const entry = (await bracket.view(artist)).draft.mine.find(s => s.entry?.name === 'Hidden Portrait').entry
  expect(await submitted(entry.id)).toEqual([])
  await artist.unrouteAll({ behavior: 'wait' })
  await button(artist, 'Try again').click()
  const ownPortraits = () => ok(as(table.actor(artist)).from('combatant_portraits').select('id,submitted_by').eq('combatant_id', entry.id))
  await expect.poll(async () => (await ownPortraits()).length, { timeout: 30_000 }).toBe(1)
  expect((await ownPortraits())[0].submitted_by).toBe(table.actor(artist).id)
  expect(await submitted(entry.id)).toEqual([])
  expect(JSON.stringify(await bracket.view(null))).not.toContain('Hidden Portrait')
  await artist.reload()
  expect((await bracket.view(artist)).draft.mine.some(s => s.entry?.id === entry.id)).toBe(true)
  expect((await ownPortraits()).length).toBe(1)
  await bracket.fill([host, artist])
  await bracket.act(host, 'approve_all')
  await bracket.act(host, 'begin_opening')
  await bracket.act(host, 'skip_opening')
  for (let i = 0; i < 3; i++) await bracket.playNext(host, round => ({ winnerId: (round.combatants.find(c => c.id === entry.id) || round.combatants[0]).id }))
  const review = await bracket.view(host)
  expect(review.championship.champions[0].id).toBe(entry.id)
  expect(await career(entry.id)).toMatchObject({ wins: 0, losses: 0, status: 'stashed' })
  await bracket.act(host, 'publish')
  const history = await bracket.view(null)
  expect(history.championship.champions[0].id).toBe(entry.id)
  expect(history.rounds.filter(r => r.winner?.id === entry.id)).toHaveLength(2)
  expect(await career(entry.id)).toMatchObject({ wins: 2, losses: 0, status: 'published' })
  const original = await ok(api.from('combatants').select('owner_id').eq('id', entry.id).single())
  expect(original.owner_id).toBe(table.actor(artist).id)
  expect(await submitted(entry.id)).toHaveLength(1)
})

test('large brackets retain long entries and artwork across abandoned sessions', async ({ table }) => {
  for (const size of [16, 32]) {
    const host = await table.seat({ username: 'LargeHost' + size })
    const artist = await table.seat({ username: 'LargeArtist' + size, phone: true })
    const bracket = bracketTable(table, size === 16 ? 'SIXT' : 'THIR')
    await bracket.create([host, artist], { fieldSize: size, arenaCount: 2, revealField: 'meet' })
    await bracket.act(host, 'start_draft')
    await bracket.enter(artist)
    const form = artist.getByRole('region', { name: 'Combatant 1', exact: true })
    const name = 'Painted contender ' + size
    const bio = ('A long story of rain, wagers, and unlikely victories. ').repeat(35).trim()
    await form.getByLabel('Combatant 1 name').fill(name)
    await form.getByLabel('Bio (optional)').fill(bio)
    await form.getByRole('button', { name: 'Draw portrait for combatant 1', exact: true }).click()
    await isOpen(artist)
    await drawFace(artist)
    await tool(artist, 'Done').tap()
    await expect(held(artist)).toBeVisible()
    await form.getByRole('button', { name: 'Submit', exact: true }).click()
    await expect(form.getByText('Submitted', { exact: true })).toBeVisible()
    const entry = (await bracket.view(artist)).draft.mine.find(s => s.entry?.name === name).entry
    const own = () => ok(as(table.actor(artist)).from('combatant_portraits').select('id').eq('combatant_id', entry.id))
    await expect.poll(async () => (await own()).length, { timeout: 30_000 }).toBe(1)
    expect(await submitted(entry.id)).toEqual([])
    await artist.goto('about:blank')
    await bracket.enter(artist)
    expect((await bracket.view(artist)).draft.mine.find(s => s.entry?.id === entry.id).entry.bio).toBe(bio)
    expect(JSON.stringify(await bracket.view(null))).not.toContain(name)
    // Populate every assignment with distinct table stories. Submit real, distinct
    // canvas portraits through the same signed upload API as the editor.
    const names = ['Clockwork Badger', 'Captain Thistle', 'Moth Librarian', 'Copper Ghost', 'Pancake Oracle', 'Rooftop Whale', 'Velvet Cyclone', 'Marble Fox']
    const entries = [{ id: entry.id, name, bio, owner: table.actor(artist).id }]
    const psd = gunzipSync(readFileSync('/app/browser/portrait-one-layer.psd.gz'))
    let sequence = 0
    for (const page of [host, artist]) {
      const actor = table.actor(page)
      let painted = page === artist ? 1 : 0
      for (const slot of (await bracket.view(page)).draft.mine.filter(s => s.status === 'open')) {
        const n = sequence++
        const title = `${names[n % names.length]} of ${size}-${n}`
        const story = (`${title} remembers the old arena, its noisy crowd, and the promise made after round ${n + 1}. `).repeat(9).trim()
        const view = await bracket.act(page, 'submit_slot', { slotId: slot.slotId, work: { name: title, bio: story, houseRules: '', sourceId: null } })
        const saved = view.draft.mine.find(s => s.slotId === slot.slotId).entry
        if (slot.kind !== 'combatant') continue
        entries.push({ id: saved.id, name: title, bio: story, owner: actor.id })
        if (painted >= size / 4) continue
        const png = Buffer.from(await page.evaluate(async index => {
          const canvas = document.createElement('canvas'); canvas.width = canvas.height = 512
          const c = canvas.getContext('2d')
          c.fillStyle = `hsl(${index * 43 % 360} 65% 45%)`; c.fillRect(0, 0, 512, 512)
          c.fillStyle = '#f5d879'; c.beginPath(); c.arc(256, 250, 130 + index % 45, 0, Math.PI * 2); c.fill()
          c.fillStyle = '#20243d'; c.font = 'bold 100px sans-serif'; c.fillText(String(index + 1), 195, 285)
          return Array.from(new Uint8Array(await (await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))).arrayBuffer()))
        }, n))
        const request = { token: actor.token, combatantId: saved.id, requestId: randomUUID(), submit: true, expectedVersion: 0 }
        const call = action => fetch(url + '/functions/v1/portraits', { method: 'POST', headers: { 'content-type': 'application/json', apikey: process.env.SUPABASE_ANON_KEY, authorization: 'Bearer ' + process.env.SUPABASE_ANON_KEY }, body: JSON.stringify({ ...request, action }) }).then(r => r.json())
        const begun = await call('begin')
        expect(begun.uploads).toBeTruthy()
        for (const [link, bytes, type] of [[begun.uploads.psd, psd, 'image/vnd.adobe.photoshop'], [begun.uploads.png, png, 'image/png']]) {
          await ok(api.storage.from('portrait-drawings').uploadToSignedUrl(link.path, link.token, new Blob([bytes], { type }), { contentType: type }))
        }
        expect((await call('finish')).version).toBe(1)
        painted++
      }
    }
    expect(entries).toHaveLength(size)
    expect(await submitted(entry.id)).toEqual([])
    await bracket.act(host, 'approve_all')
    await bracket.act(host, 'begin_opening')
    await bracket.act(host, 'skip_opening')
    const expected = []
    const totals = new Map(entries.map(e => [e.id, { wins: 0, losses: 0 }]))
    for (let i = 0; i < size - 1; i++) {
      const round = await bracket.startNext(host)
      const winner = round.combatants.find(c => c.id === entry.id) || round.combatants[0]
      const loser = round.combatants.find(c => c.id !== winner.id)
      totals.get(winner.id).wins++
      totals.get(loser.id).losses++
      expected.push({ id: round.id, winner: winner.id, arena: round.arena.id })
      await bracket.act(host, 'resolve', { roundId: round.id, winnerId: winner.id })
    }
    const review = await bracket.view(host)
    expect(review.championship.champions[0].id).toBe(entry.id)
    expect(await career(entry.id)).toMatchObject({ wins: 0, losses: 0, status: 'stashed' })
    await bracket.act(host, 'publish')
    const record = await bracket.view(null)
    expect(record.rounds).toHaveLength(size - 1)
    expect(record.championship.champions[0].id).toBe(entry.id)
    for (const item of expected) {
      const round = record.rounds.find(r => r.id === item.id)
      expect([round.winner.id, round.arena.id]).toEqual([item.winner, item.arena])
    }
    expect(await career(entry.id)).toMatchObject({ wins: Math.log2(size), losses: 0, status: 'published' })
    const portraits = await ok(api.from('combatant_portraits').select('combatant_id,image_path').in('combatant_id', entries.map(e => e.id)))
    expect(portraits.length).toBeGreaterThanOrEqual(size / 2)
    expect(new Set(portraits.map(p => p.image_path)).size).toBe(portraits.length)
    for (const item of entries) {
      const row = await ok(api.from('combatants').select('name,bio,owner_id,wins,losses,status').eq('id', item.id).single())
      expect(row).toMatchObject({ name: item.name, bio: item.bio, owner_id: item.owner, ...totals.get(item.id), status: 'published' })
    }
  }
})

test('a guest keeps a draft drawing after signing in to an account', async ({ table }) => {
  const code = 'L' + Math.random().toString(36).slice(2, 7).toUpperCase(), username = 'Wren' + code
  const account = await ok(api.rpc('eights_guest_session'))
  await ok(api.rpc('eights_register', { p_token: account.token, p_username: username, p_pin: '12345' }))
  const host = await table.seat({ username: 'host' + code })
  const guest = await table.seat({ guestName: 'Guest' + code, phone: true })
  const game = await seed(table, code, [host, guest], 'draft', { settings: { rosterSize: 1 } })
  await button(guest, 'Draw portrait for combatant 1').click()
  await isOpen(guest)
  await drawFace(guest)
  await tool(guest, 'Done').tap()
  await expect(held(guest)).toBeVisible()
  await guest.getByPlaceholder('Combatant 1').fill('Linked ' + code)
  await expect(guest.getByText(/Draft saved/)).toBeVisible({ timeout: 10_000 })

  await button(guest, /guest\)/).click()
  await button(guest, /Log in/).click()
  await guest.getByLabel('Username').fill(username)
  await button(guest, /Continue/).click()
  await expect(guest.getByRole('heading', { name: 'Enter your PIN' })).toBeVisible()
  await guest.keyboard.type('12345')
  await expect(guest.getByPlaceholder('Combatant 1')).toHaveValue('Linked ' + code, { timeout: 15_000 })
  await expect(held(guest)).toBeVisible()
  await guest.reload()
  await expect(guest.getByPlaceholder('Combatant 1')).toHaveValue('Linked ' + code)
  await expect(held(guest)).toBeVisible()
  await button(guest, /Lock in my 1/).click()
  await expect.poll(async () => (await game.read()).combatants[account.id]?.length, { timeout: 15_000 }).toBe(1)
  const { id } = (await game.read()).combatants[account.id][0]
  await expect.poll(async () => (await submitted(id)).length, { timeout: 30_000 }).toBe(1)
  expect((await ask(account, id)).version).toBe(1)
  expect((await ask(table.actor(guest), id)).error).toBe('not_owner')
})
