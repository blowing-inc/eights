import { expect, test } from '@playwright/test'
import { motion } from './motion.js'
import { layoutIssues } from './visual-checks.js'
import { arena, artwork, buildRoom, card, cards, createTable, disclosure, expand, expansion, indicator, laundromat,
  longText, portrait, reaction, sidebar, vote } from './matchup-fixtures.js'

const button = (page, name) => page.getByRole('button', { name })
// A second seat at the same table, in its own browser profile.
async function another(browser, info) {
  const { viewport, isMobile, hasTouch, colorScheme, baseURL } = info.project.use
  const context = await browser.newContext({ viewport, isMobile, hasTouch, colorScheme, baseURL })
  return context.newPage()
}
const box = locator => locator.evaluate(el => {
  const { x, y, width, height } = el.getBoundingClientRect()
  return { x: Math.round(x), y: Math.round(y + scrollY), width: Math.round(width), height: Math.round(height) }
})

test('a host can go straight Home during voting and open Help', async ({ page, isMobile }) => {
  await createTable(buildRoom()).seat(page, 'p0')
  await expect(cards(page)).toHaveCount(3)
  await button(page, /Home/).click()
  await button(page, /Help/).click()
  const help = page.getByRole('dialog', { name: 'How to play' })
  await expect(help).toBeVisible()
  const panel = await help.locator('.sheet-backdrop > div').boundingBox()
  const { width, height } = page.viewportSize()
  expect(panel.x + panel.width / 2).toBeCloseTo(width / 2, 0)
  if (isMobile) expect(panel.y + panel.height).toBeCloseTo(height, 0)
  else {
    expect(panel.y + panel.height / 2).toBeCloseTo(height / 2, 0)
    await expect(button(help, 'When the host leaves')).toBeInViewport({ ratio: 1 })
  }
})

test('Help keeps the current topic visible when navigating and resizing', async ({ page, isMobile }) => {
  await createTable(buildRoom()).seat(page, 'p0')
  await button(page, /Home/).click()
  await button(page, /Help/).click()
  const help = page.getByRole('dialog', { name: 'How to play' })
  const current = help.locator('[aria-current="step"]')
  for (let i = 0; i < 8; i++) await button(help, /Next/).click()
  await expect(current).toHaveText('Accounts & guests')
  await expect(current).toBeInViewport({ ratio: 1 })
  if (!isMobile) {
    await page.setViewportSize({ width: 526, height: 890 })
    await expect(current).toBeInViewport({ ratio: 1 })
    const panel = await help.locator('.help-backdrop > div').boundingBox()
    expect(panel.y + panel.height / 2).toBeCloseTo(445, 0)
  }
  await button(help, /Next/).click()
  await expect(current).toHaveText('When the host leaves')
  await expect(current).toBeInViewport({ ratio: 1 })
  for (let i = 0; i < 9; i++) await button(help, /Prev/).click()
  await expect(current).toHaveText('The basics')
  await expect(current).toBeInViewport({ ratio: 1 })
})

test('the bar never votes, the card does, and a second tap withdraws only my pick', async ({ page }) => {
  const table = createTable(buildRoom({ round: { picks: { p1: 'f1' } } }))
  await table.seat(page, 'p0')
  const moss = card(page, 'Moss')
  await disclosure(moss).click()
  await expect(disclosure(moss)).toHaveAttribute('aria-expanded', 'true')
  await reaction(moss, '❤').click()
  const bar = await moss.locator('.matchup-bar').boundingBox(), expander = await disclosure(moss).boundingBox()
  await page.mouse.click(expander.x - 3, bar.y + bar.height / 2)
  await expect(reaction(moss, '❤')).toHaveAttribute('aria-pressed', 'true')
  expect(table.picks).toEqual([])
  // Anywhere above the bar, including the bio.
  const bio = await moss.locator('.matchup-bio').boundingBox()
  await page.mouse.click(bio.x + bio.width / 2, bio.y + bio.height / 2)
  await expect(moss).toContainText('Your pick')
  await expect(vote(moss)).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, /Confirm Moss as winner/)).toBeVisible()
  await vote(moss).click()
  await expect(vote(moss)).toHaveAttribute('aria-pressed', 'false')
  await expect(button(page, /Confirm Moss as winner/)).toHaveCount(0)
  expect(table.round().picks).toEqual({ p1: 'f1' })
})

