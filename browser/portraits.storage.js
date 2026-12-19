import { expect } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { api, button, capture, ok, seed, test, text } from './live-fixtures.js'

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
const tool = (page, name) => editor(page).getByRole('button', { name, exact: true })
const isOpen = page => expect(page.locator('iframe[title="Eights Portrait Editor"]:not([inert])')).toBeVisible({ timeout: 30_000 })
async function openEditor(page, name) {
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
const portraitOf = (page, name) => page.locator('.combatant-card').filter({ hasText: name }).locator('img[data-loaded=true]')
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
  const voterNames = host.getByText(table.actor(voter).name, { exact: true })
  const namesBefore = await voterNames.count()
  await voter.getByRole('button', { name, exact: true }).tap()
  await expect(voter.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true')
  // A tapped button springs back for a moment; measure the settled layout.
  const settled = page => page.waitForFunction(() => !document.getAnimations().some(a => a.playState === 'running' && a.effect.getComputedTiming().endTime < Infinity))
  const controls = async page => await settled(page) && page.locator('button:visible').evaluateAll(all => all.map(b => [b.innerText, ...Object.values(b.getBoundingClientRect().toJSON()).map(Math.round)]))
  await expect(voterNames).toHaveCount(namesBefore + 1) // the vote has arrived
  const before = [await controls(host), await controls(voter)]
  await finish(artist, 'Submit', 'Portrait submitted')
  for (const page of [host, voter]) await expect(portraitOf(page, name)).toBeVisible()
  expect([await controls(host), await controls(voter)]).toEqual(before)
  await expect(voter.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(await host.evaluate(() => window.unchanged)).toBe(true)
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
  await button(host, name).first().click()
  await button(host, 'Confirm win ✓').click()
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
  await finish(artist, 'Save for later', 'Saved for later')
  await button(artist, 'Keep drawing').click()

  const second = await browser.newPage({ baseURL, viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true,
    storageState: { cookies: [], origins: [{ origin: baseURL, localStorage: [{ name: 'eights_session_token', value: owner.token }] }] } })
  try {
    await game.enter(second)
    await openEditor(second, name)
    await isOpen(second)
    await tool(second, 'Layers').tap()
    await expect(editor(second).locator('#layers').getByText('Drawing')).toBeVisible()
    await expect(editor(second).locator('#layers').getByText('Layer 0')).toBeVisible()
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
  await button(host, name).first().click()
  await button(host, 'Confirm win ✓').click()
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
    for (const page of [host, voter]) await expect(portraitOf(page, name)).toBeVisible()
    if (result === 'win') {
      await button(host, name).first().click()
      await button(host, 'Confirm win ✓').click()
    } else {
      await button(host, /Declare draw/).click()
      await button(host, /^Next/).click()
      await button(host, /Neither advances/).click()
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
