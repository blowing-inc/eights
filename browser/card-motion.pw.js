import { expect, test } from '@playwright/test'
import { motion } from './motion.js'
import { buildRoom, card, createTable, disclosure, expand, portrait } from './matchup-fixtures.js'

// The rest of the browser suite runs on Off. These hold a card partway by pausing
// the browser's own animation, so nothing here depends on how fast the machine is.
const grid = page => page.locator('.matchup')
const details = scope => scope.locator('.matchup-details')
const DURATION = 280

async function sit(page, room = buildRoom(), options) {
  const table = createTable(room, options)
  await table.seat(page, 'p1')
  await table.live(page)
  return table
}
const ready = (page, level = 'full') => expect(grid(page)).toHaveAttribute('data-motion', level)

// Taps a card and pauses it at `time`. An animation cannot get past its first
// frame before this does, so it never finishes early.
const tapAndHold = (scope, time) => disclosure(scope).evaluate(async (button, time) => {
  button.click()
  await new Promise(requestAnimationFrame)
  const [animation, ...others] = button.closest('li').getAnimations()
  if (!animation || others.length) throw new Error('Expected one animation on the card')
  animation.pause()
  if (time !== undefined) animation.currentTime = time
}, time)
const seek = (scope, time) => scope.evaluate((el, time) => { el.getAnimations()[0].currentTime = time }, time)
const release = scope => scope.evaluate(el => el.getAnimations()[0].play())
const progress = scope => scope.evaluate(el => Number(getComputedStyle(el).getPropertyValue('--open')))

const sizes = scope => scope.evaluate(el => {
  const height = node => node.getBoundingClientRect().height
  return { card: height(el), surface: parseFloat(getComputedStyle(el, '::before').height), grid: height(el.parentElement),
    voteTop: el.querySelector('.matchup-vote').getBoundingClientRect().top - el.getBoundingClientRect().top }
})
const expectSizes = async (scope, expected) => {
  const actual = await sizes(scope)
  for (const key of Object.keys(expected)) expect(actual[key], key).toBeCloseTo(expected[key], 1)
}

async function atRest(page) {
  await expect.poll(() => grid(page).evaluate(el => ({
    moving: el.querySelectorAll('[data-moving]').length,
    animations: el.getAnimations({ subtree: true }).length,
    styles: [...el.querySelectorAll('.matchup-card, .matchup-details')].map(node => node.getAttribute('style')).filter(Boolean),
    inert: el.querySelectorAll('[inert]').length,
  }))).toEqual({ moving: 0, animations: 0, styles: [], inert: 0 })
}

