import { test, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { buildBracket, combatant } from './bracket-fixtures.js'
import { layoutIssues } from './visual-checks.js'

const hero = combatant(0, false)
const rival = { id: 'kevin', name: 'Kevin', ownerId: 'p1', ownerName: 'Morgan', bio: '' }
const longName = 'The Last Cartographer of the Unreasonably Distant Moon 🌙'
const ender = { ...rival, id: 'far', name: longName }
const at = (month, day) => Date.UTC(2026, month, day, 12)
const game = (code, createdAt, ...results) => ({
  id: code, code, host: 'p0', phase: 'ended', createdAt, currentRound: results.length, settings: {}, combatants: {},
  players: [{ id: 'p0', name: 'Robin', color: '#7F77DD' }, { id: 'p1', name: 'Morgan', color: '#1D9E75' }],
  rounds: results.map((round, i) => ({ id: code + i, number: i + 1, createdAt, resolvedAt: createdAt + i, picks: {}, ...round })),
})
// A loss, four wins through a published bracket, then a loss in the second round of another game.
const rooms = [
  game('MOON', at(0, 3), { combatants: [hero, rival], winner: rival }),
  buildBracket({ decided: 15, evolve: [], phase: 'ended', endedReason: 'published', createdAt: at(1, 1) }),
  game('STAR', at(2, 9), { combatants: [rival, ender], winner: ender }, { combatants: [hero, ender], winner: ender }),
]

async function openCast(page, { username, isBroken = false } = {}) {
  const reads = []
  await page.routeWebSocket('**/realtime/**', () => {})
  await page.route('**/rest/v1/**', route => {
    const url = new URL(route.request().url())
    const endpoint = url.pathname.split('/').pop()
    const headers = {}
    let json = []
    if (endpoint === 'eights_guest_session') json = { id: 'guest', token: 'fixture' }
    if (endpoint === 'eights_session') json = { id: username ? 'p0' : 'guest', username }
    if (endpoint === 'users') json = [{ id: 'p0', username: 'Robin' }]
    if (endpoint === 'combatants') {
      json = [{ id: hero.id, name: hero.name, bio: hero.bio, owner_id: 'p0', owner_name: 'Robin', status: 'published', wins: 4, losses: 2, draws: 0, tags: [], created_at: '2026-01-01' }]
      headers['content-range'] = '0-0/1'
    }
    if (endpoint === 'rooms') {
      const id = url.searchParams.get('id')
      const isWhole = url.searchParams.get('select') === 'id,data' && ![...url.searchParams.keys()].some(key => key.startsWith('data'))
      if (isWhole) reads.push(url.search)
      if (isWhole && isBroken) return route.fulfill({ status: 500, json: { message: 'offline' } })
      if (!id) json = rooms.map(data => ({ id: data.id, data }))
    }
    return route.fulfill({ json, headers })
  })
  await page.addInitScript(() => localStorage.setItem('eights_session_token', 'fixture'))
  await page.goto('/')
  await page.getByRole('button', { name: /The Archive/ }).click()
  await expect(page.getByText(hero.name, { exact: true }).first()).toBeVisible()
  reads.length = 0
  await page.getByText(hero.name, { exact: true }).first().click()
  return reads
}

const story = page => page.getByRole('region', { name: 'Story' })
const row = (page, name) => story(page).getByRole('button', { name })

for (const username of [undefined, 'Robin']) {
  test('a career reads in order for ' + (username ? 'an account' : 'a guest'), async ({ page }) => {
    const reads = await openCast(page, { username })
    await expect(story(page).getByRole('listitem')).toHaveText([
      /^DebutFought Kevin, and lost.*MOON round 1$/,
      /^Best runWon 4 in a row.*from BRKT round 1$/,
      /^How it endedBeaten by The Last Cartographer.*STAR round 2$/,
    ])
    // One read is a page of rooms, then the empty page that ends it. Strict Mode mounts the page twice.
    expect(reads).toHaveLength(4)
  })
}

test('each moment opens its round and Back returns to the same place', async ({ page }) => {
  await openCast(page)
  await row(page, /^How it ended/).scrollIntoViewIfNeeded()
  const before = await page.evaluate(() => scrollY)
  await row(page, /^How it ended/).click()
  await expect(page.getByRole('heading', { name: 'STAR' })).toBeVisible()
  await expect(page.getByRole('heading', { name: longName + ' wins' })).toBeVisible()
  await page.getByRole('button', { name: /^Back/ }).first().click()
  await expect(story(page)).toBeVisible()
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(before)
  await row(page, /^Best run/).click()
  // Only the first round of the run was against this opponent.
  await expect(page.getByRole('dialog')).toContainText(combatant(1).name)
  await page.getByRole('dialog').getByRole('button', { name: /Close/ }).first().click()
  await page.getByRole('button', { name: /^Back/ }).first().click()
  await expect(story(page)).toBeVisible()
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(before)
})

test('a failed read claims nothing', async ({ page }) => {
  await openCast(page, { isBroken: true })
  await expect(page.getByText(hero.bio).first()).toBeVisible()
  await page.waitForLoadState('networkidle')
  await expect(story(page)).toHaveCount(0)
})

test('long names wrap on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await openCast(page)
  await expect(story(page)).toBeVisible()
  expect(await page.evaluate(layoutIssues)).toEqual([])
  for (const box of await Promise.all((await story(page).getByRole('button').all()).map(b => b.boundingBox()))) expect(box.height).toBeGreaterThanOrEqual(44)
  const { violations } = await new AxeBuilder({ page }).include('[aria-label=Story]').analyze()
  expect(violations).toEqual([])
})