// The table downloads after the first screen. Losing that download must not lose the seat.
test('a table that fails to download offers another try and keeps the seat', { tag: '@once' }, async ({ page }) => {
  const table = createTable(buildRoom())
  await table.seat(page, 'p1')
  let blocked = true, attempts = 0
  await page.route('**/src/screens/classicTable.js*', route => {
    attempts++
    return blocked ? route.abort() : route.continue()
  })
  await page.reload()
  const notice = page.getByRole('alert').filter({ hasText: 'Could not load this part of Eights' })
  await expect(notice).toBeVisible()
  await expect(button(notice, 'Reload Eights')).toBeVisible()
  expect(attempts).toBeGreaterThan(0)
  blocked = false
  await button(notice, 'Try again').click()
  await expect(notice).toHaveCount(0)
  const moss = card(page, 'Moss')
  await vote(moss).click()
  await expect(vote(moss)).toHaveAttribute('aria-pressed', 'true')
  expect(table.round().picks).toEqual({ p1: 'f0' })
})

test.describe('on Full', () => {
  test.use({ storageState: motion('full') })

  test('the table works without Motion and asks for it again next round', { tag: '@once' }, async ({ page }) => {
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    let blocked = true
    await page.route('**/src/motionEngine.js*', route => blocked ? route.abort() : route.continue())
    const failed = page.waitForEvent('requestfailed', request => request.url().includes('/src/motionEngine.js'))
    const table = createTable(buildRoom())
    await table.seat(page, 'p1')
    await table.live(page)
    await failed
    const grid = page.locator('.matchup'), moss = card(page, 'Moss')
    await expand(moss)
    await expect(moss).toContainText('Grows on the north side')
    await vote(moss).click()
    await expect(vote(moss)).toHaveAttribute('aria-pressed', 'true')
    await disclosure(moss).click()
    await expect(moss).toHaveAttribute('data-open', 'false')
    await expect(moss.locator('.matchup-details')).toBeHidden()
    expect(table.round().picks).toEqual({ p1: 'f0' })
    await expect(grid).not.toHaveAttribute('data-motion')
    expect(errors).toEqual([])

    blocked = false
    table.update((round, room) => {
      room.rounds.push({ ...round, id: 'r2', number: 2, picks: {} })
      Object.assign(round, { winner: round.combatants[0], resolvedAt: 2 })
      room.currentRound = 2
    })
    await expect(grid).toHaveAttribute('data-motion', 'full')
  })
})

// A record opens over the table, so its missing download is explained there too.
test('a record that fails to download explains itself over the table', { tag: '@once' }, async ({ page }) => {
  const table = createTable(buildRoom())
  let blocked = true
  await page.route('**/src/components/CombatantSheet.jsx*', route => blocked ? route.abort() : route.continue())
  await table.seat(page, 'p1')
  const moss = card(page, 'Moss')
  await disclosure(moss).click()
  await button(moss, 'View stats for Moss').click()
  const notice = page.getByRole('dialog', { name: 'Could not load' })
  await expect(notice.getByRole('alert')).toContainText('Could not load this part of Eights')
  await button(notice, 'Close').click()
  await expect(notice).toHaveCount(0)
  await expect(moss).toBeVisible()
  await button(moss, 'View stats for Moss').click()
  await expect(notice).toBeVisible()
  blocked = false
  await button(notice, 'Try again').click()
  await expect(page.getByRole('dialog', { name: 'Combatant stats' })).toBeVisible()
  await button(page, 'Close stats').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a closed card previews the bio, and opening it shows the rest', async ({ page, isMobile }) => {
  const table = createTable(buildRoom({ long: true, count: 2 }))
  await table.seat(page, 'p0')
  const first = cards(page).first(), bio = first.locator('.matchup-bio')
  const lines = () => bio.evaluate(el => ({ shown: Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)), cut: el.scrollHeight > el.clientHeight + 2 }))
  expect(await lines()).toEqual({ shown: 1, cut: true })
  for (const id of ['f0', 'f1']) table.submitPortrait(portrait(id))
  await expect(cards(page).locator('.matchup-art')).toHaveCount(2)
  expect(await lines()).toEqual({ shown: isMobile ? 1 : 2, cut: true })
  await expand(first)
  await expect(bio).toHaveCount(1)
  expect((await lines()).cut).toBe(false)
})

