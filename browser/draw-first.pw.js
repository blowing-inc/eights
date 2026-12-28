import { expect, test } from '@playwright/test'

// Drawing before a combatant is saved, against a stand-in server.
// portraits.storage.js covers the real one.
const button = (page, name) => page.getByRole('button', { name })
const editor = page => page.frameLocator('iframe[title="Eights Portrait Editor"]')
const isOpen = page => expect(page.locator('iframe[title="Eights Portrait Editor"]:not([inert])')).toBeVisible({ timeout: 15_000 })
const isClosed = page => expect(page.locator('iframe[title="Eights Portrait Editor"]')).toHaveCount(0)
const drawing = page => page.getByRole('img', { name: 'Your new drawing' })

async function start(page, { isGuest = false, room } = {}) {
  const server = { actor: 'me', combatants: new Map(), room, fail: new Set(), drop: new Set(), creates: [], updates: [], portraits: [], versions: {}, uploads: 0, locks: [] }
  server.add = row => server.combatants.set(row.id, { owner_id: server.actor, owner_name: 'Finch', bio: '', tags: [], bio_history: [], status: 'stashed', source: 'created', wins: 0, losses: 0, draws: 0, ...row })
  await page.routeWebSocket('**/realtime/**', () => {})
  await page.route('**/storage/v1/**', route => {
    if (route.request().method() === 'PUT') server.uploads++
    return route.fulfill(route.request().method() === 'GET'
      ? { contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>' } : { json: { Key: 'x' } })
  })
  await page.route('**/functions/v1/portraits', route => {
    const body = route.request().postDataJSON()
    server.portraits.push(body)
    if (server.fail.has(body.action)) return route.fulfill({ status: 500, json: { error: 'failed' } })
    const begun = server.portraits.find(p => p.action === 'begin' && p.requestId === body.requestId)
    const id = body.combatantId ?? begun?.combatantId
    const version = server.versions[id] ?? 0
    if (body.action === 'open') return route.fulfill({ json: { version } })
    if (!server.combatants.has(id)) return route.fulfill({ status: 403, json: { error: 'not_owner' } })
    if (body.expectedVersion !== version) return route.fulfill({ status: 409, json: { error: 'conflict', version } })
    if (body.action === 'begin') return route.fulfill({ json: { uploads: { psd: { path: 'a', token: 'a' }, png: { path: 'b', token: 'b' } } } })
    server.versions[id] = version + 1
    return route.fulfill({ json: { version: version + 1, portrait: { id: 'img' + id + version, combatant_id: id, image_path: id + '.png', submitted_at: new Date().toISOString(), removed_at: null } } })
  })
  await page.route('**/rest/v1/**', route => {
    const url = new URL(route.request().url()), q = url.searchParams
    const endpoint = url.pathname.split('/').pop()
    const body = route.request().method() === 'POST' ? route.request().postDataJSON() : null
    if (endpoint === 'eights_save_workshop_combatant') {
      (body.p_create ? server.creates : server.updates).push(body)
      if (server.fail.has('save') || (body.p_create && server.combatants.has(body.p_id))) return route.fulfill({ status: 409, json: { message: 'duplicate or unavailable' } })
      server.add({ ...server.combatants.get(body.p_id), id: body.p_id, name: body.p_name, bio: body.p_bio, ...(body.p_create && { status: body.p_status }) })
      // The row is saved, but the reply never arrives.
      if (server.drop.delete('save')) return route.abort()
      return route.fulfill({ status: 204 })
    }
    if (endpoint === 'eights_upsert_own_draft_combatant') {
      server.add({ id: body.p_id, name: body.p_name, bio: body.p_bio })
      return route.fulfill({ json: true })
    }
    if (endpoint === 'eights_save_room_authorized') {
      if (server.fail.has('room')) return route.fulfill({ status: 500, json: { message: 'unavailable' } })
      if (server.fail.has('conflict')) return route.fulfill({ status: 409, json: { code: '23505', message: 'That combatant is already in this game' } })
      server.room = { ...body.p_data, _revision: server.room._revision + 1 }
      server.locks.push(server.room.combatants?.me)
      return route.fulfill({ json: server.room._revision })
    }
    if (endpoint === 'combatants') {
      const ids = q.get('id')?.replace(/^(eq\.|in\.\()/, '').replace(/\)$/, '').replaceAll('"', '').split(',')
      const rows = [...server.combatants.values()].filter(c => (!ids || ids.includes(c.id)) && (!q.has('status') || q.get('status') === 'eq.' + c.status) &&
        (!q.has('owner_id') || q.get('owner_id') === 'eq.' + c.owner_id) && (!q.has('name') || c.name.toLowerCase().includes(q.get('name').slice(7, -1).toLowerCase())))
      return route.fulfill({ json: route.request().headers().accept?.includes('vnd.pgrst.object') ? rows[0] ?? null : rows })
    }
    return route.fulfill({ json: { eights_session: isGuest ? { id: 'me' } : { id: 'me', username: 'Finch' },
      rooms: server.room ? [{ data: server.room }] : [], eights_room_heartbeat: { revision: 1, host_id: 'you' } }[endpoint] ?? [] })
  })
  await page.addInitScript(() => { localStorage.eights_session_token ||= 'secret-token' })
  await page.goto(room ? '/?join=' + room.id : '/')
  if (room) await button(page, 'Join room').click()
  server.answers = []
  server.asked = []
  page.on('dialog', dialog => { server.asked.push(dialog.message()); return server.answers.shift() === false ? dialog.dismiss() : dialog.accept() })
  server.saved = () => server.portraits.filter(p => p.action === 'finish').map(p => server.portraits.find(b => b.requestId === p.requestId).combatantId)
  return server
}
async function scribble(page) {
  await isOpen(page)
  const box = await editor(page).locator('#stage').boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 40, { steps: 5 })
  await page.mouse.up()
  await expect(editor(page).getByRole('button', { name: 'Undo', exact: true })).toBeEnabled()
}
async function draw(page, opener) {
  await opener.click()
  await isOpen(page)
  await expect(editor(page).getByRole('button', { name: 'Save for later' })).toBeHidden()
  await scribble(page)
  await editor(page).getByRole('button', { name: 'Done' }).click()
  await isClosed(page)
}
// What is kept on this device, by name.
const copies = page => page.evaluate(() => new Promise(resolve => {
  const open = indexedDB.open('eights-portraits', 1)
  open.onupgradeneeded = () => open.result.createObjectStore('unsaved')
  open.onsuccess = () => {
    const keys = open.result.transaction('unsaved').objectStore('unsaved').getAllKeys()
    keys.onsuccess = () => { open.result.close(); resolve(keys.result.map(k => k.replace(/^me:/, '').replace(/form:.*?(:edit)?$/, 'form$1'))) }
  }
}))
async function workshop(page) {
  await button(page, /The Workshop/).click()
  await expect(page.getByRole('heading', { name: 'The Workshop' })).toBeVisible()
}
const newForm = async page => { await button(page, '+ New combatant').click(); await expect(page.getByRole('heading', { name: 'New combatant' })).toBeVisible() }
const name = page => page.getByPlaceholder('What is this fighter called?')

test('a new Workshop combatant keeps its drawing and text through errors, and is created once', async ({ page }) => {
  const server = await start(page)
  await workshop(page)
  await newForm(page)
  await page.getByPlaceholder(/Give them a line/).fill('Hoots at dawn.')
  await draw(page, button(page, 'Draw portrait'))
  await expect(drawing(page)).toBeVisible()

  // The name is missing, so nothing is saved.
  await button(page, 'Add to stash').click()
  await expect(page.getByText('Name is required.')).toBeVisible()
  await expect(drawing(page)).toBeVisible()
  expect([server.creates.length, server.portraits.length, server.uploads]).toEqual([0, 0, 0])

  // Reopening continues the drawing. Canceling a change keeps the finished one.
  await button(page, 'Draw portrait').click()
  await scribble(page)
  await editor(page).getByRole('button', { name: 'Cancel' }).click()
  await isClosed(page)
  expect(server.asked).toEqual(['Discard your unsaved drawing?'])
  await expect(drawing(page)).toBeVisible()
  await expect(page.getByPlaceholder(/Give them a line/)).toHaveValue('Hoots at dawn.')
  expect(await copies(page)).toEqual(['form'])

  // The server refuses, then saves without its reply arriving.
  await name(page).fill('Dawn Owl')
  server.fail.add('save')
  await button(page, 'Add to stash').click()
  await expect(page.getByText('Save failed. Try again.')).toBeVisible()
  await expect(drawing(page)).toBeVisible()
  expect(server.portraits).toEqual([])
  server.fail.clear()
  server.drop.add('save')
  await button(page, 'Add to stash').click()
  await expect(page.getByRole('heading', { name: 'New combatant' })).toHaveCount(0)
  expect(new Set(server.creates.map(c => c.p_id)).size).toBe(1)
  expect(server.combatants.size).toBe(1)
  const [id] = server.combatants.keys()
  await expect.poll(() => server.saved()).toEqual([id])
  expect(server.portraits.filter(p => p.action !== 'open').every(p => p.submit)).toBe(true)
  await expect.poll(() => copies(page)).toEqual([])
  expect(server.uploads).toBe(2) // the layered drawing and the image
})

test('leaving a new combatant discards its drawing and uploads nothing', { tag: '@once' }, async ({ page }) => {
  const server = await start(page)
  await workshop(page)
  await newForm(page)
  await draw(page, button(page, 'Draw portrait'))
  server.answers = [false, true]
  await button(page, 'Cancel').click()
  await expect.poll(() => server.asked.length).toBe(1)
  await expect(drawing(page)).toBeVisible()
  await button(page, 'Cancel').click()
  await expect(page.getByRole('heading', { name: 'New combatant' })).toHaveCount(0)
  await expect.poll(() => copies(page)).toEqual([])
  await newForm(page)
  await expect(drawing(page)).toHaveCount(0)
  expect([server.portraits.length, server.uploads, server.creates.length]).toEqual([0, 0, 0])
})

test('editing in the Workshop leaves the saved drawing alone until the form is saved', { tag: '@once' }, async ({ page }) => {
  const server = await start(page)
  server.add({ id: 'owl', name: 'Night Owl', status: 'published' })
  server.versions.owl = 3
  await workshop(page)
  await button(page, 'Edit').click()
  await draw(page, button(page, 'Draw portrait'))
  expect(new Set(server.portraits.map(p => p.action))).toEqual(new Set(['open'])) // StrictMode repeats it
  await button(page, 'Cancel').click()
  await expect(page.getByRole('heading', { name: 'Edit combatant' })).toHaveCount(0)
  await expect.poll(() => copies(page)).toEqual([])
  expect([server.versions.owl, server.uploads]).toEqual([3, 0])

  await button(page, 'Edit').click()
  await expect(button(page, 'Save')).toBeDisabled()
  await draw(page, button(page, 'Draw portrait'))
  await button(page, 'Remove drawing').click()
  await expect(button(page, 'Save')).toBeDisabled()
  await draw(page, button(page, 'Draw portrait'))
  await button(page, 'Save').click()
  await expect.poll(() => server.saved()).toEqual(['owl'])
  expect(server.portraits.at(-1).expectedVersion).toBe(3)
  expect(server.updates).toEqual([]) // only the portrait changed, so the bio history did not
})

test('a portrait that fails to save is kept, reported and resumed after a reload', { tag: '@once' }, async ({ page }) => {
  const server = await start(page)
  await workshop(page)
  await newForm(page)
  await name(page).fill('Dawn Owl')
  await draw(page, button(page, 'Draw portrait'))
  server.fail.add('finish')
  await button(page, 'Add to stash').click()
  const queue = page.getByRole('region', { name: 'Portraits being saved' })
  await expect(queue.getByRole('alert')).toContainText('Dawn Owl is saved, but the portrait is not.')
  await queue.getByRole('button', { name: 'Try again' }).click()
  await expect.poll(() => server.portraits.filter(p => p.action === 'finish').length).toBe(2)
  await expect(queue.getByRole('alert')).toBeVisible()
  const [id] = server.combatants.keys()
  expect(await copies(page)).toEqual(['queued:' + id])

  server.fail.clear()
  await page.reload()
  await expect.poll(() => server.versions[id]).toBe(1)
  await expect.poll(() => copies(page)).toEqual([])
  await expect(queue).toHaveCount(0)
  expect(new Set(server.portraits.filter(p => p.requestId).map(p => p.requestId)).size).toBe(1)
  expect(server.creates).toHaveLength(1)
})

const draftRoom = () => ({ id: 'MOON', code: 'MOON', _revision: 1, host: 'you', phase: 'draft', spectators: [], currentRound: 0, createdAt: 1,
  players: [{ id: 'you', name: 'Robin', color: '#73509c' }, { id: 'me', name: 'Finch', color: '#73509c' }], settings: { rosterSize: 3 }, combatants: {}, rounds: [] })
const slot = (page, i) => page.locator('.draw-portrait').nth(i - 1)
const fighter = (page, i) => page.getByPlaceholder('Combatant ' + i, { exact: true })
const drawSlot = (page, i) => draw(page, button(page, 'Draw portrait for combatant ' + i))

test('draft drawings stay with their slot and go to the locked combatants', async ({ page }) => {
  const server = await start(page, { room: draftRoom(), isGuest: true })
  for (const i of [1, 2, 3]) await drawSlot(page, i) // before any name
  for (const i of [1, 2, 3]) await expect(slot(page, i).getByRole('img', { name: 'Your new drawing' })).toBeVisible()
  for (const i of [1, 2, 3]) await fighter(page, i).fill('Fighter ' + i)
  await expect(page.getByText(/Draft saved/)).toBeVisible({ timeout: 10_000 })

  // Clearing one slot leaves the others. A reload brings text and drawings back.
  await page.getByTitle('Clear this entry').nth(1).click()
  await expect(page.getByText('Clear this slot and its drawing?')).toBeVisible()
  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  await expect(drawing(page)).toHaveCount(2)
  await expect.poll(() => copies(page)).toEqual(['draft:MOON:0', 'draft:MOON:2'])
  await fighter(page, 2).fill('Replacement')
  await expect.poll(() => server.room.drafts?.me?.names[1], { timeout: 10_000 }).toBe('Replacement')
  await page.reload()
  await expect(fighter(page, 3)).toHaveValue('Fighter 3')
  await expect(drawing(page)).toHaveCount(2)
  await expect(slot(page, 2).getByRole('img', { name: 'Your new drawing' })).toHaveCount(0)
  expect([server.portraits.length, server.uploads]).toEqual([0, 0])

  // A failed lock keeps everything, then each drawing reaches the right combatant once.
  server.fail.add('room')
  await button(page, /Lock in my 3/).click()
  await expect(page.getByText(/Could not confirm your roster lock/)).toBeVisible()
  await expect(drawing(page)).toHaveCount(2)
  expect(server.uploads).toBe(0)
  server.fail.clear()
  await button(page, 'Dismiss').click()
  await button(page, /Lock in my 3/).click()
  await expect(page.getByText('Draft submitted!')).toBeVisible()
  const roster = server.room.combatants.me
  expect(roster.map(c => c.name)).toEqual(['Fighter 1', 'Replacement', 'Fighter 3'])
  await expect.poll(() => server.saved().sort()).toEqual([roster[0].id, roster[2].id].sort())
  await expect.poll(() => copies(page)).toEqual([])
  expect(JSON.stringify(server.room)).not.toMatch(/portrait|psd|png/i)
})

test('a draft combatant is stashed with its drawing, and replacing one asks first', async ({ page }) => {
  const server = await start(page, { room: draftRoom() })
  server.add({ id: 'theirs', name: 'Loaned Fox', owner_id: 'you', status: 'published' })
  await fighter(page, 1).fill('Dawn Owl')
  await drawSlot(page, 1)
  await drawSlot(page, 2)
  await page.getByTitle('Clear this entry').first().click()
  server.fail.add('save')
  await button(page, /Stash it/).click()
  await expect(button(page, /Stash it/)).toBeEnabled()
  await expect(drawing(page)).toHaveCount(2)
  await expect(fighter(page, 1)).toHaveValue('Dawn Owl')
  server.fail.clear()
  await button(page, /Stash it/).click()
  await expect(fighter(page, 1)).toHaveValue('')
  expect(new Set(server.creates.map(c => c.p_id)).size).toBe(1)
  const stashed = server.creates[0].p_id
  await expect.poll(() => server.saved()).toEqual([stashed])
  await expect(drawing(page)).toHaveCount(1)

  // Another player's combatant cannot be drawn. Choosing it would replace the drawing.
  server.answers = [false, true]
  await fighter(page, 2).fill('Loaned')
  await button(page, /Loaned Fox/).click()
  await expect(drawing(page)).toHaveCount(1)
  await expect(fighter(page, 2)).toHaveValue('Loaned')
  await fighter(page, 2).fill('Loaned Fo')
  await button(page, /Loaned Fox/).click()
  await expect(fighter(page, 2)).toHaveValue('Loaned Fox')
  await expect(drawing(page)).toHaveCount(0)
  await expect(button(page, 'Draw portrait for combatant 2')).toHaveCount(0)
  await expect(button(page, 'Draw portrait for combatant 3')).toBeVisible()
  await expect.poll(() => copies(page)).toEqual([])

  // The stashed combatant can be drawn again from its saved version.
  await fighter(page, 1).fill('Dawn')
  await button(page, /Dawn Owl/).click()
  await drawSlot(page, 1)
  expect(new Set(server.portraits.filter(p => p.action === 'open').map(p => p.combatantId))).toEqual(new Set([stashed]))
  expect(await copies(page)).toEqual(['draft:MOON:0'])
  expect(server.versions[stashed]).toBe(1)
})

for (const problem of ['', 'refused', 'lost']) test(`a guest who signs in to an account keeps their draft drawings${problem && ', first link ' + problem}`, { tag: '@once' }, async ({ page }) => {
  const server = await start(page, { room: draftRoom(), isGuest: true })
  const account = { id: 'acct', username: 'Wren' }
  await page.route('**/rest/v1/users?*', route => route.fulfill({ json: route.request().headers().accept?.includes('vnd.pgrst.object') ? account : [account] }))
  await page.route('**/rpc/eights_login', route => route.fulfill({ json: { ...account, token: 'account-token' } }))
  await page.route('**/rpc/eights_session', route =>
    route.fulfill({ json: route.request().postDataJSON().p_token === 'account-token' ? account : { id: 'me' } }))
  let links = 0
  await page.route('**/rpc/eights_link_room_identity', route => {
    links++
    if (problem === 'refused' && links === 1) return route.fulfill({ status: 409, json: { message: 'Room changed since it was loaded' } })
    server.actor = 'acct'
    server.room = { ...JSON.parse(JSON.stringify(server.room).replaceAll('"me"', '"acct"')), _revision: server.room._revision + 1 }
    return problem === 'lost' ? route.abort() : route.fulfill({ json: server.room })
  })
  for (const i of [1, 2, 3]) await fighter(page, i).fill('Fighter ' + i)
  await drawSlot(page, 1)
  await drawSlot(page, 2)
  await expect(page.getByText(/Draft saved/)).toBeVisible({ timeout: 10_000 })
  // The third is left unfinished.
  await button(page, 'Draw portrait for combatant 3').click()
  await scribble(page)
  await expect.poll(() => copies(page)).toContain('draft:MOON:2:edit')
  await page.reload()
  await page.getByRole('button', { name: /guest\)/ }).first().click()
  await button(page, /Log in/).first().click()
  await page.getByLabel('Username').fill('Wren')
  await button(page, /Continue/).click()
  await expect(page.getByRole('heading', { name: 'Enter your PIN' })).toBeVisible()
  await page.keyboard.type('12345')
  if (problem) {
    await expect(button(page, 'Retry guest link')).toBeVisible()
    expect(await copies(page)).toEqual(['draft:MOON:0', 'draft:MOON:1', 'draft:MOON:2:edit'])
    await button(page, 'Retry guest link').click()
  }
  await expect(fighter(page, 3)).toHaveValue('Fighter 3')
  await expect(drawing(page)).toHaveCount(2)
  expect(links).toBe(problem === 'refused' ? 2 : 1)
  await expect.poll(() => copies(page)).toEqual(['acct:draft:MOON:0', 'acct:draft:MOON:1', 'acct:draft:MOON:2:edit'])
  expect(server.uploads).toBe(0)
  if (problem) return // linked now, so the rest is the same as without a problem
  await page.reload()
  await expect(fighter(page, 3)).toHaveValue('Fighter 3')
  await expect(drawing(page)).toHaveCount(2)

  // A save that fails after the lock is kept for the account and resumes with the same request.
  server.fail.add('finish')

  await button(page, /Lock in my 3/).click()
  await expect(page.getByText('Draft submitted!')).toBeVisible()
  const [first, second, third] = server.room.combatants.acct.map(c => c.id)
  await expect(page.getByRole('region', { name: 'Portraits being saved' }).getByRole('alert')).toHaveCount(2)
  expect(server.versions).toEqual({})
  server.fail.clear()
  await page.reload()
  await expect.poll(() => server.versions).toEqual({ [first]: 1, [second]: 1 })
  expect(new Set(server.portraits.map(p => p.requestId)).size).toBe(2)
  await expect.poll(() => copies(page)).toEqual(['acct:' + third])
})

