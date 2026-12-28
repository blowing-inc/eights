import { readFile } from 'node:fs/promises'
import { createTable } from './matchup-fixtures.js'
import { buildResolved } from './results-fixtures.js'
import { test, expect } from '@playwright/test'
import { motion } from './motion.js'

const button = (page, name) => page.getByRole('button', { name }).first()
const heading = (page, name) => page.getByRole('heading', { name, exact: true }).first()

test.beforeEach(async ({ page }) => {
  await page.route('**/rest/v1/**', route => {
    const url = new URL(route.request().url())
    const endpoint = url.pathname.split('/').pop()
    let json = []
    const headers = {}
    if (endpoint === 'eights_guest_session') json = { id: 'guest', token: 'private-test-token' }
    if (endpoint === 'eights_session') json = { id: 'guest' }
    if (endpoint === 'users') {
      json = [{ id: 'p', username: 'Finch', created_at: '2026-12-01' }]
      headers['content-range'] = '0-0/1'
    }
    if (endpoint === 'combatants') {
      const offset = Number(url.searchParams.get('offset'))
      const total = url.searchParams.has('owner_id') || url.searchParams.has('id') ? 1 : 40
      json = Array.from({ length: Math.min(20, total) }, (_, i) => {
        const id = url.searchParams.get('id')?.slice(3) || String(i + offset + 1)
        return { id, name: 'Sparrow ' + id, owner_name: 'Finch', owner_id: 'p', bio: 'A secret draft.', wins: 2, losses: 0, tags: [] }
      })
      headers['content-range'] = offset + '-' + (offset + json.length - 1) + '/' + total
    }
    return route.fulfill({ json, headers })
  })
  await page.goto('/')
  // A test that reloads as someone signed in needs the first visit's session saved by then.
  await page.waitForFunction(() => localStorage.getItem('eights_session_token'))
})

test('public lobbies distinguish hosting, an existing seat and a new join', { tag: '@once' }, async ({ page }) => {
  const rooms = ['HOST', 'SEAT', 'OPEN'].map((id, i) => {
    const host = { id: i ? 'other' : 'guest', name: i ? 'Robin' : 'Finch' }
    const players = i === 1 ? [host, { id: 'guest', name: 'Finch' }] : [host]
    return { data: { id, host: host.id, players, phase: 'lobby', settings: { isPublic: true }, createdAt: Date.now() } }
  })
  await page.route('**/rest/v1/rooms?*', route => {
    const params = new URL(route.request().url()).searchParams
    return route.fulfill({ json: params.get('data->>phase') === 'eq.lobby' ? rooms : [] })
  })
  await button(page, 'Join a room').click()
  for (const [row, action] of [[/Your room.*HOST/, 'Resume room'], [/Already joined.*SEAT/, 'Rejoin room'], [/Robin.*OPEN/, 'Join room']]) {
    await button(page, row).click()
    await expect(page.getByRole('button', { name: action, exact: true })).toBeEnabled()
  }
})

test('header keeps navigation and account in opposite corners', async ({ page }) => {
  for (const [width, height] of [[320, 568], [1794, 900]]) {
    await page.setViewportSize({ width, height })
    const account = page.locator('.account-menu > button')
    const help = page.getByTitle('How to play')
    await expect(help).toBeVisible()
    const check = async control => {
      const left = await control.boundingBox()
      const right = await account.boundingBox()
      expect(left.x).toBe(16)
      expect(left.y).toBe(8)
      expect(left.height).toBeGreaterThanOrEqual(44)
      expect(right.y).toBe(left.y)
      expect(right.x + right.width).toBeCloseTo(width - 16)
      expect(left.x + left.width).toBeLessThan(right.x)
    }
    await check(help)
    await button(page, 'Create a room').click()
    const back = button(page, /^Back$/)
    await expect(back).toBeVisible()
    await check(back)
    await back.click()
    await expect(help).toBeVisible()
  }
})