test('the maker and the picks stay in view, and a vote moves nothing', async ({ page }) => {
  const long = 'TheInfiniteStorytellerOfTheNorth', room = buildRoom({ round: { picks: {} } })
  room.players[1].name = long
  const table = createTable(room)
  await table.seat(page, 'p0')
  const moss = card(page, 'Moss')
  const avatar = c => c.getByRole('button', { name: /Stats for/ })
  // The name shows whole or not at all.
  const shown = c => c.locator('.matchup-owner-name').evaluate(el => {
    const name = el.firstElementChild.getBoundingClientRect(), view = el.getBoundingClientRect()
    return name.width > 0 && name.top < view.bottom - 1 ? name.right <= view.right + 1 ? 'whole' : 'cut' : 'hidden'
  })
  for (const width of [320, 375, 390, 768, 1328]) {
    await page.setViewportSize({ width, height: 800 })
    for (const c of await cards(page).all()) {
      await expect(avatar(c)).toBeVisible()
      expect(await shown(c), 'at ' + width).not.toBe('cut')
    }
  }
  await page.setViewportSize({ width: 390, height: 800 })
  expect(await shown(moss)).toBe('whole')
  expect(await shown(cards(page).nth(1))).toBe('hidden')

  const bars = () => Promise.all([0, 1, 2].map(i => box(cards(page).nth(i).locator('.matchup-bar'))))
  const before = await bars()
  await vote(moss).click()
  await expect(moss.locator('.matchup-pickers')).toHaveText('Picked by Robin')
  expect(await bars()).toEqual(before)
  await expand(moss)
  const picks = await box(moss.locator('.matchup-pickers')), bar = await box(moss.locator('.matchup-bar'))
  expect(bar.y - picks.y - picks.height).toBeLessThan(12)
  // That line is part of the card, so it votes.
  await page.mouse.click(picks.x + 20, picks.y + 12 - await page.evaluate(() => scrollY))
  await expect(vote(moss)).toHaveAttribute('aria-pressed', 'false')
})

test('a mini profile opens in front of everything on and around its card', async ({ page }) => {
  await createTable(buildRoom()).seat(page, 'p0')
  for (const c of await cards(page).all()) await expand(c)
  for (const c of await cards(page).all()) {
    const avatar = c.getByRole('button', { name: /Stats for/ })
    await avatar.click()
    const popup = avatar.locator('xpath=following-sibling::div')
    await expect(popup).toBeVisible()
    await popup.evaluate(el => el.scrollIntoView({ block: 'center' }))
    const edges = await box(popup)
    expect(edges.x).toBeGreaterThanOrEqual(0)
    expect(edges.x + edges.width).toBeLessThanOrEqual(page.viewportSize().width)
    // Nothing shows through at any point of it.
    expect(await popup.evaluate(el => {
      const r = el.getBoundingClientRect(), covering = new Set()
      for (let x = r.left + 4; x < r.right - 4; x += 8) for (let y = r.top + 4; y < r.bottom - 4; y += 8) {
        const top = document.elementFromPoint(x, y)
        if (!el.contains(top)) covering.add(top?.className || top?.tagName || 'off screen')
      }
      return [...covering]
    })).toEqual([])
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
  }
})