test('a canceled game discards the drawings made for it', { tag: '@once' }, async ({ page }) => {
  const server = await start(page, { room: { ...draftRoom(), host: 'me' } })
  await fighter(page, 1).fill('Dawn Owl')
  await drawSlot(page, 1)
  await button(page, 'Cancel game').click()
  await button(page, 'Yes, cancel').click()
  await expect(button(page, 'Create a room')).toBeVisible()
  await expect.poll(() => copies(page)).toEqual([])
  expect([server.portraits.length, server.uploads]).toEqual([0, 0])
})

test('Back closes the editor before the form, and works after a reload', async ({ page }) => {
  const server = await start(page)
  await workshop(page)
  await newForm(page)
  await name(page).fill('Dawn Owl')
  await button(page, 'Draw portrait').click()
  await isOpen(page)
  await page.goBack()
  await isClosed(page)
  await expect(name(page)).toHaveValue('Dawn Owl')
  await button(page, 'Draw portrait').click()
  await scribble(page)
  await expect.poll(() => copies(page)).toEqual(['form:edit'])
  await page.reload()
  await button(page, 'Restore it').click()
  await isOpen(page)
  await editor(page).getByRole('button', { name: 'Done' }).click()
  await isClosed(page)
  await expect(drawing(page)).toBeVisible()
  expect(server.uploads).toBe(0)
})