test.describe('on Full', () => {
  test.use({ storageState: motion('full') })

  test('a card grows and shrinks between its usual sizes', async ({ page }) => {
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await sit(page, buildRoom({ count: 2, long: true }), { portraits: [portrait('f0'), portrait('f1')] })
    await ready(page)
    const tall = card(page, /^The Last Cartographer/)
    const closed = await sizes(tall)

    await tapAndHold(tall, 0)
    await expectSizes(tall, closed)
    await expect(disclosure(tall)).toHaveAttribute('aria-expanded', 'true')
    await seek(tall, DURATION / 4)
    const partway = await sizes(tall)
    await seek(tall, DURATION - 0.001)
    const nearlyOpen = await sizes(tall)
    await release(tall)
    await atRest(page)
    const open = await sizes(tall)
    for (const key of ['card', 'surface', 'grid']) {
      expect(partway[key]).toBeGreaterThan(closed[key] + 10)
      expect(partway[key]).toBeLessThan(open[key] - 10)
      expect(Math.abs(nearlyOpen[key] - open[key]), 'no jump at the end').toBeLessThan(0.5)
    }
    expect(partway.voteTop).toBeCloseTo(closed.voteTop, 1)

    await tapAndHold(tall, 0)
    await expectSizes(tall, open)
    await seek(tall, DURATION / 4)
    const closing = await sizes(tall)
    expect(closing.surface).toBeGreaterThan(closed.surface + 10)
    expect(closing.surface).toBeLessThan(open.surface - 10)
    await release(tall)
    await atRest(page)
    await expectSizes(tall, closed)
    await expect(details(tall)).toBeEmpty()

    // Off is the settled look, so both choices have to come to rest alike.
    await page.evaluate(() => localStorage.setItem('eights_motion', 'off'))
    await page.reload()
    await expect(tall.locator('.portrait img[data-loaded=true]')).toHaveCount(1)
    await expectSizes(tall, closed)
    await expand(tall)
    await expectSizes(tall, open)
    expect(errors).toEqual([])
  })

  test('no frame goes past either end', async ({ page }) => {
    await sit(page)
    await ready(page)
    const moss = card(page, 'Moss')
    for (const direction of [1, -1]) {
      const heights = await disclosure(moss).evaluate(async button => {
        const el = button.closest('li'), heights = [el.offsetHeight]
        button.click()
        do {
          await new Promise(requestAnimationFrame)
          heights.push(el.offsetHeight)
        } while (el.hasAttribute('data-moving'))
        return heights
      })
      expect(heights.length).toBeGreaterThan(2)
      expect(heights).toEqual(heights.toSorted((a, b) => direction * (a - b)))
    }
  })

  test('a second tap turns back from where the card is', async ({ page }) => {
    await sit(page)
    await ready(page)
    const moss = card(page, 'Moss')
    await tapAndHold(moss, DURATION / 5)
    const halfway = await progress(moss)
    expect(halfway).toBeGreaterThan(0.1)
    expect(halfway).toBeLessThan(0.9)
    await tapAndHold(moss, 0)
    expect(await progress(moss)).toBeCloseTo(halfway, 2)
    await seek(moss, DURATION / 5)
    expect(await progress(moss)).toBeLessThan(halfway)
    await tapAndHold(moss, DURATION / 2)
    expect(await progress(moss)).toBeGreaterThan(0.5)
    await release(moss)
    await atRest(page)
    await expect(disclosure(moss)).toHaveAttribute('aria-expanded', 'true')
    await expect(details(moss)).toContainText('Grows on the north side')
  })

  test('quick taps end where the button says', async ({ page }) => {
    const table = await sit(page)
    await ready(page)
    const moss = card(page, 'Moss')
    for (const [taps, open] of [[10, 'false'], [9, 'true']]) {
      await disclosure(moss).evaluate(async (button, taps) => {
        for (let i = 0; i < taps; i++) {
          button.click()
          await new Promise(requestAnimationFrame)
        }
      }, taps)
      await atRest(page)
      await expect(disclosure(moss)).toHaveAttribute('aria-expanded', open)
      await expect(details(moss)).toBeVisible({ visible: open === 'true' })
    }
    expect(table.picks).toEqual([])
  })

  test('a closing card cannot be reached, and reopening keeps its details', async ({ page }) => {
    await sit(page)
    await ready(page)
    const moss = card(page, 'Moss')
    await disclosure(moss).click()
    await atRest(page)
    const record = moss.locator('.matchup-tools button').first()
    const original = await record.elementHandle()
    await tapAndHold(moss, DURATION / 5)
    await expect(details(moss)).toHaveAttribute('inert')
    expect(await record.evaluate(el => { el.focus(); return el === document.activeElement })).toBe(false)
    await expect(details(moss)).toContainText('Grows on the north side')
    await tapAndHold(moss, DURATION / 5)
    await expect(details(moss)).not.toHaveAttribute('inert')
    expect(await record.evaluate((el, before) => el === before, original)).toBe(true)
    await release(moss)
    await atRest(page)
  })

  test('a late portrait changes the height without starting again', async ({ page }) => {
    const table = await sit(page)
    await ready(page)
    const moss = card(page, 'Moss')
    const natural = () => moss.evaluate(el => parseFloat(el.style.getPropertyValue('--natural')))
    await tapAndHold(moss, DURATION / 5)
    const before = { natural: await natural(), progress: await progress(moss) }
    table.submitPortrait(portrait('f0'))
    await expect(moss.locator('.matchup-art')).toBeAttached()
    expect(await natural()).toBeGreaterThan(before.natural)
    expect(await progress(moss)).toBe(before.progress)
    await release(moss)
    await atRest(page)
  })

  test('changing the width or the setting finishes a moving card', async ({ page }) => {
    await sit(page)
    await ready(page)
    const moss = card(page, 'Moss'), nova = card(page, 'Nova')
    await tapAndHold(moss, DURATION / 5)
    await page.setViewportSize({ width: 600, height: 800 })
    await atRest(page)
    await expect(details(moss)).toBeVisible()
    await tapAndHold(moss, DURATION / 5)
    await tapAndHold(nova, DURATION / 5)
    await page.locator('.account-menu > button').click()
    await page.getByRole('radio', { name: 'Off', exact: true }).click()
    await atRest(page)
    await expect(details(moss)).toBeHidden()
    await expect(details(nova)).toBeVisible()
  })
})

test.describe('on Reduced', () => {
  test.use({ storageState: motion('reduced') })

  test('the size changes at once and only opening details fade', async ({ page }) => {
    await sit(page)
    await ready(page, 'reduced')
    const moss = card(page, 'Moss')
    const closed = await sizes(moss)
    // Every animation in the grid, one frame after a tap.
    const tap = () => disclosure(moss).evaluate(async button => {
      button.click()
      await new Promise(requestAnimationFrame)
      return button.closest('ul').getAnimations({ subtree: true }).map(animation => {
        animation.pause()
        return [animation.effect.target.className, ...new Set(animation.effect.getKeyframes().flatMap(Object.keys))]
          .filter(name => !['offset', 'easing', 'composite', 'computedOffset'].includes(name))
      })
    })
    expect(await tap()).toEqual([['matchup-details', 'opacity']])
    await expect(moss).not.toHaveAttribute('data-moving')
    const open = await sizes(moss)
    expect(open.surface).toBeGreaterThan(closed.surface + 10)
    await details(moss).evaluate(el => el.getAnimations()[0].play())
    await atRest(page)
    await expectSizes(moss, open)
    expect(await tap()).toEqual([])
    await atRest(page)
    await expectSizes(moss, closed)
  })
})

test('on Off nothing moves', async ({ page }) => {
  await sit(page)
  const moss = card(page, 'Moss')
  for (const isOpen of [true, false]) {
    await disclosure(moss).evaluate(async button => { button.click(); await new Promise(requestAnimationFrame) })
    await atRest(page)
    await expect(details(moss)).toBeVisible({ visible: isOpen })
  }
  await expect(grid(page)).not.toHaveAttribute('data-motion')
})