test('a player compares cards, votes and reacts independently', async ({ page }) => {
  const table = createTable(buildRoom())
  await table.seat(page, 'p1')
  const moss = card(page, 'Moss'), nova = card(page, 'Nova')
  await expect(cards(page)).toHaveCount(3)
  expect(await expansion(page)).toEqual([false, false, false])

  await expand(moss)
  await expand(nova)
  await expect(moss).toContainText('Grows on the north side')
  await expect(nova).toContainText('Arrives early')
  expect(await expansion(page)).toEqual([true, true, false])
  expect(table.picks).toEqual([])

  await vote(moss).click()
  await expect(vote(moss)).toHaveAttribute('aria-pressed', 'true')
  await expect(vote(moss)).toHaveAccessibleName(/Your pick/)
  await vote(card(page, 'Wet Sock')).click()
  await expect(vote(card(page, 'Wet Sock'))).toHaveAttribute('aria-pressed', 'true')
  await expect(vote(moss)).toHaveAttribute('aria-pressed', 'false')
  expect(table.picks.map(p => p.fighter)).toEqual(['f0', 'f2'])
  expect(await expansion(page)).toEqual([true, true, false])

  await reaction(moss, '❤').click()
  await expect(reaction(moss, '❤')).toHaveAttribute('aria-pressed', 'true')
  await expect(reaction(moss, '❤')).toContainText('1')
  expect(table.round().playerReactions).toEqual({ p1: { f0: 'heart' } })
  expect(table.round().picks).toEqual({ p1: 'f2' })
  expect(await expansion(page)).toEqual([true, true, false])
  await button(moss, 'View stats for Moss').click()
  await expect(page.getByRole('dialog', { name: 'Combatant stats' })).toBeVisible()
  await button(page, 'Close stats').click()
  expect(await expansion(page)).toEqual([true, true, false])
  await disclosure(moss).click()
  expect(await expansion(page)).toEqual([false, true, false])
  await disclosure(moss).click()
  expect(await expansion(page)).toEqual([true, true, false])
  expect(table.picks).toHaveLength(2)
})

test('opening an illustrated card shows one picture and leaves its neighbor in place', async ({ page }) => {
  await createTable(buildRoom({ count: 4 }), { portraits: [0, 1, 2, 3].map(i => portrait('f' + i)) }).seat(page, 'p1')
  await expect(artwork(cards(page))).toHaveCount(4)
  const place = async () => [await box(card(page, 'Nova').getByRole('heading')), await box(card(page, 'Nova').locator('.matchup-bar'))]
  const closed = await place()
  await expand(card(page, 'Moss'))
  await expect(card(page, 'Moss').locator('.portrait')).toHaveCount(1)
  expect(await place()).toEqual(closed)
  expect((await box(card(page, 'Moss').locator('.portrait'))).width).toBeGreaterThan(100)
})

test('the header stays in reach, names the room code and never drags the sidebar', async ({ page, isMobile }) => {
  await createTable(buildRoom({ count: 8, round: { arena: laundromat } })).seat(page, 'p1')
  const header = page.getByRole('banner').filter({ has: button(page, /Home/) })
  await expect(header).toContainText(/Room code\s*MOON/)
  await page.setViewportSize({ ...page.viewportSize(), height: 600 }) // enough to scroll at either width
  const place = locator => locator.evaluate(el => el.getBoundingClientRect().top)
  const before = await place(sidebar(page))
  await page.evaluate(() => window.scrollTo(0, 60))
  expect(await page.evaluate(() => scrollY)).toBe(60)
  expect(await place(header)).toBe(0)
  await expect(button(header, /Robin|Morgan/)).toBeInViewport({ ratio: 1 })
  if (!isMobile) expect(await place(sidebar(page))).toBe(before)
})

test('a spectator reads and reacts without voting or host controls', async ({ page, browser }, info) => {
  const table = createTable(buildRoom({ round: { picks: { p0: 'f1' }, arena: laundromat } }))
  const player = await another(browser, info)
  await Promise.all([table.seat(page, 's'), table.seat(player, 'p1')])
  await Promise.all([table.live(page), table.live(player)])
  await expect(cards(page)).toHaveCount(3)
  const nova = card(page, 'Nova')
  await expand(nova)
  await expect(nova).toContainText('Arrives early')
  await expect(arena(page)).toContainText(laundromat.houseRules)
  await expect(arena(page).getByRole('button')).toHaveCount(0)
  await reaction(nova, '😂').click()
  await expect(reaction(nova, '😂')).toContainText('1')

  // Both pages follow the same round, and the reaction kept the earlier pick.
  await expect(card(player, 'Nova')).toContainText('😂')
  await vote(card(player, 'Nova')).click()
  await expect.poll(() => table.round().picks).toEqual({ p0: 'f1', p1: 'f1' })
  await expect(nova).toContainText('Morgan')
  expect(table.round().playerReactions).toEqual({ s: { f1: 'cry' } })
  expect(await expansion(page)).toEqual([false, true, false])
  await expect(vote(page)).toHaveCount(0)
  await expect(button(page, /^Edit|^Confirm|Evolve|Declare draw|Transfer game host/)).toHaveCount(0)
  expect(table.picks.map(p => p.actor)).toEqual(['p1'])
  await player.context().close()
})

