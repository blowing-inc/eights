import { expect, test } from '@playwright/test'
import { buildBracket, buildDraft, serveBracket } from './bracket-fixtures.js'
import { buildRoom, cards, createTable, portrait } from './matchup-fixtures.js'
import { motion } from './motion.js'
import { outcome, outcomes } from './results-fixtures.js'

// Pages, lists, seats and the step between rounds. The rest of the suite runs on Off,
// where the same changes simply appear. A movement is counted, held or waited out, so
// nothing here depends on how fast the machine is.
const button = (page, name) => page.getByRole('button', { name }).first()

// Notes everything Motion sets moving, and can hold it on its first frame.
async function watch(page) {
  await page.addInitScript(() => {
    window.moved = []
    window.touched = new Set()
    const real = Element.prototype.animate
    Element.prototype.animate = function (keyframes, options) {
      const animation = real.call(this, keyframes, options)
      const frames = JSON.stringify(keyframes)
      if (!/transform|opacity/.test(frames) || this.closest('.matchup-details')) return animation
      const { entry, seat, seatMark, combatant } = this.dataset
      const what = entry ? 'entry ' + entry : seat ? 'seat ' + seat : seatMark ? 'mark ' + seatMark : combatant ? 'card ' + combatant : this.matches('.portrait') ? 'portrait' : 'page'
      window.moved.push({ what, how: frames.includes('transform') ? 'travel' : 'fade', frames, time: animation.effect.getComputedTiming().endTime })
      window.touched.add(this)
      if (window.hold) animation.pause()
      return animation
    }
  })
}
const moved = page => page.evaluate(() => window.moved.map(m => m.what + ' ' + m.how).sort())
const forget = page => page.evaluate(() => { window.moved = [] })
const hold = (page, held) => page.evaluate(held => {
  window.hold = held
  if (!held) document.getAnimations().forEach(a => a.play())
}, held)
// Nothing is moving and nothing was left behind. The ticker on Home never stops.
const settled = page => expect.poll(() => page.evaluate(() => ({
  moving: document.getAnimations().filter(a => a.playState !== 'finished' && !(a instanceof CSSAnimation)).length,
  left: [...window.touched].filter(el => el.style.transform || el.style.opacity || el.style.transition).length,
}))).toEqual({ moving: 0, left: 0 })
// Motion has downloaded, so the next change may move.
const ready = page => page.waitForFunction(() => performance.getEntriesByType('resource').some(r => r.name.includes('motionEngine'))).then(() => page.waitForTimeout(100))

