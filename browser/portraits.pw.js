import { expect, test } from '@playwright/test'

// The app with a stand-in server. portraits.storage.js covers the real one.
const button = (page, name) => page.getByRole('button', { name })
const players = ['Robin', 'Moss'].map((name, i) => ({ id: 'p' + i, name, color: '#73509c' }))
const fighters = players.map((p, i) => ({ id: 'f' + i, name: p.name + ' Owl', ownerId: p.id, ownerName: p.name, bio: 'Hoots.', wins: 0, losses: 0 }))
const room = { id: 'MOON', code: 'MOON', _revision: 1, host: 'p0', phase: 'voting', players, spectators: [], currentRound: 1,
  settings: { rosterSize: 1 }, createdAt: 1, combatants: { p0: [fighters[0]], p1: [fighters[1]] },
  rounds: [{ id: 'r1', number: 1, createdAt: 1, combatants: fighters, picks: {} }] }
const record = { ...fighters[0], owner_id: 'p0', owner_name: 'Robin', status: 'published' }
const portrait = (id, day) => ({ id, combatant_id: 'f0', image_path: id + '.png', submitted_at: '2026-01-0' + day, removed_at: null })
const picture = color => ({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><path fill="${color}" d="M0 0h512v512H0z"/></svg>` })

async function start(page, { images = [], url = '/?join=MOON', game = room, paged = false, prepare } = {}) {
  const server = { images, room: game, requests: [], lookups: 0, failing: false, sockets: [], joined: [] }
  prepare?.(server)
  page.on('request', request => server.requests.push(new URL(request.url()).pathname))
  // Accepts every Realtime channel so the app sees real subscribe and reconnect events.
  await page.routeWebSocket('**/realtime/**', socket => {
    server.sockets.push(socket)
    socket.onMessage(message => {
      const data = JSON.parse(message), isArray = Array.isArray(data)
      const [joinRef, ref, topic, event, payload] = isArray ? data : [data.join_ref, data.ref, data.topic, data.event, data.payload]
      const changes = (payload?.config?.postgres_changes || []).map((change, i) => ({ id: i + 1, ...change }))
      // Sends a row the way Realtime would, over the connection that asked for it.
      if (event === 'phx_join' && changes.some(change => change.table === 'combatant_portraits')) {
        server.joined.push(topic)
        server.push = record => {
          const change = { ids: [changes[0].id], data: { schema: 'public', table: 'combatant_portraits', type: 'INSERT', errors: null,
            commit_timestamp: record.submitted_at, columns: Object.keys(record).map(name => ({ name, type: 'text' })), record } }
          socket.send(JSON.stringify(isArray ? [null, null, topic, 'postgres_changes', change] : { topic, event: 'postgres_changes', payload: change, ref: null }))
        }
      }
      const reply = { status: 'ok', response: event === 'phx_join' ? { postgres_changes: changes } : {} }
      socket.send(JSON.stringify(isArray ? [joinRef, ref, topic, 'phx_reply', reply] : { join_ref: joinRef, ref, topic, event: 'phx_reply', payload: reply }))
      const ready = { extension: 'postgres_changes', status: 'ok', message: 'Subscribed to PostgreSQL', channel: topic.replace('realtime:', '') }
      if (event === 'phx_join' && changes.length) socket.send(JSON.stringify(isArray ? [null, null, topic, 'system', ready] : { topic, event: 'system', payload: ready, ref: null }))
    })
  })
  await page.route('**/storage/v1/object/public/portraits/*', route => route.fulfill(picture('#e0262b')))
  await page.route('**/functions/v1/portraits', route => route.fulfill({ json: { version: 0 } }))
  await page.route('**/rest/v1/**', route => {
    const endpoint = new URL(route.request().url()).pathname.split('/').pop()
    if (endpoint === 'combatant_portraits') server.lookups++
    if (endpoint === 'combatant_portraits' && server.failing) return route.fulfill({ status: 500, json: { message: 'unavailable' } })
    if (endpoint === 'combatant_portraits' && paged) return route.fallback()
    return route.fulfill({ json: {
      eights_guest_session: { id: 'p0', token: 'secret-token' }, eights_session: { id: 'p0', username: 'Robin' },
      rooms: [{ data: server.room }], eights_room_heartbeat: { revision: 1, host_id: 'p0' },
      combatants: route.request().headers().accept?.includes('vnd.pgrst.object') ? record : [record],
      combatant_portraits: server.images,
    }[endpoint] ?? [] })
  })
  await page.addInitScript(() => localStorage.setItem('eights_session_token', 'secret-token'))
  await page.goto(url)
  if (url.includes('join')) await button(page, 'Join room').click()
  return server
}
const frame = page => page.locator('iframe[title="Eights Portrait Editor"]')
const isOpen = page => expect(page.locator('iframe[title="Eights Portrait Editor"]:not([inert])')).toBeVisible({ timeout: 15_000 })
const openCard = page => page.getByRole('button', { name: 'More about Robin Owl', exact: true }).click()
const loaded = page => page.locator('.matchup-card, .combatant-card').first().locator('img[data-loaded=true]')
async function openEditor(page) {
  await openCard(page)
  await button(page, 'View stats for Robin Owl').click()
  await button(page, /Draw portrait/).click()
  await isOpen(page)
}
async function scribble(page) {
  const box = await page.frameLocator('iframe').locator('#stage').boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 40, { steps: 5 })
  await page.mouse.up()
  await expect(page.frameLocator('iframe').getByRole('button', { name: 'Undo', exact: true })).toBeEnabled()
}

test('normal play never loads the editor, and opening it loads it once', { tag: '@once' }, async ({ page }) => {
  const server = await start(page, { images: [portrait('a', 1)] })
  await expect(page.locator('.matchup-drawn')).toBeVisible()
  const editorFiles = () => server.requests.filter(path => /portrait-editor|PortraitEditor|portraitApi|portraitSave|functions\/v1\/portraits/.test(path))
  expect(editorFiles()).toEqual([])
  await openEditor(page)
  expect(editorFiles().filter(path => path === '/portrait-editor/index.html')).toHaveLength(1)
  await page.frameLocator('iframe').getByRole('button', { name: 'Cancel' }).click()
  await expect(frame(page)).toHaveCount(0)
})

test('leaving unsaved work asks first, and a copy can be restored', async ({ page }) => {
  await start(page)
  await openEditor(page)
  await scribble(page)
  let answer = false
  const asked = []
  page.on('dialog', dialog => { asked.push(dialog.message()); return answer ? dialog.accept() : dialog.dismiss() })
  await page.evaluate(() => history.back())
  await expect.poll(() => asked.length).toBe(1)
  await page.frameLocator('iframe').getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(() => asked.length).toBe(2)
  await isOpen(page)
  await expect(page.frameLocator('iframe').getByRole('button', { name: 'Undo', exact: true })).toBeEnabled()

  // The copy appears shortly after the last stroke.
  const copies = () => page.evaluate(() => new Promise(resolve => {
    const open = indexedDB.open('eights-portraits', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('unsaved')
    open.onsuccess = () => {
      const count = open.result.transaction('unsaved').objectStore('unsaved').count()
      count.onsuccess = () => { open.result.close(); resolve(count.result) }
    }
  }))
  await expect.poll(copies).toBe(1)
  answer = true
  await page.evaluate(() => history.back())
  await expect(frame(page)).toHaveCount(0)
  await button(page, /Draw portrait/).click()
  await button(page, 'Restore it').click()
  await isOpen(page)

  // Choosing to discard removes the copy too.
  await page.frameLocator('iframe').getByRole('button', { name: 'Cancel' }).click()
  await expect(frame(page)).toHaveCount(0)
  expect(await copies()).toBe(0)
})

test('only the editor window can save', { tag: '@once' }, async ({ page }) => {
  const server = await start(page)
  await openEditor(page)
  const before = server.requests.filter(path => path.endsWith('/portraits')).length
  await page.evaluate(() => {
    const fake = { source: 'eights-portrait', type: 'save', psd: new Blob(['8BPS']) }
    window.postMessage(fake, location.origin)
    const other = document.createElement('iframe')
    document.body.append(other)
    other.contentWindow.eval('parent.postMessage({ source: "eights-portrait", type: "cancel" }, "*")')
    return new Promise(resolve => setTimeout(resolve, 100))
  })
  await isOpen(page)
  expect(server.requests.filter(path => path.endsWith('/portraits'))).toHaveLength(before)
})

test('a reconnect finds a missed portrait, and the old image stays until the new one loads', { tag: '@once' }, async ({ page }) => {
  const server = await start(page, { images: [portrait('a', 1)] })
  await openCard(page)
  await expect(loaded(page)).toHaveAttribute('src', /a\.png/)
  const card = page.locator('.matchup-card').first()
  const box = await card.boundingBox()
  const release = Promise.withResolvers()
  await page.route('**/portraits/b.png', async route => { await release.promise; await route.fulfill(picture('#2158d6')) })
  // The new row arrives while the connection is down.
  server.images = [portrait('a', 1), portrait('b', 2)]
  const lookups = server.lookups
  await Promise.all(server.sockets.map(socket => socket.close()))
  await expect.poll(() => server.lookups, { timeout: 20_000 }).toBeGreaterThan(lookups)
  await expect(card.locator('img[src*="b.png"]')).toBeAttached()
  await expect(loaded(page)).toHaveAttribute('src', /a\.png/)
  release.resolve()
  await expect(loaded(page)).toHaveAttribute('src', /b\.png/)
  expect(await card.boundingBox()).toEqual(box)

  // An image that cannot load leaves the last good one in place.
  await page.route('**/portraits/c.png', route => route.abort())
  server.images = [...server.images, portrait('c', 3)]
  await Promise.all(server.sockets.map(socket => socket.close().catch(() => {})))
  await expect.poll(() => server.requests.some(path => path.endsWith('c.png')), { timeout: 20_000 }).toBe(true)
  await expect(loaded(page)).toHaveAttribute('src', /b\.png/)
  expect(await card.boundingBox()).toEqual(box)
})

test('a see-through portrait hides the placeholder only once it is there', async ({ page }) => {
  const release = Promise.withResolvers()
  const round = color => ({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><circle cx="256" cy="256" r="252" fill="${color}"/></svg>` })
  const server = await start(page, { images: [portrait('a', 1)], prepare: () => {} })
  await page.route('**/portraits/a.png', async route => { await release.promise; await route.fulfill(round('#e0262b')) })
  await openCard(page)
  const box = page.locator('.matchup-card').first().locator('.portrait')
  await expect(box.locator('.portrait-empty')).toBeVisible()
  const size = await box.boundingBox()
  release.resolve()
  await expect(box.locator('img[data-loaded=true]')).toHaveAttribute('src', /a\.png/)
  await expect(box.locator('.portrait-empty')).toBeHidden()
  await expect(box).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(box).toHaveCSS('border-width', '0px')
  expect(await box.boundingBox()).toEqual(size)

  // A newer one that cannot load leaves the old one, still without the placeholder.
  await page.route('**/portraits/c.png', route => route.abort())
  server.push(portrait('c', 3))
  await expect.poll(() => server.requests.some(path => path.endsWith('c.png'))).toBe(true)
  await expect(box.locator('.portrait-empty')).toBeHidden()
  // The next that loads replaces it, so two shapes are never stacked.
  await page.route('**/portraits/d.png', route => route.fulfill(round('#2158d6')))
  server.push(portrait('d', 4))
  await expect(box.locator('img[data-loaded=true]')).toHaveAttribute('src', /d\.png/)
  await expect(box.locator('img')).toHaveCount(1)
  await expect(box.locator('.portrait-empty')).toBeHidden()
})