for (const [role, actor] of [['player', 'p1'], ['host', 'p0'], ['assisting host', 'p1'], ['spectator', 's']]) {
  test(`${role} cannot see owners or early votes when both are hidden`, { tag: '@once' }, async ({ page }) => {
    const table = createTable(buildRoom({ settings: { anonymousCombatants: true, blindVoting: true },
      round: { picks: { p2: 'f1' } } }), { actingHost: role === 'assisting host' ? 'p1' : null })
    await table.seat(page, actor)
    await table.live(page)
    await expect(cards(page)).toHaveCount(3)
    for (const name of ['Moss', 'Nova', 'Wet Sock']) await expand(card(page, name))
    // Attributes count too. A label or title would give a name away.
    const leaked = async () => (await cards(page).evaluateAll(all => all.map(el => el.outerHTML).join())).match(/Robin|Morgan|Sage/g)
    expect(await leaked()).toBeNull()
    await expect(page.getByText('1 of 3 picked')).toBeVisible()
    await expect(page.getByText('Votes hidden until everyone picks')).toBeVisible()
    // A tick beside a name at the table would also say who has voted.
    await expect(sidebar(page)).toContainText('Sage')
    await expect(sidebar(page)).not.toContainText('Picked')

    if (actor !== 's') {
      await vote(card(page, 'Moss')).click()
      await expect(vote(card(page, 'Moss'))).toHaveAttribute('aria-pressed', 'true')
      await expect(card(page, 'Nova')).not.toContainText('Your pick')
      expect(await leaked()).toBeNull()
    }
    await expect(button(page, /^Confirm .* as winner/)).toHaveCount(role === 'host' || role === 'assisting host' ? 1 : 0)
    await expect(button(page, /Evolve/)).toHaveCount(role === 'host' ? 1 : 0)

    // The last vote reveals who picked, still without naming any owner.
    table.update(round => { round.picks = { p0: 'f0', p1: 'f0', p2: 'f1' } })
    await expect(card(page, 'Nova')).toContainText('Sage')
    await expect(sidebar(page).getByText('✓ Picked')).toHaveCount(3)
    await expect(page.getByText('Votes hidden until everyone picks')).toHaveCount(0)
    await expect(card(page, 'Nova')).not.toContainText('Morgan')
    expect(await expansion(page)).toEqual([true, true, true])
  })
}

test('keyboard controls stay separate and focus survives an update', async ({ page }) => {
  const table = createTable(buildRoom(), { portraits: [portrait('f0'), portrait('f1')] })
  await table.seat(page, 'p1')
  await table.live(page)
  const moss = card(page, 'Moss')
  await disclosure(moss).focus()
  await page.keyboard.press('Enter')
  await expect(disclosure(moss)).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Space')
  await expect(disclosure(moss)).toHaveAttribute('aria-expanded', 'false')
  // Compare pixels, since the ring may be drawn on the card or a pseudo-element.
  for (const control of [disclosure(moss), vote(moss)]) {
    await control.focus()
    const focused = await page.screenshot({ animations: 'disabled' })
    await control.evaluate(el => el.blur())
    expect(focused.equals(await page.screenshot({ animations: 'disabled' }))).toBe(false)
  }
  await disclosure(moss).focus()
  expect(table.picks).toEqual([])

  // Every control in a card is reachable in document order.
  await page.locator('body').click({ position: { x: 1, y: 1 } })
  for (let i = 0; i < 20 && !await vote(moss).evaluate(el => el === document.activeElement); i++) await page.keyboard.press('Tab')
  await expect(vote(moss)).toBeFocused()
  table.update(round => { round.playerReactions = { p2: { f0: 'heart' } } })
  await expect(moss).toContainText('❤')
  table.submitPortrait(portrait('f2'))
  await expect(artwork(cards(page))).toHaveCount(3)
  await expect(vote(moss)).toBeFocused()
  await page.keyboard.press('Space')
  await expect(vote(moss)).toHaveAttribute('aria-pressed', 'true')
  await expect(vote(moss)).toBeFocused()
  expect(await expansion(page)).toEqual([false, false, false])
})