test('draft lock blocks reserved champions and handles a 23505 conflict cleanly without a save-failed toast', { tag: '@once' }, async ({ page }) => {
  const room = {
    ...draftRoom(),
    prevWinners: { you: [{ id: 'champ-robin', name: 'Robin Champ', bio: 'Defending champion' }] },
  }
  const server = await start(page, { room })
  server.add({ id: 'champ-robin', name: 'Robin Champ', bio: 'Defending champion', owner_id: 'you', status: 'published' })
  server.add({ id: 'raced-fox', name: 'Raced Fox', bio: 'Taken at the buzzer', owner_id: 'you', status: 'published' })

  await fighter(page, 1).fill('Robin')
  await button(page, /Robin Champ/).click()
  await fighter(page, 2).fill('Raced')
  await button(page, /Raced Fox/).click()
  await fighter(page, 3).fill('Fresh Owl')
  await button(page, /Lock in my 3/).click()
  await expect(page.getByRole('alert').filter({ hasText: /Reserved as another player's returning champion: Robin Champ/ })).toBeVisible()
  await expect(button(page, /Lock in my 3/)).toBeDisabled()
  await expect(button(page, 'Dismiss')).toHaveCount(0)

  // Swapping the reserved slot clears the conflict and lets lock proceed to the server race.
  await fighter(page, 1).fill('New Sparrow')
  await expect(button(page, /Lock in my 3/)).toBeEnabled()
  server.fail.add('conflict')
  server.room = {
    ...server.room,
    _revision: server.room._revision + 1,
    combatants: { you: [{ id: 'raced-fox', name: 'Raced Fox', ownerId: 'you', wins: 0, losses: 0, draws: 0, battles: [] }] },
  }
  await button(page, /Lock in my 3/).click()
  await expect(page.getByRole('alert').filter({ hasText: /Already taken by another player in this game: Raced Fox/ })).toBeVisible()
  await expect(page.getByText(/Could not confirm your roster lock/)).toHaveCount(0)
  await expect(button(page, 'Dismiss')).toHaveCount(0)
  await expect(button(page, /Lock in my 3/)).toBeDisabled()

  // Swapping the raced slot allows the lock to succeed.
  server.fail.clear()
  await fighter(page, 2).fill('Backup Hawk')
  await expect(button(page, /Lock in my 3/)).toBeEnabled()
  await button(page, /Lock in my 3/).click()
  await expect(page.getByText('Draft submitted!')).toBeVisible()
})