test('a failed read recovers while Realtime stays connected, and live updates continue', { tag: '@once' }, async ({ page }) => {
  const server = await start(page, { images: [portrait('a', 1)], prepare: server => { server.failing = true } })
  await openCard(page)
  await expect(page.locator('[data-open=true]').getByText('Hoots.')).toBeVisible() // closed cards preview theirs
  await expect(page.locator('.portrait')).toHaveCount(0)
  await expect.poll(() => server.joined.length).toBe(1)
  // The connection's own read fails too. Only a retry can ask after that.
  const asked = server.lookups
  await expect.poll(() => server.lookups).toBeGreaterThan(asked + 1)
  await expect(loaded(page)).toHaveCount(0)

  // A live image shows even before the history can be read.
  server.images = [portrait('a', 1), portrait('b', 2)]
  server.push(portrait('b', 2))
  await expect(loaded(page)).toHaveAttribute('src', /b\.png/)

  server.images = [...server.images, portrait('c', 3)]
  server.failing = false
  await expect(loaded(page)).toHaveAttribute('src', /c\.png/, { timeout: 15_000 })
  const recovered = server.lookups
  server.push(portrait('d', 4))
  await expect(loaded(page)).toHaveAttribute('src', /d\.png/)
  expect(server.joined).toHaveLength(1) // never reconnected
  await page.waitForTimeout(2500)
  expect(server.lookups).toBe(recovered) // and no longer asking
})