for (const [role, actor] of [['player', 'p1'], ['spectator', 's']]) {
  test(`expansion lasts through updates and clears on the next round for a ${role}`, async ({ page }) => {
    const table = createTable(buildRoom())
    await table.seat(page, actor)
    await table.live(page)
    await expand(card(page, 'Moss'))
    await expand(card(page, 'Wet Sock'))
    table.update(round => { round.chat = [{ playerName: 'Sage', text: 'Never trust a sock.' }]; round.picks = { p0: 'f0' } })
    await expect(card(page, 'Moss')).toContainText('Robin')
    expect(await expansion(page)).toEqual([true, false, true])
    // The same combatants return, so only the round tells the cards apart.
    table.update((round, room) => {
      room.rounds.push({ ...round, id: 'r2', number: 2, picks: {}, chat: [], playerReactions: {} })
      Object.assign(round, { winner: round.combatants[0], resolvedAt: 2 })
      room.currentRound = 2
    })
    await expect(page.getByText(/Round 2/).first()).toBeVisible()
    await expect(cards(page)).toHaveCount(3)
    expect(await expansion(page)).toEqual([false, false, false])
  })

  test(`collapsed portraits follow the whole matchup for a ${role}`, async ({ page }) => {
    const table = createTable(buildRoom())
    await table.seat(page, actor)
    await table.live(page)
    const all = cards(page)
    await expect(all).toHaveCount(3)
    await expect(all.locator('.portrait:visible')).toHaveCount(0)
    await expect(indicator(all)).toHaveCount(0)

    table.submitPortrait(portrait('f0'))
    table.submitPortrait(portrait('f1'))
    await expect(indicator(card(page, 'Moss'))).toBeVisible()
    await expect(indicator(card(page, 'Nova'))).toBeVisible()
    await expect(indicator(card(page, 'Wet Sock'))).toHaveCount(0)
    await expect(all.locator('.portrait:visible')).toHaveCount(0)
    await expand(card(page, 'Moss'))
    await expect(artwork(card(page, 'Moss'))).toBeVisible()
    await expand(card(page, 'Wet Sock'))
    await expect(card(page, 'Wet Sock').locator('.portrait:visible')).toHaveCount(0)
    await disclosure(card(page, 'Moss')).click()
    await disclosure(card(page, 'Wet Sock')).click()

    table.submitPortrait(portrait('f2'))
    await expect(artwork(all)).toHaveCount(3)
    await expect(indicator(all)).toHaveCount(0)
    const sizes = await Promise.all((await artwork(all).all()).map(box))
    expect(new Set(sizes.map(s => s.width + 'x' + s.height)).size).toBe(1)
    await expand(card(page, 'Nova'))

    table.removePortrait('f2-1')
    await expect(indicator(card(page, 'Moss'))).toBeVisible()
    await expect(card(page, 'Moss').locator('.portrait:visible')).toHaveCount(0)
    expect(await expansion(page)).toEqual([false, true, false])
    table.removePortrait('f0-1')
    table.removePortrait('f1-1')
    await expect(all.locator('.portrait:visible')).toHaveCount(0)
    await expect(indicator(all)).toHaveCount(0)
  })

  test(`an image that fails to download still counts as a portrait for a ${role}`, { tag: '@once' }, async ({ page }) => {
    const table = createTable(buildRoom(), { portraits: [portrait('f0'), portrait('f1')] })
    table.brokenImages.add('f2-1')
    await table.seat(page, actor)
    await table.live(page)
    const failed = page.waitForEvent('requestfailed', request => request.url().includes('f2-1'))
    table.submitPortrait(portrait('f2'))
    await failed
    const all = cards(page).locator('.portrait:visible')
    await expect(all).toHaveCount(3)
    await expect(artwork(cards(page))).toHaveCount(2)
    await expect(indicator(cards(page))).toHaveCount(0)
    await expect(card(page, 'Wet Sock').locator('.portrait-empty')).toBeVisible()
    // Removing it is different. The matchup no longer has a full set.
    table.removePortrait('f2-1')
    await expect(all).toHaveCount(0)
    await expect(indicator(cards(page))).toHaveCount(2)
  })

  test(`the arena follows the cards and leaves no empty panel for a ${role}`, async ({ page }) => {
    const table = createTable(buildRoom({ round: { arena: laundromat }, tone: { tags: ['petty'], premise: 'Everyone is owed money.' } }))
    await table.seat(page, actor)
    await table.live(page)
    const panel = arena(page)
    for (const text of Object.values(laundromat).slice(1)) await expect(panel).toContainText(text)
    await expect(page.getByText(laundromat.name)).toHaveCount(1)
    const last = await box(cards(page).last()), place = await box(panel), tone = await box(page.getByText('Everyone is owed money.'))
    expect(place.y).toBeGreaterThanOrEqual(last.y + last.height)
    expect(tone.y).toBeGreaterThanOrEqual(place.y + place.height)
    if (actor !== 's') {
      await button(panel, /👍|^Like/).click()
      await expect.poll(() => table.arenaReactions).toEqual([{ actor, reaction: 'like' }])
    }
    table.update(round => { round.arena = { id: 'a2', name: 'A Void' } })
    await expect(panel).toContainText('A Void')
    await expect(panel).not.toContainText(/rules|undefined|null/i)
    table.update(round => { round.arena = null })
    await expect(panel).toHaveCount(0)
  })
}