// The Cast, served from a list this test can reorder, hold back or answer late.
async function serveCast(page, { portraits = [] } = {}) {
  const cast = { asked: [], gate: null, order: ['Moss', 'Nova', 'Sock'], total: 3 }
  await watch(page)
  await page.routeWebSocket('**/realtime/**', () => {})
  await page.route('**/storage/v1/object/public/portraits/*', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" width="512" height="512"><path fill="#63c8f2" d="M0 0h8v8H0z"/></svg>' }))
  await page.route('**/rest/v1/**', async route => {
    const url = new URL(route.request().url())
    const endpoint = url.pathname.split('/').pop()
    if (endpoint === 'eights_guest_session') return route.fulfill({ json: { id: 'guest', token: 'fixture' } })
    if (endpoint === 'eights_session') return route.fulfill({ json: { id: 'guest' } })
    if (endpoint === 'combatant_portraits') return route.fulfill({ json: portraits })
    if (endpoint !== 'combatants') return route.fulfill({ json: [], headers: { 'content-range': '*/0' } })
    const order = url.searchParams.get('order') || ''
    const names = order.startsWith('losses') ? [...cast.order].reverse() : order.startsWith('name') ? ['Fog', ...cast.order.slice(0, 2)] : cast.order
    cast.asked.push(url.search)
    await cast.gate?.(order)
    return route.fulfill({ json: names.map(name => ({ id: name.toLowerCase(), name, owner_id: 'p', owner_name: 'Finch', bio: 'Quiet.', wins: 2, losses: 1, tags: [] })), headers: { 'content-range': '0-2/' + cast.total } })
  })
  return cast
}
const entries = page => page.locator('.cast-card').evaluateAll(all => all.map(el => el.dataset.entry))

async function sit(page, { actor = 'p1', ...room } = {}) {
  await watch(page)
  const table = createTable(buildRoom({ count: 3, ...room }))
  await table.seat(page, actor)
  await table.live(page)
  await expect(page.locator('.matchup')).toHaveAttribute('data-motion', /./)
  await settled(page)
  await forget(page)
  return table
}
async function sitBefore(page, phase, room = {}) {
  await watch(page)
  const base = buildRoom({ count: 3 })
  const table = createTable({ ...base, phase, rounds: [], currentRound: 0, combatants: {}, ...room(base) })
  await table.seat(page, 'p1', phase === 'lobby' ? 'Players (3)' : 'Draft submitted!')
  await table.listens(page, ['rooms'])
  await ready(page)
  await settled(page)
  await forget(page)
  return table
}

test.describe('on Full', () => {
  test.use({ storageState: motion('full') })

  test('pages come in from opposite sides, and a reload does not move', async ({ page }) => {
    await serveCast(page)
    await page.goto('/')
    await ready(page)
    expect(await moved(page)).toEqual([])
    const side = () => page.evaluate(() => Math.sign(parseFloat(window.moved.find(m => m.what === 'page' && m.how === 'travel').frames.match(/translate3d\((-?\d+)/)[1])))
    await button(page, 'Create a room').click()
    await expect(page.locator('#host-name')).toBeVisible()
    await expect.poll(() => moved(page)).toContain('page travel')
    expect(await side()).toBe(1)
    await settled(page)
    await forget(page)
    await button(page, /^Back$/).click()
    await expect(button(page, 'Create a room')).toBeVisible()
    await expect.poll(() => moved(page)).toContain('page travel')
    expect(await side()).toBe(-1)
    await settled(page)
    await button(page, 'Create a room').click()
    await settled(page)
    await page.reload()
    await expect(page.locator('#host-name')).toBeVisible()
    await ready(page)
    expect(await moved(page)).toEqual([])
  })

  test('a page that is still downloading comes in once it is there, and never widens the document', async ({ page }) => {
    await serveCast(page)
    const screen = Promise.withResolvers()
    await page.route('**/src/screens/PlayersScreen.jsx*', async route => { await screen.promise; await route.continue() })
    await page.goto('/')
    await ready(page)
    await button(page, /Players/).click()
    await expect(page.locator('.page-status')).toBeVisible()
    expect(await moved(page)).toEqual([])
    await hold(page, true)
    screen.resolve()
    await expect.poll(() => moved(page)).toContain('page travel')
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
    await button(page, /^Back$/).click() // a held page does not hold anyone up
    await expect(button(page, 'Create a room')).toBeVisible()
    await hold(page, false)
    await settled(page)
  })

  test('the tapped portrait lands on the record, and without one the page opens as usual', async ({ page }) => {
    await serveCast(page, { portraits: [{ ...portrait('f0'), combatant_id: 'moss' }] })
    await page.goto('/')
    await ready(page)
    await button(page, /The Archive/).click()
    const small = page.locator('[data-entry=moss] .portrait[data-filled=true]')
    await expect(small).toBeVisible()
    await settled(page)
    await forget(page)
    const from = await small.boundingBox()
    await hold(page, true)
    await page.locator('[data-entry=moss]').click()
    await expect(page.getByRole('heading', { name: 'Moss' }).first()).toBeVisible()
    await expect.poll(() => moved(page)).toContain('portrait travel')
    expect(await moved(page)).not.toContain('page travel')
    const at = await page.locator('[data-carry] .portrait').boundingBox()
    for (const side of ['x', 'y', 'width', 'height']) expect(Math.abs(at[side] - from[side])).toBeLessThan(1)
    const art = page.locator('[data-carry] .portrait')
    await expect(art).toHaveAttribute('data-filled', 'true')
    // Seen from the first frame, whatever fades in around it.
    expect(await art.evaluate(el => { let seen = 1; for (; el; el = el.parentElement) seen *= getComputedStyle(el).opacity; return seen })).toBe(1)
    await hold(page, false)
    await settled(page)
    await page.goBack()
    await expect(small).toBeVisible()
    await settled(page)
    await forget(page)
    await page.locator('[data-entry=nova]').click()
    await expect.poll(() => moved(page)).toContain('page travel')
    expect(await moved(page)).not.toContain('portrait travel')
  })

  test('a record that is slow to download comes in as a page', async ({ page }) => {
    await serveCast(page, { portraits: [{ ...portrait('f0'), combatant_id: 'moss' }] })
    const screen = Promise.withResolvers()
    await page.route('**/src/screens/GlobalCombatantDetail.jsx*', async route => { await screen.promise; await route.continue() })
    await page.goto('/')
    await ready(page)
    await button(page, /The Archive/).click()
    await expect(page.locator('[data-entry=moss] .portrait[data-filled=true]')).toBeVisible()
    await settled(page)
    await forget(page)
    await page.locator('[data-entry=moss]').click()
    await expect(page.locator('.page-status')).toBeVisible()
    await page.waitForTimeout(450)
    screen.resolve()
    await expect.poll(() => moved(page)).toContain('page travel')
    expect(await moved(page)).not.toContain('portrait travel')
  })

  test('Back returns to the same place and focus, and a refused leave does not move', async ({ page }) => {
    const cast = await serveCast(page)
    cast.order = Array.from({ length: 24 }, (_, i) => 'Moss ' + i)
    await page.goto('/')
    await ready(page)
    await button(page, /The Archive/).click()
    const last = page.locator('.cast-card').last()
    await last.scrollIntoViewIfNeeded()
    await settled(page)
    const scroll = await page.evaluate(() => scrollY)
    expect(scroll).toBeGreaterThan(100)
    const key = await last.getAttribute('data-focus-key')
    await last.click()
    await expect(page.locator('.cast-card')).toHaveCount(0)
    await settled(page)
    await page.goBack()
    await expect(page.locator('[data-focus-key="' + key + '"]')).toBeFocused()
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(scroll)
    await settled(page)
    await button(page, /^Back$/).click()
    await button(page, 'Create a room').click()
    await page.locator('#host-name').fill('Finch')
    await settled(page)
    await forget(page)
    const asked = page.waitForEvent('dialog').then(dialog => dialog.dismiss())
    await button(page, /^Back$/).click()
    await asked
    await expect(page.locator('#host-name')).toHaveValue('Finch')
    expect(await moved(page)).toEqual([])
  })

  test('a sorted list keeps its entries until the new order arrives, then slides them', async ({ page }) => {
    const cast = await serveCast(page)
    await page.goto('/')
    await ready(page)
    await button(page, /The Archive/).click()
    await expect.poll(() => entries(page)).toEqual(['moss', 'nova', 'sock'])
    await settled(page)
    await forget(page)
    const reply = Promise.withResolvers()
    cast.gate = () => reply.promise
    await button(page, 'Losses').click()
    await expect(page.locator('.card-grid')).toHaveAttribute('aria-busy', 'true')
    expect(await entries(page)).toEqual(['moss', 'nova', 'sock'])
    await expect(page.getByText('Loading…')).toHaveCount(0)
    reply.resolve()
    await expect.poll(() => entries(page)).toEqual(['sock', 'nova', 'moss'])
    expect(await moved(page)).toEqual(['entry moss travel', 'entry sock travel'])
    await settled(page)
    await forget(page)
    await button(page, 'A–Z').click()
    await expect.poll(() => entries(page)).toEqual(['fog', 'moss', 'nova'])
    expect(await moved(page)).toContain('entry fog fade')
    await settled(page)
  })

  test('a slow reply to an earlier sort is dropped', async ({ page }) => {
    const cast = await serveCast(page)
    await page.goto('/')
    await button(page, /The Archive/).click()
    await expect.poll(() => entries(page)).toEqual(['moss', 'nova', 'sock'])
    const slow = Promise.withResolvers()
    cast.gate = order => order.startsWith('losses') ? slow.promise : undefined
    await button(page, 'Losses').click()
    await button(page, 'A–Z').click()
    await expect.poll(() => entries(page)).toEqual(['fog', 'moss', 'nova'])
    const late = page.waitForResponse(r => r.url().includes('order=losses'))
    slow.resolve()
    await (await late).finished()
    await page.waitForTimeout(100)
    expect(await entries(page)).toEqual(['fog', 'moss', 'nova'])
  })

  test('the next page of a list starts at its top, and an entry can be opened while it moves', async ({ page }) => {
    const cast = await serveCast(page)
    cast.order = Array.from({ length: 24 }, (_, i) => 'Moss ' + i)
    cast.total = 60
    await page.goto('/')
    await ready(page)
    await button(page, /The Archive/).click()
    await expect(page.locator('.cast-card')).toHaveCount(24)
    cast.order = cast.order.map(name => name + ' again')
    await button(page, 'Next').click()
    await expect(page.locator('.cast-card').first()).toContainText('Moss 0 again')
    await expect(page.locator('.cast-card').first()).toBeInViewport()
    await settled(page)
    await hold(page, true)
    await button(page, 'Losses').click()
    await expect(page.locator('.cast-card').first()).toContainText('Moss 23 again')
    await page.locator('.cast-card', { hasText: 'Moss 0 again' }).click() // still drawn at its old place
    await expect(page.getByRole('heading', { name: 'Moss 0 again' }).first()).toBeVisible()
  })

  test('a search still waiting to be sent does not undo a newer sort', async ({ page }) => {
    await serveCast(page)
    const asked = []
    await page.route('**/rest/v1/**users**', route => {
      asked.push(new URL(route.request().url()).searchParams.get('order'))
      return route.fulfill({ json: [{ id: 'p', username: 'Finch' }], headers: { 'content-range': '0-0/1' } })
    })
    await page.goto('/')
    await button(page, /Players/).click()
    await expect(page.locator('[data-entry=p]')).toBeVisible()
    await page.getByPlaceholder('Search by username…').fill('fin')
    await button(page, 'Newest').click()
    await page.waitForTimeout(500)
    expect(asked.at(-1)).toContain('created_at')
  })

  test('seats make room as someone joins, and close up as someone leaves', async ({ page }) => {
    const table = await sitBefore(page, 'lobby', () => ({}))
    table.update((_, room) => { room.players.splice(1, 0, { id: 'new', name: 'Winter', color: '#123456' }) })
    await expect(page.getByText('Players (4)')).toBeVisible()
    const joined = await moved(page)
    expect(joined).toContain('seat new fade')
    expect(joined).toContain('seat p1 travel')
    expect(joined).not.toContain('seat p0 travel')
    await settled(page)
    await forget(page)
    table.update((_, room) => { room.players = room.players.filter(p => p.id !== 'new') })
    await expect(page.getByText('Players (3)')).toBeVisible()
    expect(await moved(page)).toEqual(['seat p1 travel', 'seat p2 travel'])
    await settled(page)
  })

  test('a lock-in fades in one mark, and the draft ending brings up the next page', async ({ page }) => {
    const table = await sitBefore(page, 'draft', base => ({ combatants: { p1: base.combatants.p1 } }))
    const ready = structuredClone(buildRoom({ count: 3 }).combatants)
    table.update((_, room) => { room.combatants.p0 = ready.p0 })
    await expect(page.getByText('Locked in ✓')).toHaveCount(2)
    expect(await moved(page)).toEqual(['mark p0 fade'])
    await settled(page)
    await forget(page)
    table.update((_, room) => { room.combatants.p2 = ready.p2; room.phase = 'battle' })
    await expect(page.getByText('Draft submitted!')).toHaveCount(0)
    await expect.poll(() => moved(page)).toContain('page travel')
    await settled(page)
  })

  for (const [role, actor] of [['the host', 'p0'], ['a player', 'p1'], ['a spectator', 's']]) test(`${role} sees the next matchup rise together, once`, async ({ page }) => {
    const table = await sit(page, { actor })
    table.update((round, room) => { Object.assign(round, outcomes.winner.result(round.combatants), { resolvedAt: 5 }); room.phase = 'battle' })
    await expect(outcome(page)).toContainText('Moss wins')
    expect(new Set(await moved(page))).toEqual(new Set(['card f0 travel', 'card f1 travel', 'card f2 travel', ...(await moved(page)).filter(m => m.startsWith('page'))]))
    expect(await page.evaluate(() => window.moved.some(m => m.what.startsWith('card') && m.time !== 900))).toBe(false) // the reveal alone
    await settled(page)
    await forget(page)
    table.update((round, room) => {
      room.rounds.push({ ...round, id: 'r2', number: 2, winner: null, resolvedAt: undefined, picks: {} })
      room.currentRound = 2
      room.phase = 'voting'
    })
    await expect(page.getByRole('heading', { name: /Round 2/ })).toBeVisible()
    expect((await moved(page)).filter(m => m.endsWith('travel'))).toEqual(['card f0 travel', 'card f1 travel', 'card f2 travel'])
    expect(await page.evaluate(() => [...new Set(window.moved.map(m => m.time))])).toEqual([350])
    await settled(page)
    // A pick is not news.
    await forget(page)
    table.update(round => { round.picks = { p2: 'f0' } })
    await expect(page.locator('.round-sidebar')).toContainText('Picked')
    expect(await moved(page)).toEqual([])
  })

  test('a reopened round takes its cards back, and two quick changes end on the newest', async ({ page }) => {
    const table = await sit(page)
    const win = at => (round, room) => { Object.assign(round, outcomes.winner.result(round.combatants), { resolvedAt: at }); room.phase = 'battle' }
    const undo = (round, room) => { delete round.winner; delete round.resolvedAt; room.phase = 'voting' }
    const places = () => cards(page).evaluateAll(all => all.map(el => { const { x, y, width } = el.getBoundingClientRect(); return [el.dataset.combatant, Math.round(x), Math.round(y), Math.round(width)] }))
    const start = await places()
    table.update(win(5))
    await settled(page)
    await forget(page)
    table.update(undo)
    await expect(button(page, /^Vote for/)).toBeVisible()
    expect(await moved(page)).toEqual(['card f0 travel', 'card f1 travel', 'card f2 travel'])
    await settled(page)
    expect(await places()).toEqual(start)
    await hold(page, true)
    table.update(win(6))
    await expect(outcome(page)).toContainText('Moss wins')
    table.update(undo)
    await button(page, /^Vote for Moss/).click() // a tap works while they move
    await expect.poll(() => table.picks.length).toBe(1)
    await hold(page, false)
    await settled(page)
    expect(await places()).toEqual(start)
  })

  test('an undo in Classic shows the round before it, settled', async ({ page }) => {
    const table = await sit(page)
    const first = structuredClone(table.round())
    table.update((round, room) => {
      Object.assign(first, outcomes.winner.result(first.combatants), { resolvedAt: 4 })
      room.rounds = [first, { ...round, id: 'r2', number: 2, combatants: round.combatants.map(c => ({ ...c, id: 'n' + c.id })) }]
      room.currentRound = 2
    })
    await expect(cards(page).first()).toHaveAttribute('data-combatant', /^n/)
    await settled(page)
    table.update((round, room) => { Object.assign(round, outcomes.winner.result(round.combatants), { resolvedAt: 5 }); room.phase = 'battle' })
    await expect(outcome(page)).toContainText('Moss wins')
    await settled(page)
    await forget(page)
    table.update((_, room) => { room.rounds.pop(); room.currentRound = 1 })
    await expect(cards(page).first()).toHaveAttribute('data-combatant', /^f/)
    expect(await moved(page)).toEqual([])
  })

  test('a round that began while the phone slept is simply there', async ({ page }) => {
    const table = await sit(page)
    await page.evaluate(() => {
      let hidden = true
      Object.defineProperty(document, 'hidden', { get: () => hidden })
      document.dispatchEvent(new Event('visibilitychange'))
      hidden = false
      document.dispatchEvent(new Event('visibilitychange'))
    })
    table.update((round, room) => { room.rounds.push({ ...round, id: 'r2', number: 2 }); room.currentRound = 2 })
    await expect(page.getByRole('heading', { name: /Round 2/ })).toBeVisible()
    expect(await moved(page)).toEqual([])
  })

  test('a round that began while away is simply there', async ({ page }) => {
    const table = await sit(page)
    await table.drop(page)
    table.update((round, room) => {
      room.rounds = [{ ...round, winner: round.combatants[0], resolvedAt: 5 }, { ...round, id: 'r2', number: 2 }]
      room.currentRound = 2
    })
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(page.getByRole('heading', { name: /Round 2/ })).toBeVisible({ timeout: 20_000 })
    expect(await moved(page)).toEqual([])
  })

  test('nothing moves behind an open dialog', async ({ page }) => {
    await watch(page)
    const table = await serveBracket(page, buildBracket({ decided: 0, live: true, as: 'p1' }))
    await expect(page.locator('.matchup-vote')).toHaveCount(2)
    await ready(page)
    await button(page, 'View Bracket').click()
    await expect(page.getByRole('dialog', { name: 'Bracket' })).toBeVisible()
    await settled(page)
    await forget(page)
    const before = await cards(page).first().getAttribute('data-combatant')
    await table.update(buildBracket({ decided: 1, live: true, as: 'p1' }))
    await expect(cards(page).first()).not.toHaveAttribute('data-combatant', before)
    expect(await moved(page)).toEqual([])
  })

  test('Brackets marks progress in the draft, and brings up each next matchup', async ({ page }) => {
    await watch(page)
    const table = await serveBracket(page, buildDraft({ as: 'p1' }))
    await expect(page.getByRole('heading', { name: 'The Fight Card' })).toBeVisible()
    await ready(page)
    await settled(page)
    await forget(page)
    await table.update(view => { const next = structuredClone(view); next.draft.players[0].submitted++; return next })
    await expect.poll(() => moved(page)).toEqual(['mark p0 fade'])
    await settled(page)
    await forget(page)
    await table.update(buildBracket({ decided: 0, live: true, as: 'p1' }))
    await expect(page.locator('.matchup-vote')).toHaveCount(2)
    expect((await moved(page)).filter(m => m.endsWith('travel'))).toHaveLength(2)
    await settled(page)
    await table.update(buildBracket({ decided: 1, as: 'p1' }))
    await expect(outcome(page)).toContainText('wins')
    await settled(page)
    await forget(page)
    await table.update({ ...buildBracket({ decided: 0, live: true, as: 'p1' }), _revision: 50 }) // an undo opens the same round
    await expect(page.locator('.matchup-vote')).toHaveCount(2)
    expect(await moved(page)).toEqual((await cards(page).evaluateAll(all => all.map(el => 'card ' + el.dataset.combatant + ' travel'))).sort())
    await settled(page)
  })
})

for (const level of ['reduced', 'off']) test.describe('on ' + level, () => {
  test.use({ storageState: motion(level) })
  test('pages, lists and rounds change with ' + (level === 'off' ? 'nothing moving' : 'only a short fade'), async ({ page }) => {
    await serveCast(page)
    await page.goto('/')
    if (level === 'reduced') await ready(page)
    await button(page, /The Archive/).click()
    await expect.poll(() => entries(page)).toEqual(['moss', 'nova', 'sock'])
    await settled(page)
    await button(page, 'Losses').click()
    await expect.poll(() => entries(page)).toEqual(['sock', 'nova', 'moss'])
    await settled(page)
    const seen = await page.evaluate(() => window.moved.map(m => m.how + ' ' + m.time))
    expect(new Set(seen)).toEqual(new Set(level === 'off' ? [] : ['fade 150']))
  })
  test('a new round does too, and ends on the same screen as Full', async ({ page, browser }) => {
    const ends = async page => {
      await watch(page)
      const table = createTable(buildRoom({ count: 3 }))
      await table.seat(page, 'p1')
      await table.live(page)
      if (level === 'reduced') await ready(page)
      table.update((round, room) => { room.rounds.push({ ...round, id: 'r2', number: 2 }); room.currentRound = 2 })
      await expect(page.getByRole('heading', { name: /Round 2/ })).toBeVisible()
      await settled(page)
      return cards(page).evaluateAll(all => all.map(el => { const { x, y, width, height } = el.getBoundingClientRect(); return [el.dataset.combatant, x, y, width, height].join(' ') }))
    }
    const here = await ends(page)
    expect(new Set(await page.evaluate(() => window.moved.map(m => m.how)))).toEqual(new Set(level === 'off' ? [] : ['fade']))
    const full = await browser.newContext({ ...test.info().project.use, storageState: motion('full') })
    expect(await ends(await full.newPage())).toEqual(here)
    await full.close()
  })
})