test('failed reads slow down, and stop when no card needs them', { tag: '@once' }, async ({ page }) => {
  await page.clock.install()
  const server = await start(page, { prepare: server => { server.failing = true } })
  await expect.poll(() => server.joined.length).toBe(1)
  await expect.poll(() => server.lookups).toBeGreaterThan(0)
  const during = async seconds => {
    const before = server.lookups
    for (let i = 0; i < seconds; i++) await page.clock.runFor(1000)
    return server.lookups - before
  }
  expect(await during(60)).toBeGreaterThan(2)
  await during(60)
  const slow = await during(180)
  expect(slow).toBeGreaterThan(0)
  expect(slow).toBeLessThanOrEqual(4)
  server.room = { ...room, phase: 'ended', _revision: 2 }
  await Promise.all(server.sockets.map(socket => socket.close()))
  await during(30)
  await expect(button(page, 'Create a room')).toBeVisible()
  expect(await during(180)).toBe(0)
})

test('a resolved round finds its old image past the server row limit', { tag: '@once' }, async ({ page }) => {
  const images = [portrait('c', 3), portrait('b', 2), portrait('a', 1)]
  const resolved = { ...room.rounds[0], winner: fighters[0], serverResolvedAt: Date.UTC(2026, 0, 1, 12) }
  await page.route('**/rest/v1/combatant_portraits*', route => {
    const from = Number(new URL(route.request().url()).searchParams.get('offset') || 0)
    return route.fulfill({ json: images.slice(from, from + 1), headers: { 'content-range': `${from}-${from}/3` } })
  })
  const server = await start(page, { game: { ...room, phase: 'battle', rounds: [resolved] }, paged: true })
  await expect(loaded(page)).toHaveAttribute('src', /a\.png/)
  await button(page, /^Then\. Show Robin Owl/).click()
  await expect(loaded(page)).toHaveAttribute('src', /c\.png/)
  expect(server.lookups).toBeGreaterThanOrEqual(3)
})