test('a host confirms, cancels a draw and asks an owner to write an evolution', async ({ page, browser }, info) => {
  const table = createTable(buildRoom({ round: { arena: laundromat } }))
  const owner = await another(browser, info)
  await Promise.all([table.seat(page, 'p0'), table.seat(owner, 'p1')])
  await Promise.all([table.live(page), table.live(owner)])
  await vote(card(page, 'Nova')).click()
  const confirm = button(page, /^Confirm .* as winner/)
  await expect(confirm).toBeVisible()
  await button(page, /Declare draw/).click()
  await expect(page.getByText('Who is drawing?')).toBeVisible()
  await expect(confirm).toHaveCount(0)
  await button(page, /^Next/).click()
  await expect(button(page, 'No one advances')).toBeVisible()
  await button(page, 'Never mind').click()
  await expect(page.getByText('Who is drawing?')).toHaveCount(0)
  await expect(confirm).toBeVisible()
  expect(table.saves).toEqual([])

  const { y, height } = await box(arena(page))
  expect((await box(button(page, /^Confirm .* as winner/))).y).toBeGreaterThanOrEqual(y + height)
  await button(page, /Evolve/).click()
  await button(page, /Let Morgan write it/).click()
  await expect(page.getByText(/Waiting for/)).toBeVisible()
  await expect(button(page, /^Confirm .* as winner/)).toHaveCount(0)
  await expect(owner.getByText(/Your combatant just won/)).toBeVisible()
  await button(owner, 'Decline evolution').click()
  await expect.poll(() => table.round().winner?.id).toBe('f1')
  expect(table.room.phase).toBe('battle')
  expect(table.round().evolutionPending).toBeUndefined()
  // The owner never voted, and declining must not vote for them.
  expect(table.round().picks).toEqual({ p0: 'f1' })
  await owner.context().close()
})

test('a page opened on an idle server catches up on what it was never sent', async ({ page }) => {
  const table = createTable(buildRoom({ count: 2 }))
  table.sleep()
  await table.seat(page, 'p0')
  await expect(cards(page)).toHaveCount(2)
  await page.waitForTimeout(1000) // past the read made on joining
  table.update((round, room) => { round.winner = round.combatants[0]; room.phase = 'battle' })
  await page.waitForTimeout(500)
  await expect(page.getByRole('heading', { name: / wins$/ })).toHaveCount(0)
  table.wake()
  await expect(page.getByRole('heading', { name: / wins$/ })).toBeVisible()
})