test('account and room switches support keyboard navigation', async ({ page }) => {
  await button(page, 'Create a room').click()
  await expect(page.locator('#host-name')).toBeFocused() // the page takes the focus as it arrives, which would close the menu
  const account = page.locator('.account-menu > button')
  await account.press('Enter')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('group', { name: 'Motion' }).getByRole('radio', { name: 'Off' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(button(page, 'Reset to follow your device')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.locator('.account-menu').getByRole('button', { name: /Log in/ })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(account).toBeFocused()
  await expect(account).toHaveAttribute('aria-expanded', 'false')
  const open = page.getByRole('switch', { name: 'Open lobby' })
  await open.press('Space')
  await expect(open).toBeChecked()
  await open.press('Enter')
  await expect(open).not.toBeChecked()
})

test('loading text stays centered while a screen downloads', async ({ page }) => {
  const screen = Promise.withResolvers()
  await page.route('**/src/screens/ArchiveScreen.jsx*', async route => {
    await screen.promise
    await route.continue()
  })
  await button(page, /The Archive/).click()
  try {
    const status = page.getByRole('status').filter({ hasText: 'Loading...' })
    await expect(status).toBeVisible()
    const offset = await status.evaluate(el => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const rect = range.getBoundingClientRect()
      return Math.abs(rect.left + rect.width / 2 - document.documentElement.clientWidth / 2)
    })
    expect(offset).toBeLessThan(1)
  } finally { screen.resolve() }
  await expect(button(page, 'All forms')).toBeVisible()
})

test('Archive preserves results across detail, reload, Back and Forward', async ({ page }) => {
  await button(page, /The Archive/).click()
  await button(page, 'All forms').click()
  await button(page, 'Losses').click()
  const query = page.getByPlaceholder(/Search by name/)
  const searched = page.waitForRequest(r => new URL(r.url()).searchParams.get('or')?.includes('Sparrow'))
  await query.fill('Sparrow')
  await searched
  await button(page, /Next/).click()
  const result = button(page, /Sparrow 39/)
  await result.scrollIntoViewIfNeeded()
  const position = await page.evaluate(() => window.scrollY)
  expect(position).toBeGreaterThan(0)
  await result.click()
  await expect(heading(page, 'Sparrow 39')).toBeVisible()
  const state = await page.evaluate(() => JSON.stringify(history.state))
  expect(state).not.toMatch(/secret draft|private-test-token/)
  await page.reload()
  await expect(heading(page, 'Sparrow 39')).toBeVisible()
  const restored = page.waitForRequest(r => {
    const params = new URL(r.url()).searchParams
    return params.get('offset') === '20' && params.get('order') === 'losses.desc,id.asc' && !params.has('lineage')
  })
  await page.goBack()
  await restored
  await expect(query).toHaveValue('Sparrow')
  await expect(result).toBeInViewport()
  await expect(result).toBeFocused()
  await page.goForward()
  await expect(heading(page, 'Sparrow 39')).toBeVisible()
  await button(page, /Back/).click()
  await expect(result).toBeVisible()
  await button(page, /Back/).click()
  await expect(button(page, /Create a room/)).toBeVisible()
})

test('a fighter opened from Players returns to the profile, then the directory', async ({ page }) => {
  await button(page, /Players/).click()
  const query = page.getByPlaceholder(/Search by username/)
  await query.fill('Fin')
  await button(page, /Finch/).click()
  await expect(heading(page, 'Finch')).toBeVisible()
  await button(page, /Sparrow 1/).click()
  await expect(heading(page, 'Sparrow 1')).toBeVisible()
  await page.goBack()
  await expect(heading(page, 'Finch')).toBeVisible()
  await page.reload()
  await expect(heading(page, 'Finch')).toBeVisible()
  await button(page, /Back/).click()
  await expect(query).toHaveValue('Fin')
})

test('Workshop protects dirty edits through canceled navigation and a failed save', async ({ page }) => {
  await page.route('**/rpc/eights_session', route => route.fulfill({ json: { id: 'p', username: 'Finch' } }))
  await page.route('**/rpc/eights_save_workshop_combatant', route =>
    route.fulfill({ status: 403, json: { message: 'Test refusal' } }), { times: 1 })
  // A refused combatant has no record, so the check for one that landed finds nothing.
  await page.route('**/rest/v1/combatants?*id=eq.*', (route, request) =>
    new URL(request.url()).searchParams.has('id') ? route.fulfill({ json: [] }) : route.fallback())
  await page.reload()
  await button(page, /The Workshop/).click()
  const add = button(page, /New combatant/)
  await add.click()
  const field = page.getByPlaceholder('What is this fighter called?')
  await field.fill('Stowaway')
  const prompts = []
  page.on('dialog', async dialog => {
    prompts.push(dialog.type())
    await dialog.dismiss()
  })
  await page.goBack()
  await expect.poll(() => prompts.length).toBe(1)
  await expect.poll(() => page.evaluate(() => history.state.eights.page)).toBe('workshop-form')
  await expect(field).toHaveValue('Stowaway')
  await button(page, /Add to stash/).click()
  await expect(page.getByText(/Save failed/)).toBeVisible()
  await button(page, /Cancel/).click()
  await expect.poll(() => prompts.length).toBe(2)
  await expect.poll(() => page.evaluate(() => history.state.eights.page)).toBe('workshop-form')
  await expect(field).toHaveValue('Stowaway')
  await page.evaluate(() => location.reload())
  await expect.poll(() => prompts.at(-1)).toBe('beforeunload')
  await expect(field).toHaveValue('Stowaway')
  await button(page, /Add to stash/).click()
  await expect(add).toBeVisible()
  expect(prompts).toEqual(['confirm', 'confirm', 'beforeunload'])
  await button(page, /Arenas/).click()
  await button(page, /New arena/).click()
  const arena = page.getByPlaceholder('What is this place called?')
  await arena.fill('Mines')
  page.removeAllListeners('dialog')
  const discarded = page.waitForEvent('dialog').then(dialog => dialog.accept())
  await button(page, /Back/).click()
  await discarded
  await expect(button(page, /New arena/)).toBeVisible()
  await page.goForward()
  await expect(arena).toHaveValue('')
  await page.reload()
  await expect(arena).toHaveValue('')
})

test('Chronicles retain the source game across fighter edits and shared summaries', async ({ page }) => {
  const game = { id: 'MOON', code: 'MOON', phase: 'ended', createdAt: 12345678, rounds: [],
    players: [{ id: 'guest', name: 'Finch' }],
    combatants: { guest: [{ id: 'bird', ownerId: 'guest', name: 'Snow Goose' }] } }
  await page.route('**/rest/v1/rooms?**', route => route.fulfill({ json: [{ data: game }] }))
  await page.route('**/rpc/eights_save_room_authorized', route => route.fulfill({ status: 403, json: {} }))
  await button(page, /The Chronicles/).click()
  await button(page, /MOON/).click()
  const opener = button(page, /View stats for Snow Goose/)
  const cast = Promise.withResolvers()
  await page.route('**/rest/v1/combatants?**', async route => {
    await cast.promise
    await route.fulfill({ json: [
      { id: 'bird', name: 'Snow Goose', owner_id: 'guest', bio: 'A traveller.' },
    ] })
  })
  await opener.click()
  const sheet = page.getByRole('dialog', { name: 'Combatant stats' })
  try {
    await expect(sheet.getByText('Wins', { exact: true })).toBeVisible()
    await expect(sheet.getByText(/Checking the Cast/)).toBeVisible()
  } finally { cast.resolve() }
  await expect(sheet.getByText('A traveller.')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(opener).toBeFocused()
  await page.goForward()
  await expect(sheet).toBeVisible()
  await page.reload()
  await sheet.getByRole('button', { name: 'Edit' }).click()
  await sheet.getByLabel('Bio').fill('Never published')
  page.once('dialog', dialog => dialog.dismiss())
  await page.goBack()
  await expect.poll(() => page.evaluate(() => history.state.eights.sheet?.id)).toBe('bird')
  await expect(sheet.getByLabel('Bio')).toHaveValue('Never published')
  page.once('dialog', dialog => dialog.accept())
  await sheet.getByRole('button', { name: 'Close stats' }).click()
  await expect(sheet).toHaveCount(0)
  await button(page, /^Snow Goose/).click()
  await expect(heading(page, 'Snow Goose')).toBeVisible()
  await page.reload()
  await expect(page.getByText('Created by Finch')).toBeVisible()
  await button(page, 'Edit').click()
  await page.locator('textarea').fill('Unknown origins')
  await button(page, 'Save').click()
  await expect(page.getByText(/Bio could not be saved/)).toBeVisible()
  page.once('dialog', dialog => dialog.dismiss())
  await page.goBack()
  await expect.poll(() => page.evaluate(() => history.state.eights.page)).toBe('history-fighter')
  await expect(page.locator('textarea')).toHaveValue('Unknown origins')
  page.once('dialog', dialog => dialog.accept())
  await button(page, /Back/).click()
  await expect(heading(page, 'Combatant roster')).toBeVisible()
  await page.goBack()
  await expect(heading(page, 'The Chronicles')).toBeVisible()
  await page.goto('/?room=MOON')
  await expect(heading(page, 'MOON')).toBeVisible()
  await page.reload()
  await expect(heading(page, 'MOON')).toBeVisible()
  await button(page, /Back/).click()
  await page.getByTitle('How to play').click()
  await page.reload()
  await expect(page.getByText('How to play', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTitle('How to play')).toBeFocused()
  await expect(button(page, /The Chronicles/)).toBeVisible()
})

test('the record sheet confirms a published edit once and saves a stashed one directly', async ({ page }) => {
  const game = { id: 'MOON', code: 'MOON', phase: 'ended', createdAt: 12345678, rounds: [],
    players: [{ id: 'guest', name: 'Finch' }],
    combatants: { guest: [{ id: 'bird', ownerId: 'guest', name: 'Snow Goose' }] } }
  const row = { id: 'bird', name: 'Snow Goose', owner_id: 'guest', bio: 'A traveller.', bio_history: [], text_version: 1, status: 'published' }
  const saves = []
  await page.route('**/rest/v1/rooms?**', route => route.fulfill({ json: [{ data: game }] }))
  await page.route('**/rest/v1/combatants?**', route => {
    const request = route.request()
    if (request.method() === 'PATCH') {
      const changes = request.postDataJSON()
      saves.push(changes.bio)
      Object.assign(row, changes, { text_version: row.text_version + 1 })
    }
    return route.fulfill({ json: [row] })
  })
  await button(page, /The Chronicles/).click()
  await button(page, /MOON/).click()
  await button(page, /View stats for Snow Goose/).click()
  const sheet = page.getByRole('dialog', { name: 'Combatant stats' })
  const warning = sheet.getByText(/edits become part of the permanent record/)
  await button(sheet, 'Edit').click()
  await sheet.getByLabel('Bio').fill('Never landed.')
  await button(sheet, 'Save').click()
  await expect(warning).toBeVisible()
  await button(sheet, 'Go back').click()
  await expect(warning).toHaveCount(0)
  await expect(sheet.getByLabel('Bio')).toHaveValue('Never landed.')
  expect(saves).toEqual([])
  await button(sheet, 'Save').click()
  await button(sheet, 'Confirm save').click()
  await expect(sheet.getByLabel('Bio')).toHaveCount(0)
  await expect(sheet.getByText('Never landed.')).toBeVisible()
  expect(saves).toEqual(['Never landed.'])

  row.status = 'stashed'
  await button(sheet, 'Edit').click()
  await sheet.getByLabel('Bio').fill('Landed once.')
  await button(sheet, 'Save').click()
  await expect(sheet.getByLabel('Bio')).toHaveCount(0)
  expect(saves).toEqual(['Never landed.', 'Landed once.'])
})

test('Season edits are guarded and a later standalone room has no season', async ({ page }) => {
  const season = { id: 'spring', owner_id: 'guest', name: 'Spring Cup', status: 'active',
    series_count: 3, series_played: 0, players: [] }
  await page.route('**/rest/v1/seasons?**', route => route.fulfill({
    json: new URL(route.request().url()).searchParams.has('id') ? season : [season],
  }))
  await button(page, /The Chronicles/).click()
  await button(page, /Seasons/).click()
  await button(page, /New season/).click()
  const field = page.getByPlaceholder(/Spring 2026/)
  await field.fill('Winter Cup')
  page.once('dialog', dialog => dialog.dismiss())
  await page.goBack()
  await expect.poll(() => page.evaluate(() => history.state.eights.page)).toBe('new-season')
  await expect(field).toHaveValue('Winter Cup')
  page.once('dialog', dialog => dialog.accept())
  await button(page, /Back/).click()
  await button(page, /Spring Cup/).click()
  await button(page, /Start first series/).click()
  await expect(heading(page, 'New room')).toBeVisible()
  await page.reload()
  await expect(heading(page, 'New room')).toBeVisible()
  await page.goBack()
  await expect(heading(page, 'Spring Cup')).toBeVisible()
  await page.goBack()
  await expect(heading(page, 'Seasons')).toBeVisible()
  await page.goBack()
  await expect(heading(page, 'The Chronicles')).toBeVisible()
  await page.goBack()
  await button(page, 'Create a room').click()
  await expect(heading(page, 'New room')).toBeVisible()
  expect(await page.evaluate(() => history.state.eights.id)).toBeUndefined()
})

test('a waiting player can leave an unstarted room and empty Tone stays hidden', async ({ page }) => {
  const game = { id: 'NEST', code: 'NEST', phase: 'lobby', host: 'host', _revision: 1,
    players: [{ id: 'host', name: 'Jay' }, { id: 'guest', name: 'Finch' }],
    combatants: {}, settings: {}, rounds: [], createdAt: 12345678 }
  await page.routeWebSocket('**/realtime/**', () => {})
  await page.route('**/rest/v1/rooms?**', route => route.fulfill({ json: [{ data: game }] }))
  let attempts = 0
  await page.route('**/rpc/eights_leave_lobby', route => {
    expect(route.request().postDataJSON()).toEqual({ p_room_id: 'NEST' })
    if (++attempts === 1) return route.fulfill({ status: 503, json: { message: 'Unavailable' } })
    game.players.pop()
    return route.fulfill({ status: 204 })
  })
  await page.reload()
  await button(page, /My open lobbies/).click()
  await button(page, /Rejoin/).click()
  await expect(heading(page, 'Room NEST')).toBeVisible()
  await expect(heading(page, 'Tone')).toHaveCount(0)
  await button(page, 'Leave room').click()
  await expect(page.getByRole('alert')).toContainText('Couldn’t leave')
  await button(page, 'Leave room').click()
  await expect(button(page, 'Create a room')).toBeVisible()
  await expect(button(page, /My open lobbies/)).toHaveCount(0)
  await expect(page.getByText(/You were removed/)).toHaveCount(0)
})

test('Forward cannot recover a removed seat or resubmit a join', { tag: '@once' }, async ({ page }) => {
  const game = { id: 'NEST', code: 'NEST', phase: 'lobby', host: 'host', _revision: 1,
    players: [{ id: 'host', name: 'Jay' }, { id: 'guest', name: 'Finch' }],
    combatants: {}, settings: {}, rounds: [], createdAt: 12345678 }
  await page.routeWebSocket('**/realtime/**', () => {})
  await page.route('**/rest/v1/rooms?**', route => route.fulfill({ json: [{ data: game }] }))
  const writes = []
  page.on('request', request => {
    if (request.url().includes('/rpc/eights_save_room_authorized')) writes.push(request.url())
  })
  await page.reload()
  await button(page, /My open lobbies/).click()
  await button(page, /Rejoin/).click()
  await expect(heading(page, 'Room NEST')).toBeVisible()
  await button(page, /Back/).click()
  await expect(heading(page, 'My open lobbies')).toBeVisible()
  game.players.pop()
  await page.goForward()
  await expect(page.getByRole('alert').filter({ hasText: /seat is unavailable/ })).toBeVisible()
  await page.reload()
  await expect(page.getByText(/seat is unavailable/)).toBeVisible()
  await button(page, 'Home').click()
  await expect(button(page, 'Create a room')).toBeVisible()
  expect(writes).toEqual([])
})

test('Closing a tab with an unfinished season can be canceled', { tag: '@once' }, async ({ page }) => {
  await button(page, /The Chronicles/).click()
  await button(page, /Seasons/).click()
  await button(page, /New season/).click()
  const field = page.getByPlaceholder(/Spring 2026/)
  await field.fill('Midwinter')
  const prompt = page.waitForEvent('dialog').then(async dialog => {
    await dialog.dismiss()
    return dialog.type()
  })
  await page.close({ runBeforeUnload: true })
  expect(await prompt).toBe('beforeunload')
  await expect(field).toHaveValue('Midwinter')
})

test('Admin tabs restore only while the separate session is valid', { tag: '@once' }, async ({ page }) => {
  const token = btoa(JSON.stringify({ exp: Date.now() + 60000 })) + '.fixture'
  await page.route('**/functions/v1/verify-admin-pin', route => route.fulfill({ json: { token } }))
  await button(page, /Admin/).click()
  for (const name of '12345') await page.getByRole('button', { name, exact: true }).click()
  await button(page, 'Inspector').click()
  const selected = page.locator('button[aria-current="page"]')
  await expect(selected).toHaveText('Inspector')
  await page.reload()
  await expect(selected).toHaveText('Inspector')
  await button(page, /Back/).click()
  await expect(selected).toHaveText('Games')
  expect(await page.evaluate(() => JSON.stringify(history.state))).not.toMatch(/12345|fixture/)
  await page.evaluate(() => sessionStorage.removeItem('adminSession'))
  await page.goForward()
  await expect(page.getByText(/Enter the admin PIN/)).toBeVisible()
  await expect(selected).toHaveCount(0)
})

test('The admin backup holds what the server sends, and a failure downloads nothing', { tag: '@once' }, async ({ page }) => {
  const token = btoa(JSON.stringify({ exp: Date.now() + 60000 })) + '.fixture'
  await page.route('**/functions/v1/verify-admin-pin', route => route.fulfill({ json: { token } }))
  const sent = { rooms: [{ id: 'R1' }], combatants: [{ id: 'sent-back', name: 'Withheld by a bracket' }], users: [{ id: 'u1', username: 'ana' }] }
  let answer = { json: sent }
  const asked = []
  await page.route('**/functions/v1/admin-action', route => { asked.push(route.request().postDataJSON()); return route.fulfill(answer) })
  // Reads through the public API would be partial; the backup must not depend on them.
  await page.route(/\/rest\/v1\/(rooms|users)\b/, route => route.fulfill({ status: 500, json: {} }))
  await button(page, /Admin/).click()
  for (const name of '12345') await page.getByRole('button', { name, exact: true }).click()
  await button(page, 'Inspector').click()
  const download = page.waitForEvent('download')
  await button(page, /Export all data/).click()
  const backup = JSON.parse(await readFile(await (await download).path(), 'utf8'))
  expect({ rooms: backup.rooms, combatants: backup.combatants, users: backup.users }).toEqual(sent)
  expect(asked).toEqual([{ action: 'export', token, params: {} }])
  await expect(page.getByRole('status')).toHaveText('Export downloaded.')
  let downloads = 0
  page.on('download', () => downloads++)
  for (const failure of [{ status: 401, json: { error: 'Invalid or expired admin session.' } }, { json: { rooms: [], combatants: [] } }]) {
    answer = failure
    await button(page, /Export all data/).click()
    const failed = page.getByRole('alert').filter({ hasText: 'Export failed' })
    await expect(failed).toContainText(failure.status ? 'non-2xx' : 'incomplete backup')
    await expect(failed).toContainText('Nothing was downloaded.')
  }
  expect(downloads).toBe(0)
})

test('A failed room creation leaves guest setup editable and guarded', { tag: '@once' }, async ({ page }) => {
  await page.route('**/rpc/eights_save_room_authorized', route => route.fulfill({ status: 503, json: {} }))
  await button(page, 'Create a room').click()
  const name = page.getByLabel('Your name')
  await name.fill('Little Jay')
  await button(page, 'Create room').click()
  await expect(button(page, 'Create room')).toBeEnabled()
  page.once('dialog', dialog => dialog.dismiss())
  await page.goBack()
  await expect.poll(() => page.evaluate(() => history.state.eights.page)).toBe('create')
  await expect(name).toHaveValue('Little Jay')
  page.once('dialog', dialog => dialog.accept())
  await button(page, /Back/).click()
  await expect(button(page, 'Create a room')).toBeVisible()
})

test('A failed username lookup stays on sign-in and the keypad accepts a keyboard', async ({ page }) => {
  await button(page, /Log in \/ Register/).click()
  await page.route('**/rest/v1/users?**', route => route.fulfill({ status: 403, json: {} }), { times: 1 })
  await page.getByLabel('Username').fill('Finch')
  await button(page, /Continue/).click()
  await expect(page.getByRole('alert')).toContainText('Could not check that username')
  await expect(page.getByLabel('Username')).toHaveValue('Finch')
  await button(page, /Continue/).click()
  await expect(heading(page, 'Enter your PIN')).toBeVisible()
  await page.keyboard.type('124')
  await page.keyboard.press('Backspace')
  await expect(page.getByRole('status')).toHaveText('2 of 5 digits entered')
  await button(page, 'Delete last digit').click()
  await expect(page.getByRole('status')).toHaveText('1 of 5 digits entered')
})

test('Stats refuses an incomplete scan and shows a rejected repair', { tag: '@once' }, async ({ page }) => {
  const token = btoa(JSON.stringify({ exp: Date.now() + 60000 })) + '.fixture'
  await page.evaluate(value => sessionStorage.setItem('adminSession', value), token)
  await button(page, /Admin/).click()
  await button(page, 'Stats').click()
  let complete = false
  let draws = 2
  await page.route('**/rest/v1/rooms?**', route => route.fulfill({
    json: [], headers: { 'content-range': complete ? '*/0' : '*/1' },
  }))
  await page.route('**/rest/v1/combatants?**', route => route.fulfill({
    json: [{ id: 'bird', name: 'Jay', draws }], headers: { 'content-range': '0-0/1' },
  }))
  const scan = button(page, /Scan for discrepancies/)
  await scan.click()
  await expect(page.getByRole('alert')).toContainText('Could not read all game history')
  const apply = button(page, 'Apply all fixes')
  await expect(apply).toHaveCount(0)
  complete = true
  await scan.click()
  await expect(apply).toBeVisible()
  draws = 3
  await apply.click()
  await expect(page.getByRole('alert')).toContainText('preview changed')
  await page.route('**/functions/v1/admin-action', route => route.fulfill({ status: 409, json: {} }))
  await apply.click()
  await expect(page.getByRole('alert')).toContainText('0 confirmed updates')
  await expect(apply).toHaveCount(0)
  await scan.click()
  await page.route('**/functions/v1/admin-action', route => {
    const { params } = route.request().postDataJSON()
    expect(params.diffs.draws).toEqual({ was: 3, now: 0 })
    draws = 0
    return route.fulfill({ json: { ok: true } })
  })
  await apply.click()
  await expect(page.getByText(/Updated 1/)).toBeVisible()
  await scan.click()
  await expect(page.getByText(/Nothing to fix/)).toBeVisible()
})

test('Chronicles and downloads hide future draft slots until the reveal', { tag: '@once' }, async ({ page }) => {
  const bird = { id: 'bird', ownerId: 'guest', name: 'Snow Goose', trapTarget: { targetId: 'owl', targetName: 'Hidden Owl' } }
  const owl = { id: 'owl', ownerId: 'guest', name: 'Hidden Owl' }
  const game = { id: 'MOON', code: 'MOON', phase: 'battle', createdAt: 12345678, currentRound: 1,
    rounds: [{ id: 'one', number: 1, winner: bird, combatants: [bird], picks: {} }],
    players: [{ id: 'guest', name: 'Finch' }], drafts: { guest: { names: ['Hidden Owl'] } },
    combatants: { guest: [bird, owl] } }
  await page.route('**/rest/v1/rooms?**', route => route.fulfill({ json: [{ data: game }] }))
  await button(page, /The Chronicles/).click()
  await button(page, /MOON/).click()
  await expect(heading(page, 'Combatant roster')).toBeVisible()
  await expect(page.getByText(/Hidden Owl/)).toHaveCount(0)
  // Inspect the exact Blob passed to Chromium. The isolated runner may cancel disk writes.
  await page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL)
    URL.createObjectURL = blob => {
      window.lastExport = blob
      return create(blob)
    }
  })
  for (const format of [/JSON/, /Plain text/]) {
    const download = page.waitForEvent('download')
    await button(page, format).click()
    const file = await download
    expect(file.suggestedFilename()).toMatch(format.test('JSON') ? /\.json$/ : /\.txt$/)
    const contents = await page.evaluate(() => window.lastExport.text())
    expect(contents).toContain('Snow Goose')
    expect(contents).not.toContain('Hidden Owl')
  }
  game.currentRound = 2
  game.rounds.push({ id: 'two', number: 2, combatants: [owl], picks: {} })
  await page.reload()
  await expect(button(page, 'View stats for Hidden Owl')).toBeVisible()
})

test('a slow lobby list distinguishes failed reads, retry and empty results', async ({ page }) => {
  const pending = Promise.withResolvers()
  let failed = false
  await page.route('**/rest/v1/rooms?**', async route => {
    const query = new URL(route.request().url()).searchParams
    if (query.has('id')) return route.fulfill({ status: 403, json: {} })
    if (query.get('data->>phase') !== 'eq.lobby' || failed) return route.fulfill({ json: [] })
    await pending.promise
    failed = true
    await route.fulfill({ status: 403, json: {} })
  })
  await button(page, 'Join a room').click()
  try {
    await expect(page.getByRole('status').filter({ hasText: /Checking open lobbies/ })).toBeVisible()
    await page.getByLabel('Room code').fill('MOON')
  } finally { pending.resolve() }
  await expect(page.getByText(/Could not load open lobbies/)).toBeVisible()
  await expect(page.getByText(/No open lobbies/)).toHaveCount(0)
  await button(page, 'Retry lobbies').click()
  await expect(page.getByText(/No open lobbies/)).toBeVisible()
  await expect(page.getByLabel('Room code')).toHaveValue('MOON')
  await button(page, 'Join room').click()
  await expect(page.getByRole('alert')).toContainText('Could not check the room')
  await expect(page.getByLabel('Room code')).toHaveValue('MOON')
})

test('room setup and Join reflow at double size', async ({ page }) => {
  // Double the rendered size with a 320 CSS pixel content area.
  await page.setViewportSize({ width: 640, height: 960 })
  await page.addStyleTag({ content: 'html { zoom: 2 }' })
  for (const [action, title] of [['Create a room', 'New room'], ['Join a room', 'Join room']]) {
    await button(page, action).click()
    await expect(heading(page, title)).toBeVisible()
    const overflow = await page.evaluate(() => {
      const viewport = document.documentElement.clientWidth
      return Array.from(document.querySelectorAll('button,input,select,textarea,h2'))
        .filter(el => {
          const box = el.getBoundingClientRect()
          return box.left < -1 || box.right > viewport + 1
        }).map(el => el.outerHTML.slice(0, 100))
    })
    expect(overflow).toEqual([])
    await page.goBack()
  }
})

test('Home still works after choosing to keep unsaved work', async ({ page }) => {
  await createTable(buildResolved('winner', { settings: { arenaEvolutionEnabled: true } })).seat(page, 'p0')
  await button(page, /Evolve arena/).click()
  const name = page.getByLabel('New name')
  await name.fill('The Flooded Laundromat')
  page.once('dialog', dialog => dialog.dismiss())
  await button(page, /Home/).click()
  await expect.poll(() => page.evaluate(() => history.state.eights.page)).toBe('game')
  await expect(name).toHaveValue('The Flooded Laundromat')
  page.once('dialog', dialog => dialog.accept())
  await button(page, /Home/).click()
  await expect(button(page, 'Create a room')).toBeVisible()
})

test('an original changed elsewhere is not overwritten from the Workshop or its own page', { tag: '@once' }, async ({ page }) => {
  const row = { id: 'bird', name: 'Snow Goose', owner_id: 'p', owner_name: 'Finch', bio: 'A traveller.', bio_history: [], text_version: 2, tags: [], status: 'stashed', source: 'created', wins: 0, losses: 0, draws: 0 }
  const saves = []
  await page.route('**/rpc/eights_session', route => route.fulfill({ json: { id: 'p', username: 'Finch' } }))
  await page.route('**/rpc/eights_save_workshop_combatant', route => {
    saves.push(route.request().postDataJSON().p_expected_version)
    return route.fulfill({ status: 400, json: { code: 'P0001', message: 'This combatant changed since you opened it.', details: 'stale' } })
  })
  await page.route('**/rest/v1/combatants?*', route => {
    const request = route.request()
    if (request.method() === 'PATCH') {
      saves.push(new URL(request.url()).searchParams.get('text_version'))
      // Someone saved between opening the editor and pressing Save.
      row.text_version++
      return route.fulfill({ json: [] })
    }
    return route.fulfill({ json: request.headers().accept?.includes('vnd.pgrst.object') ? row : [row] })
  })
  await page.reload()
  await button(page, /The Workshop/).click()
  await button(page, 'Edit').click()
  await page.getByPlaceholder(/Give them a line/).fill('Written blind')
  await button(page, 'Save').click()
  await expect(page.getByText(/changed since you opened it. Copy your words/)).toBeVisible()
  await expect(page.getByPlaceholder(/Give them a line/)).toHaveValue('Written blind')
  page.once('dialog', dialog => dialog.accept())
  await button(page, 'Cancel').click()

  await page.evaluate(() => history.replaceState({ eights: { page: 'fighter', id: 'bird', index: 1 } }, ''))
  await page.reload()
  await button(page, 'Edit').click()
  await page.locator('textarea').fill('Also blind')
  await button(page, 'Save').click()
  await expect(page.getByRole('alert')).toContainText('changed since you opened it')
  await expect(page.locator('textarea')).toHaveValue('Also blind')
  expect(saves).toEqual([2, 'eq.2'])
})

test('a canceled room does not use up a season', async ({ page }) => {
  const season = { id: 'spring', owner_id: 'guest', owner_name: 'Finch', name: 'Spring Cup', status: 'active',
    series_count: 1, series_played: 1, players: [], votes: {} }
  const writes = []
  await page.route('**/rest/v1/seasons?**', route => {
    if (route.request().method() === 'PATCH') writes.push(route.request().postDataJSON())
    return route.fulfill({ json: new URL(route.request().url()).searchParams.has('id') ? season : [season] })
  })
  await page.route('**/rest/v1/rooms?*', route => route.fulfill({ json: [{ data: {
    id: 'GONE', code: 'GONE', seasonId: 'spring', phase: 'ended', cancelledAt: 2, createdAt: 1, host: 'guest',
    players: [{ id: 'guest', name: 'Finch' }], combatants: {}, rounds: [],
  } }] }))
  await button(page, /The Chronicles/).click()
  await button(page, /Seasons/).click()
  await button(page, /Spring Cup/).click()
  await expect(page.getByText('0 / 1 series played')).toBeVisible()
  await expect(button(page, /Start first series/)).toBeVisible()
  expect(writes).toEqual([])
})

test('a season closes once its last series has been played', async ({ page }) => {
  const season = { id: 'spring', owner_id: 'guest', owner_name: 'Finch', name: 'Spring Cup', status: 'active',
    series_count: 1, series_played: 1, players: [], votes: {} }
  await page.route('**/rest/v1/seasons?**', route => {
    if (route.request().method() === 'PATCH') Object.assign(season, route.request().postDataJSON())
    return route.fulfill({ json: new URL(route.request().url()).searchParams.has('id') ? season : [season] })
  })
  await page.route('**/rest/v1/rooms?*', route => route.fulfill({ json: [{ data: {
    id: 'DONE', code: 'DONE', seasonId: 'spring', phase: 'ended', createdAt: 1, host: 'guest',
    players: [{ id: 'guest', name: 'Finch' }], combatants: {}, rounds: [],
  } }] }))
  await button(page, /The Chronicles/).click()
  await button(page, /Seasons/).click()
  await button(page, /Spring Cup/).click()
  await expect.poll(() => season.status).toBe('ended')
  await expect(page.getByText('1 / 1 series played')).toBeVisible()
})

test('a season participant can open the season and see ballots without owner controls', async ({ page }) => {
  const season = {
    id: 'S1', name: 'Spring Season', owner_id: 'p1', owner_name: 'Owner',
    status: 'ended', series_count: 1, series_played: 1, created_at: '2026-01-01T00:00:00Z',
    players: [{ name: 'Owner' }, { name: 'Guest' }],
    votes: { favoriteCombatantAwardId: 'A1', mostCreativeAwardId: 'A2' },
  }
  const room = {
    id: 'RM1', code: 'RM1', seasonId: 'S1', phase: 'ended', createdAt: 12345678, rounds: [],
    players: [{ id: 'p1', name: 'Owner' }, { id: 'p2', name: 'Guest' }], combatants: {},
  }
  const award = id => ({
    id, type: 'favorite_combatant', layer: 'season', scope_id: 'S1', result: null, votes: [],
    ballot_state: { phase: 'nomination', voters: { p1: 'Owner', p2: 'Guest' }, lockedVoterIds: [], nominees: [{ id: 'c1', name: 'Moss' }] },
  })
  await page.route('**/rpc/eights_session', route => route.fulfill({ json: { id: 'p2', username: 'Guest' } }))
  await page.route('**/rest/v1/seasons?*', route => {
    const params = new URL(route.request().url()).searchParams
    if (params.get('owner_id') === 'eq.p2') return route.fulfill({ json: [] })
    if (params.get('id') === 'eq.S1') return route.fulfill({ json: season })
    return route.fulfill({ json: [season] })
  })
  await page.route('**/rest/v1/rooms?*', route => route.fulfill({ json: [{ data: room }] }))
  await page.route('**/rest/v1/awards?*', route => {
    const id = new URL(route.request().url()).searchParams.get('id')?.replace(/^eq\./, '')
    return route.fulfill({ json: id ? award(id) : [] })
  })
  await page.route('**/rest/v1/votes?*', route => route.fulfill({ json: [] }))

  await page.reload()
  await button(page, /The Chronicles/).click()
  await button(page, /Seasons/).click()
  await button(page, /Spring Season/).click()
  await expect(heading(page, 'Spring Season')).toBeVisible()
  await expect(page.getByText('This entry is unavailable.')).toHaveCount(0)
  await expect(page.getByText('Favorite combatant of the season')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Moss' }).first()).toBeVisible()
  for (const label of ['Start first series', 'Start next series', 'Close season early', 'Close ballot early', 'Season tone']) {
    await expect(button(page, new RegExp(label))).toHaveCount(0)
  }
})

test('an old link to an ended game offers the summary and eligible continuation', { tag: '@once' }, async ({ page }) => {
  const rooms = {
    DONE: { id: 'DONE', code: 'DONE', phase: 'ended', createdAt: 12345678, rounds: [], players: [{ id: 'p0', name: 'Robin' }], combatants: {} },
    BEND: { id: 'BEND', code: 'BEND', mode: 'brackets', phase: 'ended', endedReason: 'early', createdAt: 12345678, rounds: [], players: [{ id: 'p0', name: 'Robin' }], settings: { fieldSize: 4, arenaCount: 2 } },
    OLD1: { id: 'OLD1', code: 'OLD1', phase: 'ended', nextRoomId: 'NEXT', createdAt: 12345678, rounds: [], players: [{ id: 'p0', name: 'Robin' }], combatants: {} },
    NEXT: { id: 'NEXT', code: 'NEXT', _revision: 1, host: 'p0', phase: 'draft', currentRound: 0, rounds: [], players: [{ id: 'p0', name: 'Robin' }], combatants: {}, settings: { rosterSize: 2 } },
  }
  let actor = 'p0'
  let failNext = false
  await page.route('**/rpc/eights_session', route => route.fulfill({ json: { id: actor, username: actor === 'p0' ? 'Robin' : 'Guest' } }))
  await page.route('**/rpc/eights_bracket_view', route => {
    const id = route.request().postDataJSON()?.p_room_id
    return route.fulfill({ json: rooms[id] || null })
  })
  await page.route('**/rest/v1/rooms?*', route => {
    const id = new URL(route.request().url()).searchParams.get('id')?.replace(/^eq\./, '')
    if (failNext && id === 'NEXT') return route.fulfill({ status: 500, json: { message: 'server error' } })
    const room = rooms[id]
    return route.fulfill({ json: room ? [{ data: room }] : [] })
  })

  // Ended game without continuation: offers summary.
  await page.goto('/?join=DONE')
  await button(page, 'Join room').click()
  await expect(page.getByText('This game has ended.')).toBeVisible()
  await expect(button(page, 'Join the next game')).toHaveCount(0)
  await button(page, 'See how it went').click()
  await expect(heading(page, 'DONE')).toBeVisible()

  // Spectator link to an ended Brackets game: opens BracketHistory summary.
  await page.goto('/?spectate=BEND')
  await button(page, 'Join room').click()
  await expect(button(page, 'See how it went')).toBeVisible()
  await button(page, 'See how it went').click()
  await expect(page.getByText(/Ended early|No champion/i).first()).toBeVisible()

  // Lookup failure on continuation surfaces a connection message while keeping summary.
  failNext = true
  await page.goto('/?join=OLD1')
  await button(page, 'Join room').click()
  await expect(page.getByText(/Could not check for the next game/)).toBeVisible()
  await expect(button(page, 'See how it went')).toBeVisible()
  await expect(button(page, 'Join the next game')).toHaveCount(0)
  failNext = false

  // Ended game with continuation where player had a seat: offers both and enters NEXT.
  await page.goto('/?join=OLD1')
  await button(page, 'Join room').click()
  await expect(button(page, 'See how it went')).toBeVisible()
  await button(page, 'Join the next game').click()
  await expect.poll(() => page.evaluate(() => history.state.eights.id)).toBe('NEXT')

  // Stranger holding an old link: hidden when continuation is closed, offered when open lobby.
  actor = 'stranger'
  await page.goto('/?join=OLD1')
  await button(page, 'Join room').click()
  await expect(button(page, 'See how it went')).toBeVisible()
  await expect(button(page, 'Join the next game')).toHaveCount(0)

  rooms.NEXT.phase = 'lobby'
  await page.getByRole('status').getByRole('button', { name: 'Back' }).click()
  await button(page, 'Join room').click()
  await expect(button(page, 'Join the next game')).toBeVisible()
})

test('the PIN keypad takes a digit typed the moment it appears', async ({ page }) => {
  await page.locator('.account-menu > button').click()
  await page.locator('.account-menu').getByRole('button', { name: /Log in/ }).click()
  await page.getByLabel('Username').fill('Finch')
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('.pin-key')) return
      observer.disconnect()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '1' }))
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
  await button(page, /Continue/).click()
  await expect(heading(page, 'Enter your PIN')).toBeVisible()
  await expect(page.getByText('1 of 5 digits entered')).toBeAttached()
})