test('an admin removes an image and the previous one returns', { tag: '@once' }, async ({ page }) => {
  await start(page, { images: [portrait('a', 1), portrait('b', 2)], url: '/' })
  const removed = []
  await page.route('**/functions/v1/admin-action', route => {
    removed.push(route.request().postDataJSON())
    return route.fulfill({ json: { ok: true } })
  })
  await page.evaluate(() => sessionStorage.setItem('adminSession', btoa(JSON.stringify({ exp: Date.now() + 60000 })) + '.fixture'))
  await button(page, /Admin/).click()
  await button(page, 'Combatants').click()
  await button(page, 'Search').last().click()
  const image = page.getByRole('img', { name: 'Portrait of Robin Owl' })
  await expect(image).toHaveAttribute('src', /b\.png/)
  await button(page, 'Remove portrait of Robin Owl').click()
  await button(page, 'Yes, remove').click()
  await expect(image).toHaveAttribute('src', /a\.png/)
  expect(removed).toMatchObject([{ action: 'remove-portrait', params: { id: 'b' } }])
  await expect(button(page, 'Remove portrait of Robin Owl')).toBeVisible()
})

for (const phase of ['draft', 'voting']) test(`a game closed during ${phase} also closes the editor, after asking`, async ({ page }) => {
  const game = phase === 'draft' ? { ...room, phase, rounds: [], currentRound: 0, combatants: { p0: [fighters[0]] } } : room
  const server = await start(page, { game })
  if (phase === 'draft') await button(page, 'Draw Robin Owl').click()
  else await openEditor(page)
  await isOpen(page)
  await scribble(page)
  const asked = []
  page.on('dialog', dialog => { asked.push(dialog.message()); return dialog.accept() })
  server.room = { ...game, phase: 'ended', _revision: 2 }
  await Promise.all(server.sockets.map(socket => socket.close()))
  await expect(frame(page)).toHaveCount(0, { timeout: 20_000 })
  await expect(button(page, 'Create a room')).toBeVisible()
  expect(asked).toHaveLength(1)
  expect(await page.evaluate(() => history.state.eights)).toEqual({ page: 'home', index: 0 })
})