test('a spectator keeps the last result when the game ends', async ({ page }) => {
  const table = createTable(buildRoom({ count: 2 }))
  await table.seat(page, 's')
  await expect(cards(page)).toHaveCount(2)
  table.update((round, room) => { round.winner = round.combatants[0]; room.phase = 'ended' })
  await expect(page.getByRole('heading', { name: / wins$/ })).toBeVisible()
  await expect(page.getByRole('heading', { name: /^(Game complete!|The host ended this game early)$/ })).toBeVisible()
  await expect(page.getByText(/Waiting/)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Review', exact: true })).toBeVisible()
})

test('a two-combatant Classic draw opens What happens and allows merging', { tag: '@once' }, async ({ page }) => {
  const table = createTable(buildRoom({ count: 2, settings: { allowDraws: true, allowMerges: true } }))
  await table.seat(page, 'p0')
  await button(page, /Declare draw/).click()
  await expect(page.getByText('What happens?')).toBeVisible()
  await expect(page.getByText('Who is drawing?')).toHaveCount(0)
  await expect(button(page, 'Back', { exact: true })).toHaveCount(0)
  expect(table.saves).toEqual([])
  await button(page, 'All advance').click()
  await expect(page.getByText('Merge into a new combatant?')).toBeVisible()
  await button(page, 'Back', { exact: true }).click()
  await expect(page.getByText('What happens?')).toBeVisible()
  await button(page, 'Neither advances').click()
  await expect.poll(() => table.round().draw?.combatantIds).toHaveLength(2)
})

// Columns from docs/ui-refresh.md. One page per count covers every width.
const columns = (count, width) => width < 768 ? (count === 3 ? 1 : 2) : [2, 4].includes(count) ? 2 : 3
for (const count of [2, 3, 4, 6, 8]) {
  test(`${count} combatants fit every width, collapsed and expanded`, async ({ page }, info) => {
    const phone = info.project.name === 'phone'
    const all = Array.from({ length: count }, (_, i) => portrait('f' + i))
    const table = createTable(buildRoom({ count, long: true, round: { arena: { ...laundromat, houseRules: longText.rules } } }),
      { portraits: count % 4 ? all : all.slice(1) })
    await table.seat(page, { 3: 's', 6: 'p0' }[count] || 'p1')
    await expect(cards(page)).toHaveCount(count)
    for (const state of ['collapsed', 'expanded']) {
      if (state === 'expanded') for (const name of [longText.name, longText.unbroken]) await expand(card(page, name))
      for (const width of phone ? [320, 390] : [768, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 })
        const where = `${state} at ${width}px`
        const boxes = await Promise.all((await cards(page).all()).map(box))
        expect.soft(new Set(boxes.map(b => b.x)).size, 'columns, ' + where).toBe(columns(count, width))
        const main = await box(page.locator('.round-main')), side = await box(sidebar(page))
        expect.soft(side.x >= main.x + main.width, 'sidebar beside the matchup, ' + where).toBe(width >= 1100)
        expect.soft(side.x + side.width - main.x, 'layout width, ' + where).toBeLessThanOrEqual(1440)
        // Reading order stays the round's order.
        expect.soft(boxes.every((b, i) => !i || b.y > boxes[i - 1].y || b.x > boxes[i - 1].x), 'order, ' + where).toBe(true)
        if (count !== 3) {
          // Closed neighbors line up. An open card's bar follows its own details.
          const bars = await Promise.all((await cards(page).locator('.matchup-bar').all()).map(box)), isOpen = await expansion(page)
          boxes.forEach((b, i) => {
            const peer = boxes.findIndex((other, j) => other.y === b.y && !isOpen[j])
            if (!isOpen[i]) expect.soft(Math.abs(bars[i].y - bars[peer].y), 'bar alignment, ' + where).toBeLessThanOrEqual(1)
          })
        }
        // A long name may break anywhere. An ordinary word has to stay whole.
        const split = await cards(page).getByRole('heading').evaluateAll(all => all.filter(el => /^\w{1,10}$/.test(el.innerText.trim())).filter(el => {
          const range = document.createRange()
          range.selectNodeContents(el.querySelector('[data-moves]'))
          return new Set([...range.getClientRects()].map(line => Math.round(line.top))).size > 1
        }).map(el => el.innerText))
        expect.soft(split, 'split names, ' + where).toEqual([])
        expect.soft(await page.evaluate(layoutIssues), where).toEqual([])
      }
    }
  })
}
