import { expect, test } from '@playwright/test'
import { motion } from './motion.js'
import { buildBracket, serveBracket } from './bracket-fixtures.js'
import { bringForward, buildRoom, card, cards, createTable, disclosure, expand, expansion, laundromat, longText, portrait, reaction, vote } from './matchup-fixtures.js'
import { buildResolved, goHome, openChronicle, outcome, outcomes, resolvedAt, review } from './results-fixtures.js'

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
    ...Object.fromEntries(['.matchup-name', '.matchup-bio', '.matchup-art'].flatMap(part => {
      const node = el.querySelector(part), from = el.getBoundingClientRect()
      if (!node) return []
      const { left, top, width } = (node.querySelector('[data-moves]') ?? node).getBoundingClientRect()
      return [[part + ' x', left - from.left], [part + ' y', top - from.top], ...(part === '.matchup-art' ? [[part + ' width', width]] : [])]
    })) }
})
const expectSizes = async (scope, expected) => {
  const actual = await sizes(scope)
  for (const key of Object.keys(expected)) expect(actual[key], key).toBeCloseTo(expected[key], 1)
}

async function atRest(page) {
  await expect.poll(() => grid(page).evaluateAll(grids => {
    const inside = selector => grids.flatMap(el => [...el.querySelectorAll(selector)])
    return {
      moving: inside('[data-moving]').length,
      animations: grids.flatMap(el => el.getAnimations({ subtree: true })).length,
      // Where a card stands after a win is a style of its own. Only leftovers count.
      styles: inside('.matchup-card, .matchup-details, [data-moves]').map(node => node.getAttribute('style')).filter(style => /transform|opacity|--(open|closed|natural|x|y|scale|cut)/.test(style)),
      inert: inside('.matchup-card:not([data-aside]) [inert]').length,
    }
  })).toEqual({ moving: 0, animations: 0, styles: [], inert: 0 })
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

    const nameHeight = () => tall.locator('.matchup-name').evaluate(el => el.getBoundingClientRect().height)
    const closedName = await nameHeight()
    await tapAndHold(tall, 0)
    // The larger picture can wrap the name onto another line. The bio starts below it, never under it.
    const wrapped = await nameHeight() - closedName
    await expectSizes(tall, { ...closed, '.matchup-bio y': closed['.matchup-bio y'] + wrapped })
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
    for (const key in open) expect(Math.abs(nearlyOpen[key] - open[key]), key + ' ends in place').toBeLessThan(0.5)
    expect(partway['.matchup-art width']).toBeGreaterThan(closed['.matchup-art width'])
    expect(partway['.matchup-art width']).toBeLessThan(open['.matchup-art width'])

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
    await expect(details(moss)).toContainText('Stats')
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
    await expect(details(moss)).toContainText('Stats')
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

  test('a bio that rewraps partway is measured again', async ({ page }) => {
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await sit(page, buildRoom({ count: 2, long: true }))
    await ready(page)
    const tall = card(page, /^The Last Cartographer/)
    await tapAndHold(tall, DURATION / 4)
    const natural = () => tall.evaluate(el => parseFloat(el.style.getPropertyValue('--natural')))
    const before = await natural()
    // What a scrollbar does: the grid narrows and the window does not.
    await grid(page).evaluate(el => { el.style.width = el.offsetWidth * 0.6 + 'px' })
    await expect.poll(natural).toBeGreaterThan(before + 10)
    const measured = await natural()
    expect(await progress(tall), 'the movement goes on').toBeLessThan(1)
    await release(tall)
    await atRest(page)
    expect(Math.abs(measured - await tall.evaluate(el => el.offsetHeight))).toBeLessThan(1)
    expect(errors).toEqual([])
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

// The table around a moving card.
test.describe('on Full, around a moving card', () => {
  test.use({ storageState: motion('full') })

  let errors
  test.beforeEach(async ({ page }) => {
    errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    // Counts every start, so one that is over before a test looks is still seen.
    await page.addInitScript(() => {
      window.starts = 0
      new MutationObserver(changes => { window.starts += changes.filter(({ target, oldValue }) => oldValue === null && target.hasAttribute('data-moving')).length })
        .observe(document, { subtree: true, attributeFilter: ['data-moving'], attributeOldValue: true })
    })
  })
  test.afterEach(() => expect(errors).toEqual([]))
  const starts = page => page.evaluate(() => window.starts)
  const TIMES = [0, 20, 60, 120, 200, DURATION - 0.001]

  // Where everything is in the frame on screen, and anything out of place in it.
  const look = scope => scope.evaluate(el => {
    const rect = node => node.getBoundingClientRect(), wrong = []
    const page = document.documentElement
    if (page.scrollWidth > page.clientWidth) wrong.push('scrolls sideways')
    const all = [...el.parentElement.children].map(li => {
      const name = li.querySelector('h3').innerText, { top, bottom } = rect(li)
      const surface = top + parseFloat(getComputedStyle(li, '::before').height)
      const action = li.querySelector('.matchup-bar')
      const inside = li.querySelector('.matchup-head-row') // clips what a moving card has no room for yet
      if (surface > bottom + 0.1) wrong.push(name + ' is drawn past its row')
      if (rect(inside).bottom > rect(action).top + 0.1 || rect(action).bottom > surface + 0.1) wrong.push(name + ' has content outside its card')
      for (const control of [li.querySelector('.matchup-expand'), li.querySelector('h3 [data-moves]')]) {
        const { left, width, top, height } = rect(control)
        const front = document.elementFromPoint(left + width / 2, top + height / 2) // null when off screen
        if (front && !li.contains(front) && !front.closest('header')) wrong.push(name + ' has a covered control')
      }
      return { top, surface, isOpen: li.dataset.open === 'true', bar: rect(action).bottom }
    })
    for (const a of all) for (const b of all) {
      if (a.top === b.top && !a.isOpen && !b.isOpen && Math.abs(a.bar - b.bar) > 0.1) wrong.push('bars are not level')
    }
    const arena = el.parentElement.parentElement.querySelector('.arena-panel')
    if (arena && Math.max(...all.map(card => card.surface)) > rect(arena).top + 0.1) wrong.push('a card is drawn over the arena')
    return { wrong, top: rect(el).top, under: rect(el).top + parseFloat(getComputedStyle(el, '::before').height) - rect(el.querySelector('.matchup-bar')).bottom, scroll: scrollY, grid: rect(el.parentElement).height }
  })

  const many = (count, first = 0) => Array.from({ length: count }, (_, i) => portrait('f' + (first + i)))
  // f0 has a very long name and bio, and f1 has no bio at all.
  const live = (count, long = true) => () => {
    const room = buildRoom({ count, long, round: { arena: laundromat } })
    delete room.rounds[0].combatants[1].bio
    return room
  }
  const result = () => {
    const room = buildResolved('draw', { count: 4, round: { playerReactions: { p1: { f0: 'heart' }, p2: { f0: 'cry' }, s: { f0: 'angry' } } } })
    room.rounds[0].combatants[0].bio = longText.bio
    return room
  }
  for (const [name, build, portraits, width] of [
    ['two combatants without portraits', live(2), []],
    ['three combatants with some portraits', live(3), many(1)],
    ['four combatants with all their portraits', live(4), many(4)],
    ['five combatants without portraits', live(5), []],
    ['six combatants with some portraits at 320px', live(6), many(2, 1), 320],
    ['a result with every mark at 320px', result, [portrait('f0', 5), portrait('f0', 20), ...many(3, 1)], 320],
  ]) {
    test(`${name}: nothing else moves out of place`, async ({ page }) => {
      if (width) await page.setViewportSize({ width, height: 568 })
      await sit(page, build(), { portraits })
      await ready(page)
      const tall = cards(page).nth(0), short = cards(page).nth(1)
      if (await disclosure(tall).getAttribute('aria-expanded') === 'true') { await disclosure(tall).click(); await atRest(page) }
      if (build === result) await expect(tall.locator('.matchup-marks')).toHaveText(/Draw.*Then/)
      const isBeside = (await look(tall)).top === (await look(short)).top

      for (const [scope, opens, step] of [
        [tall, true, 'open beside a closed card'], [short, true, 'open beside a taller card'], [tall, false, 'close the taller card'],
        [tall, true, 'open beside a shorter card'], [short, false, 'close the shorter card'], [tall, false, 'close the last card'],
      ]) {
        await page.evaluate(() => window.scrollTo(0, 20))
        const before = await look(scope)
        await tapAndHold(scope, 0)
        const frames = []
        for (const time of TIMES) {
          await seek(scope, time)
          frames.push(await look(scope))
        }
        await release(scope)
        await atRest(page)
        const after = await look(scope)
        expect(before.wrong, step).toEqual([])
        for (const frame of [...frames, after]) {
          expect(frame.wrong, step).toEqual([])
          expect(frame.under, step + ', the bar stays on the bottom edge').toBeCloseTo(frames[0].under, 1)
          if (!opens) continue // a shorter page may have to scroll
          expect(frame.top, step).toBeCloseTo(before.top, 1)
          expect(frame.scroll, step).toBe(before.scroll)
        }
        const heights = [...frames, after].map(frame => frame.grid)
        expect(Math.abs(frames.at(-1).grid - after.grid), step).toBeLessThan(0.5)
        for (let i = 1; i < heights.length; i++) expect((heights[i] - heights[i - 1]) * (opens ? 1 : -1), step).toBeGreaterThan(-0.1)
        if (isBeside && scope === short) expect(Math.max(...heights) - Math.min(...heights), step).toBeLessThan(0.1)
      }
    })
  }

  test('one card opens while its neighbor closes', async ({ page }) => {
    await sit(page, live(4)(), { portraits: many(4) })
    await ready(page)
    const [tall, short] = [cards(page).nth(0), cards(page).nth(1)]
    await disclosure(tall).click()
    await atRest(page)
    for (let i = 0; i < 2; i++) {
      await tapAndHold(tall, 0)
      await tapAndHold(short, 0)
      for (const [a, b] of [[0, 0], [60, 20], [120, 200], [DURATION - 0.001, 60]]) {
        await seek(tall, a)
        await seek(short, b)
        expect((await look(tall)).wrong).toEqual([])
      }
      // The first to finish must not settle the other.
      await release(tall)
      await expect(tall).not.toHaveAttribute('data-moving')
      await expect(short).toHaveAttribute('data-moving')
      expect((await look(short)).wrong).toEqual([])
      await release(short)
      await atRest(page)
      expect((await expansion(page)).slice(0, 2)).toEqual(i ? [true, false] : [false, true])
    }
  })

  test('touch, mouse and keyboard move a card, keep focus on it and never vote', async ({ page, isMobile }) => {
    const table = await sit(page)
    await ready(page)
    const moss = card(page, 'Moss'), toggle = disclosure(moss)
    const press = isMobile ? () => toggle.tap() : () => toggle.click()
    for (const [open, act] of [[true, press], [false, press], [true, () => page.keyboard.press('Enter')], [false, () => page.keyboard.press('Space')]]) {
      // The input is real, so the pause has to be waiting for it.
      await toggle.evaluate((button, time) => button.addEventListener('click', () => requestAnimationFrame(() => {
        const [animation] = button.closest('li').getAnimations()
        animation.pause()
        animation.currentTime = time
      }), { once: true }), DURATION / 5)
      await act()
      await expect.poll(() => moss.evaluate(el => el.getAnimations()[0]?.playState)).toBe('paused')
      await expect(toggle).toHaveAttribute('aria-expanded', String(open))
      await expect(toggle).toBeFocused()
      await release(moss)
      await atRest(page)
      await expect(toggle).toBeFocused()
    }
    expect(table.picks).toEqual([])
    expect(table.saves).toEqual([])
  })

  test('votes, reactions and table updates count once and leave the movement alone', async ({ page }) => {
    const table = await sit(page)
    await ready(page)
    const moss = card(page, 'Moss')
    for (const [open, picks, reactions] of [[true, { p1: 'f0' }, { p1: { f0: 'heart' } }], [false, {}, { p1: { f0: 'heart' } }]]) {
      await tapAndHold(moss, open ? DURATION * 0.9 : DURATION / 5)
      const held = await moss.evaluateHandle(el => el.getAnimations()[0])
      const before = await progress(moss)
      const sent = table.picks.length
      // Anywhere above the bar votes, on every frame.
      await moss.locator('.matchup-head').click({ position: { x: 24, y: 24 } })
      await expect(vote(moss)).toHaveAttribute('aria-pressed', String(open))
      expect(table.picks).toHaveLength(sent + 1)
      if (open) {
        await reaction(moss, '❤').click()
        await expect(reaction(moss, '❤')).toHaveAttribute('aria-pressed', 'true')
        expect(table.picks).toHaveLength(sent + 1)
      }
      const text = 'Never trust a sock, part ' + sent
      table.update(round => { round.chat = [{ playerName: 'Sage', text }]; round.picks = { ...round.picks, p2: 'f0' } })
      await expect(page.getByText(text)).toBeAttached()
      expect(table.round().picks).toEqual({ ...picks, p2: 'f0' })
      expect(table.round().playerReactions).toEqual(reactions)
      expect(await moss.evaluate((el, held) => el.getAnimations().length === 1 && el.getAnimations()[0] === held, held)).toBe(true)
      expect(await progress(moss)).toBe(before)
      await release(moss)
      await atRest(page)
      await expect(disclosure(moss)).toHaveAttribute('aria-expanded', String(open))
      if (!open) continue
      // At rest, an update must not play the opening again.
      const played = await starts(page)
      table.submitPortrait(portrait('f0'))
      await expect(moss.locator('.matchup-art img[data-loaded=true]')).toBeVisible()
      table.update(round => { round.chat = [{ playerName: 'Sage', text: 'I stand by it.' }] })
      await expect(page.getByText('I stand by it.')).toBeAttached()
      expect(await starts(page)).toBe(played)
      await expect(details(moss)).toBeVisible()
    }
  })

  const nextRound = (round, room) => {
    room.rounds.push({ ...round, id: 'r2', number: 2, picks: {}, playerReactions: {} })
    Object.assign(round, { winner: round.combatants[0], resolvedAt: 2 })
    room.currentRound = 2
  }
  for (const [name, leave, arrive] of [
    ['a new round', (page, table) => table.update(nextRound), page => expect(page.getByText(/Round 2/).first()).toBeVisible()],
    ['a result', (page, table) => table.update((round, room) => {
      Object.assign(round, outcomes.winner.result(round.combatants), { resolvedAt, serverResolvedAt: resolvedAt })
      room.phase = 'battle'
    }), page => expect(outcome(page)).toContainText('Moss wins')],
    ['Home', page => goHome(page), page => expect(cards(page)).toHaveCount(0)],
  ]) {
    test(`${name} takes over from moving cards and leaves nothing behind`, async ({ page }) => {
      const table = await sit(page)
      await ready(page)
      const moss = card(page, 'Moss'), nova = card(page, 'Nova')
      await disclosure(moss).click()
      await atRest(page)
      await tapAndHold(moss, DURATION / 5) // closing
      await tapAndHold(nova, DURATION / 5) // opening
      const played = await starts(page)
      await leave(page, table)
      // The held cards would wait for ever, so this also shows that nothing waits for them.
      await arrive(page)
      if (name !== 'Home') await atRest(page) // both have their own movement, in result-reveal.pw.js and page-motion.pw.js
      await expect(page.locator('[data-moving], .matchup-card:not([data-aside]) [inert]')).toHaveCount(0)
      expect(await page.evaluate(() => document.getAnimations().filter(a => a.effect.target?.closest('.matchup')).length)).toBe(0)
      if (name !== 'a result') expect(await starts(page)).toBe(played)
      if (name === 'Home') return
      await atRest(page)
      expect(await expansion(page)).toEqual([name === 'a result', false, false])
      if (name === 'a result') await bringForward(page, 'Nova')
      else await disclosure(nova).click()
      await atRest(page)
      await expect(details(nova)).toBeVisible()
    })
  }

  test('reload, Review and history start settled', async ({ page }) => {
    await sit(page, buildResolved('winner', { roster: 1 }))
    await ready(page)
    const settled = async (scope, open) => {
      await expect(cards(scope)).toHaveCount(3)
      await expect(scope.locator('.matchup').first()).toHaveAttribute('data-motion', 'full')
      expect(await expansion(scope)).toEqual(open)
      expect(await starts(page)).toBe(0)
    }
    await settled(page, [true, false, false])
    await page.reload()
    await settled(page, [true, false, false])
    await page.getByRole('button', { name: 'Review', exact: true }).click()
    await settled(review(page), await expansion(review(page)))
    await page.keyboard.press('Escape')
    await goHome(page)
    await openChronicle(page)
    await settled(page, [true, true, true])
    // The counter works, and a tap on an old round still moves.
    await disclosure(card(page, 'Moss')).click()
    await atRest(page)
    expect(await starts(page)).toBe(1)
  })

  test('Motion arriving late does not move a card that is already open', async ({ page }) => {
    let arrive
    const wait = new Promise(resolve => { arrive = resolve })
    await page.route('**/src/motionEngine.js*', async route => { await wait; await route.continue() })
    await sit(page)
    const moss = card(page, 'Moss')
    await expand(moss)
    await expect(details(moss)).toBeVisible()
    arrive()
    await ready(page)
    await atRest(page)
    expect(await starts(page)).toBe(0)
    await expect(details(moss)).toBeVisible()
    await tapAndHold(moss, DURATION / 5)
    await release(moss)
    await atRest(page)
    await expect(details(moss)).toBeHidden()
  })

  test('a new Brackets vote starts closed while a card is moving', async ({ page }) => {
    const table = await serveBracket(page, buildBracket({ decided: 4, live: true, as: 'p1' }))
    await ready(page)
    const [first, second] = [cards(page).nth(0), cards(page).nth(1)]
    await disclosure(first).click()
    await atRest(page)
    await tapAndHold(second, DURATION / 5)
    const played = await starts(page)
    await table.update(view => {
      Object.assign(view.rounds.find(round => round.status === 'live'), { voteNumber: 2, picks: {} })
      return view
    })
    await expect(page.getByText('Vote 2', { exact: true })).toBeVisible()
    expect(await expansion(page)).toEqual([false, false])
    await atRest(page)
    expect(await starts(page)).toBe(played)
  })

  for (const [role, actor] of [['player', 'p1'], ['spectator', 's']]) {
    test(`no frame shows a ${role} a hidden owner or vote`, async ({ page }) => {
      const table = createTable(buildRoom({ settings: { anonymousCombatants: true, blindVoting: true }, round: { picks: { p2: 'f1' } } }))
      await table.seat(page, actor)
      await table.live(page)
      await ready(page)
      const nova = card(page, 'Nova')
      // Attributes count too. A label or title would give a name away.
      const leaked = () => page.locator('.matchup').evaluate(el => el.outerHTML.match(/Robin|Morgan|Sage|Picked by|Your pick/g))
      for (const opens of [true, false]) {
        await tapAndHold(nova, 0)
        for (const time of TIMES) {
          await seek(nova, time)
          expect(await leaked()).toBeNull()
        }
        // Another vote lands while the card is held.
        table.update(round => { round.picks = opens ? { p2: 'f1', p0: 'f1' } : { p2: 'f1' } })
        await expect(page.getByText((opens ? 2 : 1) + ' of 3 picked')).toBeVisible()
        expect(await leaked()).toBeNull()
        await release(nova)
        await atRest(page)
        expect(await leaked()).toBeNull()
      }
    })
  }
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

test('on Off nothing moves and Motion is never downloaded', async ({ page }) => {
  const engines = []
  page.on('request', request => { if (request.url().includes('motionEngine')) engines.push(request.url()) })
  await sit(page)
  const moss = card(page, 'Moss')
  for (const isOpen of [true, false]) {
    await disclosure(moss).evaluate(async button => { button.click(); await new Promise(requestAnimationFrame) })
    await atRest(page)
    await expect(details(moss)).toBeVisible({ visible: isOpen })
  }
  await expect(grid(page)).not.toHaveAttribute('data-motion')
  expect(engines).toEqual([])
})