test.describe('the Motion setting', () => {
  test.use({ storageState: motion() })

  const account = page => page.locator('.account-menu > button')
  const group = page => page.getByRole('group', { name: 'Motion' })
  const level = (page, name) => group(page).getByRole('radio', { name, exact: true })
  const followed = page => expect(group(page)).toHaveAccessibleDescription('Following your device')
  const chosen = page => expect(group(page)).toHaveAccessibleDescription('Your choice on this device')
  const tapOrClick = (control, hasTouch) => hasTouch ? control.tap() : control.click()

  test('works by keyboard, and Escape returns to the account button', async ({ page }) => {
    await account(page).press('Enter')
    await page.keyboard.press('Tab')
    await expect(level(page, 'Full')).toBeFocused()
    await followed(page)
    // The radio itself is invisible, so its segment has to show the ring.
    await expect(group(page).locator('label').first()).toHaveCSS('outline-style', 'solid')
    await page.keyboard.press('Space')
    await expect(level(page, 'Full')).toBeChecked()
    await chosen(page)
    await page.keyboard.press('ArrowRight')
    await expect(level(page, 'Reduced')).toBeChecked()
    await chosen(page)
    await page.keyboard.press('ArrowRight')
    await expect(level(page, 'Off')).toBeChecked()
    await expect(level(page, 'Off')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(group(page)).toHaveCount(0)
    await expect(account(page)).toBeFocused()
  })

  test('takes a tap anywhere in a segment and stays open', async ({ page, hasTouch }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await tapOrClick(account(page), hasTouch)
    for (const segment of await group(page).locator('label').all()) {
      const box = await segment.boundingBox()
      expect(box.height).toBeGreaterThanOrEqual(36)
      expect(box.width).toBeGreaterThanOrEqual(36)
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(320)
    }
    const logIn = page.locator('.account-menu').getByRole('button', { name: /Log in/ })
    const before = await logIn.boundingBox()
    const { x, y, height } = await group(page).locator('label').last().boundingBox()
    await (hasTouch ? page.touchscreen.tap(x + 3, y + height - 3) : page.mouse.click(x + 3, y + height - 3))
    await expect(level(page, 'Off')).toBeChecked()
    await chosen(page)
    expect(await logIn.boundingBox()).toEqual(before)
    await tapOrClick(group(page).getByText('Motion', { exact: true }), hasTouch)
    await expect(group(page)).toBeVisible()
    // The open menu covers the title at this width.
    await tapOrClick(page.getByText('The game of improbable battles'), hasTouch)
    await expect(group(page)).toHaveCount(0)
  })

  test('follows the device until a choice is made', async ({ page, hasTouch }) => {
    await account(page).click()
    await expect(level(page, 'Full')).toBeChecked()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(level(page, 'Reduced')).toBeChecked()
    await followed(page)
    // Tapping the option already in effect makes it the player's own.
    await tapOrClick(level(page, 'Reduced'), hasTouch)
    await chosen(page)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(level(page, 'Reduced')).toBeChecked()
    await tapOrClick(level(page, 'Full'), hasTouch)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(level(page, 'Full')).toBeChecked()
    await chosen(page)
  })

  test('Reset follows the device again, and moves nothing', async ({ page, hasTouch }) => {
    await account(page).click()
    const logIn = page.locator('.account-menu').getByRole('button', { name: /Log in/ })
    const reset = group(page).getByRole('button', { name: 'Reset to follow your device' })
    const before = await logIn.boundingBox()
    await expect(reset).toHaveCount(0)
    await tapOrClick(level(page, 'Off'), hasTouch)
    await expect(page.locator('html')).toHaveAttribute('data-still', '')
    expect(await logIn.boundingBox()).toEqual(before)
    expect((await reset.boundingBox()).height).toBeGreaterThanOrEqual(36)
    await reset.press('Enter')
    await followed(page)
    await expect(level(page, 'Full')).toBeFocused()
    await expect(page.locator('html')).not.toHaveAttribute('data-still')
    expect(await logIn.boundingBox()).toEqual(before)
    await page.reload()
    await account(page).click()
    await followed(page)
  })

  test('the selected option stands out in forced colors', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' })
    await account(page).click()
    // Computed style still reports the color that was replaced, so compare what is painted beside each label.
    const [selected, second, third] = await Promise.all((await group(page).locator('label').all()).map(async segment => {
      const { x, y } = await segment.boundingBox()
      return page.screenshot({ clip: { x: Math.ceil(x) + 6, y: Math.ceil(y) + 6, width: 4, height: 4 } })
    }))
    expect(second.equals(third)).toBe(true)
    expect(selected.equals(second)).toBe(false)
  })

  test('an unknown saved value follows the device', { tag: '@once' }, async ({ page }) => {
    await page.evaluate(() => localStorage.setItem('eights_motion', 'sideways'))
    await page.reload()
    await account(page).click()
    await expect(level(page, 'Full')).toBeChecked()
    await followed(page)
  })

  test('a choice survives reload, login and logout without a request', async ({ page }) => {
    const player = { id: 'p', username: 'Finch' }
    await page.route('**/rpc/eights_login', route => route.fulfill({ json: { ...player, token: 'account-token' } }))
    await page.route('**/rpc/eights_session', route => route.fulfill({
      json: route.request().postDataJSON().p_token === 'account-token' ? player : { id: 'guest' },
    }))
    const isKept = async () => {
      await account(page).click()
      await expect(level(page, 'Off')).toBeChecked()
      await chosen(page)
    }
    await expect(page.locator('.ticker-window')).toBeVisible()
    await account(page).click()
    await page.waitForLoadState('networkidle')
    const requests = []
    const note = request => requests.push(request.url())
    page.on('request', note)
    for (const name of ['Reduced', 'Full', 'Off']) await level(page, name).click()
    await chosen(page)
    await page.waitForLoadState('networkidle')
    page.off('request', note)
    expect(requests).toEqual([])
    await page.reload()
    await isKept()
    await page.locator('.account-menu').getByRole('button', { name: /Log in/ }).click()
    await page.getByLabel('Username').fill('Finch')
    await button(page, /Continue/).click()
    await expect(heading(page, 'Enter your PIN')).toBeVisible()
    await page.keyboard.type('12345')
    await expect(account(page)).toContainText('Finch')
    await isKept()
    await page.reload()
    await expect(account(page)).toContainText('Finch')
    await isKept()
    await page.locator('.account-menu').getByRole('button', { name: 'Log out' }).click()
    await expect(account(page)).toContainText('Guest')
    await isKept()
  })

  test('the ticker scrolls on Full only and can be read by keyboard when still', async ({ page }) => {
    const ticker = page.locator('.ticker-window')
    const running = () => ticker.evaluate(el => el.getAnimations({ subtree: true }).length)
    await expect(ticker).toBeVisible()
    expect(await running()).toBe(1)
    await expect(ticker).not.toHaveAttribute('tabindex')
    await account(page).click()
    for (const name of ['Reduced', 'Off']) {
      await level(page, name).click()
      await expect(page.getByRole('region', { name: 'Ticker' })).toBeVisible()
      expect(await running()).toBe(0)
    }
    await ticker.focus()
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => ticker.evaluate(el => el.scrollLeft)).toBeGreaterThan(0)
    await account(page).click()
    await level(page, 'Full').click()
    await expect.poll(running).toBe(1)
    expect(await ticker.evaluate(el => el.scrollLeft)).toBe(0)
    await expect(ticker).not.toHaveAttribute('tabindex')
  })
})
