import { expect, test } from '@playwright/test'
import { buildBracket, serveBracket } from './bracket-fixtures.js'
import { bringForward, buildRoom, card, cards, createTable, disclosure, expansion, portrait } from './matchup-fixtures.js'
import { motion } from './motion.js'
import { goHome, mergeOf, openChronicle, outcome, outcomes, review } from './results-fixtures.js'

// The moment a result lands. The rest of the suite runs on Off, where the same results
// simply appear. Nothing here depends on how fast the machine is: a movement is either
// counted, held on a frame, or waited out.
const button = (page, name) => page.getByRole('button', { name })
const land = (table, kind = 'winner', at = 5) => table.update((round, room) => {
  Object.assign(round, outcomes[kind].result(round.combatants), { resolvedAt: at })
  room.phase = 'battle'
})

// Counts each card that a result sets moving, and can hold them on their first frame.
async function watch(page) {
  await page.addInitScript(() => {
    window.moved = []
    const real = Element.prototype.animate
    Element.prototype.animate = function (keyframes, options) {
      const animation = real.call(this, keyframes, options)
      const frames = JSON.stringify(keyframes)
      if (this.dataset.combatant && /transform|opacity/.test(frames)) {
        window.moved.push([this.dataset.combatant, frames.includes('transform') ? 'travel' : 'fade', animation.effect.getComputedTiming().endTime])
        if (window.hold) animation.pause()
      }
      return animation
    }
  })
}
const moved = page => page.evaluate(() => window.moved)
const forget = page => page.evaluate(() => { window.moved = [] })
const settled = page => expect.poll(() => page.evaluate(() => ({
  moving: document.getAnimations().filter(a => a.effect.target?.closest('.matchup, .round-outcome, .bk-champions')).length,
  left: [...document.querySelectorAll('[data-combatant], [data-arrives]')].filter(el => /transform|opacity/.test(el.getAttribute('style') || '')).length,
}))).toEqual({ moving: 0, left: 0 })
const places = page => cards(page).evaluateAll(all => all.map(el => {
  const { x, y, width, height } = el.getBoundingClientRect()
  return [el.dataset.combatant, ...[x, y, width, height].map(Math.round)]
}))

async function sit(page, { actor = 'p1', count = 3, level = 'full', ...room } = {}) {
  await watch(page)
  const table = createTable(buildRoom({ count, ...room }), { portraits: [portrait('f0')] })
  await table.seat(page, actor)
  await table.live(page)
  if (level !== 'off') await expect(page.locator('.matchup')).toHaveAttribute('data-motion', level)
  // Results are ignored for a second after the page appears, as on a phone that just woke.
  return table
}

test.describe('on Full', () => {
  test.use({ storageState: motion('full') })

  for (const [role, actor] of [['the host', 'p0'], ['a player', 'p1'], ['a spectator', 's']]) {
    test(`${role} sees a winner come forward once`, async ({ page }) => {
      const table = await sit(page, { actor })
      land(table)
      await expect(outcome(page)).toContainText('Moss wins')
      await settled(page)
      expect((await moved(page)).map(m => m.slice(0, 2)).sort()).toEqual([['f0', 'travel'], ['f1', 'travel'], ['f2', 'travel']])
      const [front, ...others] = await places(page)
      expect(front[0]).toBe('f0')
      for (const other of others) expect(other[3]).toBeLessThan(front[3]) // they have sunk back
      // Nothing that follows on the same round is news.
      await forget(page)
      table.update(round => { round.chat = [{ playerName: 'Sage', text: 'Rigged.' }] })
      await expect(page.locator('.round-sidebar')).toContainText('Rigged.')
      table.submitPortrait(portrait('f1', 20))
      await expect(card(page, 'Nova').locator('.portrait').first()).toBeAttached()
      expect(await moved(page)).toEqual([])
    })
  }

  test('ties move together, for the same time however many there are', async ({ page }) => {
    for (const kind of ['partial draw', 'shared win', 'draw']) {
      const table = await sit(page, { count: kind === 'draw' ? 6 : 3 })
      land(table, kind)
      await expect(outcome(page)).toContainText(kind === 'shared win' ? 'Both advance.' : 'No one advances.')
      await settled(page)
      const times = new Set((await moved(page)).map(m => m[2]))
      expect([...times]).toEqual([900])
      const front = await page.locator('[data-front]').evaluateAll(all => all.map(el => el.offsetWidth))
      expect(new Set(front).size).toBe(1)
      expect(front).toHaveLength(kind === 'draw' ? 6 : 2)
      await page.unrouteAll({ behavior: 'ignoreErrors' })
      await page.goto('about:blank')
    }
  })

  test('reload, Review and history show the result already settled', async ({ page }) => {
    const table = await sit(page, { settings: { rosterSize: 1 } })
    land(table)
    await expect(outcome(page)).toContainText('Moss wins')
    await settled(page)
    const rest = await places(page)
    await page.reload()
    await expect(outcome(page)).toContainText('Moss wins')
    await expect(page.locator('.matchup')).toHaveAttribute('data-motion', 'full')
    expect(await places(page)).toEqual(rest)
    await button(page, 'Review').click()
    await expect(cards(review(page))).toHaveCount(3)
    await page.keyboard.press('Escape')
    await goHome(page)
    await openChronicle(page)
    await expect(cards(page)).toHaveCount(3)
    expect(await moved(page)).toEqual([])
  })

  test('a result missed while away is there on return, without a replay', async ({ page }) => {
    const table = await sit(page)
    // The live message never arrives. A later read brings it, either once the channel
    // is back or from the check a device makes the moment it is online again.
    await table.drop(page)
    land(table)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(outcome(page)).toContainText('Moss wins', { timeout: 20_000 })
    expect(await moved(page)).toEqual([])
    await expect(page.locator('p.sr-only[role=status]')).toHaveText('Moss wins') // still news to them
  })

  test('a result missed while the channel was down is there when it rejoins, without a replay', async ({ page }) => {
    const table = await sit(page)
    await table.drop(page)
    land(table)
    await expect(outcome(page)).toContainText('Moss wins', { timeout: 20_000 })
    expect(await moved(page)).toEqual([])
  })

  test('a hidden page, or one that just came back, settles instead', async ({ page }) => {
    const table = await sit(page)
    const show = hidden => page.evaluate(hidden => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
    await show(true)
    await show(false)
    land(table)
    await expect(outcome(page)).toContainText('Moss wins')
    expect(await moved(page)).toEqual([])
  })

  for (const [who, count, parents] of [['two parents, leaving one out', 3, ['f0', 'f2']], ['four parents', 4, ['f0', 'f1', 'f2', 'f3']]]) {
    test(`a merger brings together ${who}`, async ({ page }) => {
      const table = await sit(page, { count })
      const merge = all => ({ draw: { combatantIds: parents }, drawOutcome: 'all_advance', merge: mergeOf(all.filter(c => parents.includes(c.id))) })
      // Asking for a name, and the writer handing it back, are not results.
      table.update(round => { round.mergePending = { fromIds: parents, primaryOwnerId: 'p0', requestedFrom: 'p0' } })
      table.update(round => { delete round.mergePending; round.chat = [{ playerName: 'Sage', text: 'Your turn.' }] })
      await expect(page.locator('.round-sidebar')).toContainText('Your turn.')
      expect(await moved(page)).toEqual([])
      await page.evaluate(() => { window.hold = true })
      table.update((round, room) => { Object.assign(round, merge(round.combatants), { resolvedAt: 5 }); room.phase = 'battle' })
      await expect(outcome(page)).toContainText('merge into The Damp Garden')
      // Halfway through the parents are all in one place, and anyone left out is not.
      const at = await page.evaluate(() => {
        for (const card of document.querySelectorAll('[data-combatant]')) for (const a of card.getAnimations()) a.currentTime = 1200 * 0.42
        return [...document.querySelectorAll('[data-combatant]')].map(el => { const r = el.getBoundingClientRect(); return [el.dataset.combatant, Math.round(r.left + r.width / 2), Math.round(r.top)] })
      })
      const where = at.filter(([id]) => parents.includes(id)).map(([, x, y]) => x + ',' + y)
      expect(new Set(where).size).toBe(1)
      if (count === 3) expect(where).not.toContain(at.find(([id]) => id === 'f1').slice(1).join())
      expect(new Set((await moved(page)).map(m => m[2]))).toEqual(new Set([1200])) // and no draw effect beside it
      await page.evaluate(() => { window.hold = false; document.getAnimations().forEach(a => a.play()) })
      await settled(page)
      const made = card(page, 'The Damp Garden')
      await expect(made).toContainText('Nobody planted it.')
      await expect(disclosure(made)).toHaveAttribute('aria-expanded', 'true')
      const tops = await places(page)
      expect(tops[0][0]).toBe('garden')
      for (const other of tops.slice(1)) expect(other[2]).toBeGreaterThan(tops[0][2])
      // Artwork can come later, and can be redrawn. Neither is a new merger.
      await forget(page)
      let shown = 0
      for (const [id, revision, submitted] of [['late', 5, '2027-01-01T00:00:00Z'], ['edited', 6, '2027-01-02T00:00:00Z']]) {
        table.submitPortrait({ ...portrait('f0', revision), id, combatant_id: 'garden', submitted_at: submitted })
        const image = made.locator('.portrait img[data-loaded=true]').first()
        await expect.poll(async () => await image.count() && await image.getAttribute('src')).not.toBe(shown)
        shown = await image.getAttribute('src')
      }
      expect(await moved(page)).toEqual([])
      await page.reload()
      await expect(made).toContainText('Nobody planted it.')
      await button(page, 'Review').click()
      await expect(cards(review(page)).first()).toContainText('Nobody planted it.')
      await expect(cards(review(page)).first().locator('.portrait img[data-loaded=true]').first()).toBeVisible()
      expect(await moved(page)).toEqual([])
    })
  }

  test('a merger that fails to save plays nothing until it is saved', async ({ page }) => {
    const table = await sit(page, { actor: 'p1' })
    let failing = true
    await page.route('**/rpc/eights_save_room_variant', route => {
      if (failing) return route.fulfill({ status: 500, json: { message: 'Not saved.' } })
      const { p_data } = route.request().postDataJSON()
      return route.fulfill({ json: table.update((round, room) => Object.assign(room, p_data))._revision })
    })
    table.update(round => { round.mergePending = { fromIds: ['f0', 'f2'], primaryOwnerId: 'p1', requestedFrom: 'p1' } })
    await page.getByLabel('Name', { exact: true }).fill('The Damp Garden')
    await button(page, 'Confirm merge').click()
    await expect(page.getByRole('alert')).toContainText('Could not confirm the save.')
    await expect(page.locator('[data-depth=merged]')).toHaveCount(0)
    expect(await moved(page)).toEqual([])
    failing = false
    await button(page, 'Confirm merge').click()
    await expect(outcome(page)).toContainText('merge into The Damp Garden')
    await settled(page)
    expect(new Set((await moved(page)).map(m => m[2]))).toEqual(new Set([1200]))
  })

  test('a skipped merger is everyone advancing', async ({ page }) => {
    const table = await sit(page)
    table.update(round => { round.mergePending = { fromIds: ['f0', 'f2'], primaryOwnerId: 'p0', requestedFrom: 'p0' } })
    table.update((round, room) => { delete round.mergePending; Object.assign(round, outcomes['shared win'].result(round.combatants), { resolvedAt: 5 }); room.phase = 'battle' })
    await expect(outcome(page)).toContainText('Both advance.')
    await settled(page)
    expect(new Set((await moved(page)).map(m => m[2]))).toEqual(new Set([900]))
    await expect(page.locator('[data-depth=merged]')).toHaveCount(0)
  })

  for (const [kind, title, count] of [['winner', 'Moss wins', 3], ['merge', outcomes.merge.title, 5]]) test(`undo halfway through a ${kind} ends it, and the next result plays again`, async ({ page }) => {
    const table = await sit(page)
    await page.evaluate(() => { window.hold = true })
    land(table, kind)
    await expect(outcome(page)).toContainText(title)
    expect(await moved(page)).toHaveLength(count)
    // Undo removes the round, and dealing it again makes a new one.
    table.update((round, room) => { room.rounds = []; room.currentRound = 0 })
    await expect(outcome(page)).toHaveCount(0)
    await expect(cards(page)).toHaveCount(0)
    expect(await page.evaluate(() => document.getAnimations().filter(a => a.effect.target?.dataset.combatant).length)).toBe(0)
    await page.evaluate(() => { window.hold = false; window.moved = [] })
    const { rounds: [first] } = buildRoom({ count: 3 })
    table.room = { ...table.room, rounds: [{ ...first, id: 'again' }], currentRound: 1 }
    table.update((_, room) => { room.phase = 'vote' })
    await expect(button(page, /^Vote for/)).toHaveCount(3)
    await table.live(page)
    await expect(page.locator('.matchup')).toHaveAttribute('data-motion', 'full')
    await settled(page) // the new round comes up by itself, in page-motion.pw.js
    await forget(page)
    land(table, 'winner', 6)
    await settled(page)
    expect(await moved(page)).toHaveLength(3)
  })

  test('turning Motion off, or touching a card, ends it at once', async ({ page }) => {
    const table = await sit(page)
    const running = () => page.evaluate(() => document.getAnimations().filter(a => a.effect.target?.dataset?.combatant && a.playState !== 'finished' && !(a instanceof CSSTransition)).length)
    const stuck = () => page.evaluate(() => [...document.querySelectorAll('[data-combatant]')].filter(el => el.style.transform || el.style.opacity).length)
    await page.evaluate(() => { window.hold = true })
    land(table)
    await expect(outcome(page)).toContainText('Moss wins')
    expect(await running()).toBeGreaterThan(0)
    await page.locator('.coverflow-names button', { hasText: 'Nova' }).click()
    await expect.poll(running).toBe(0)
    expect(await stuck()).toBe(0)
    await expect(card(page, 'Nova')).not.toHaveAttribute('data-aside')
    table.update((round, room) => { delete round.winner; delete round.resolvedAt; room.phase = 'vote' })
    await expect(button(page, /^Vote for/)).toHaveCount(3)
    await forget(page)
    land(table, 'winner', 6)
    await expect.poll(running).toBeGreaterThan(0)
    await button(page, /Morgan/).first().click()
    await page.getByRole('radio', { name: 'Off' }).click({ force: true })
    await expect.poll(running).toBe(0)
    expect(await stuck()).toBe(0)
  })

  test('the winner stays closed until travel finishes, and interrupting snaps it open without unfolding', async ({ page }) => {
    const table = await sit(page)
    await page.evaluate(() => {
      window.hold = true
      window.unfolded = []
      new MutationObserver(changes => changes.forEach(({ target }) => {
        if (target.dataset?.combatant && target.hasAttribute('data-moving')) window.unfolded.push(target.dataset.combatant)
      })).observe(document.body, { subtree: true, attributeFilter: ['data-moving'] })
    })
    land(table)
    await expect(outcome(page)).toContainText('Moss wins')
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))))
    await expect(card(page, 'Moss')).toHaveAttribute('data-open', 'false')
    await expect(page.locator('[data-moving]')).toHaveCount(0)
    expect(await card(page, 'Moss').evaluate(el => el.getAnimations().length > 0 && el.getAnimations().every(a => a.playState === 'paused'))).toBe(true)
    expect(await page.evaluate(() => window.unfolded)).toEqual([])
    await page.evaluate(() => { window.hold = false; document.getAnimations().forEach(a => a.play()) })
    await settled(page)
    await expect(card(page, 'Moss')).toHaveAttribute('data-open', 'true')
    expect(await page.evaluate(() => window.unfolded)).toEqual(['f0'])
    table.update((round, room) => { delete round.winner; delete round.resolvedAt; room.phase = 'vote' })
    await expect(button(page, /^Vote for/)).toHaveCount(3)
    await page.evaluate(() => { window.hold = true; window.unfolded = [] })
    land(table, 'winner', 6)
    await expect(outcome(page)).toContainText('Moss wins')
    await expect(card(page, 'Moss')).toHaveAttribute('data-open', 'false')
    await page.locator('.coverflow-names button', { hasText: 'Nova' }).click()
    await expect(card(page, 'Nova')).toHaveAttribute('data-open', 'true')
    await expect(card(page, 'Moss')).toHaveAttribute('data-open', 'true')
    await expect(page.locator('[data-moving]')).toHaveCount(0)
    expect(await page.evaluate(() => window.unfolded)).toEqual([])
  })

  test('undoing back to an earlier decided round clears the removed winner from the status region', async ({ page }) => {
    const { rounds: [first] } = buildRoom({ count: 3 })
    const round1 = { ...first, id: 'r1', number: 1, winner: first.combatants[1], resolvedAt: 1 }
    const round2 = { id: 'r2', number: 2, createdAt: 2, combatants: first.combatants, picks: {}, arena: null }
    const table = await sit(page, { rounds: [round1, round2], currentRound: 2 })
    land(table, 'winner', 5)
    await expect(outcome(page)).toContainText('Moss wins')
    const status = page.locator('p.sr-only[role=status]')
    await expect(status).toHaveText('Moss wins')
    table.update(round => { round.chat = [{ playerName: 'Sage', text: 'Close one.' }] })
    await expect(page.locator('.round-sidebar')).toContainText('Close one.')
    await expect(status).toHaveText('Moss wins')
    table.update((_, room) => { room.rounds = [round1]; room.currentRound = 1; room.phase = 'battle' })
    await expect(outcome(page)).toContainText('Nova wins')
    await expect(status).toHaveText('')
  })

  test('closing the new form while it arrives leaves everything in place', async ({ page }) => {
    const table = await sit(page)
    await page.evaluate(() => { window.hold = true })
    land(table, 'merge')
    await expect(outcome(page)).toContainText(outcomes.merge.title)
    expect(await moved(page)).toHaveLength(5)
    await page.evaluate(() => { window.hold = false })
    const made = disclosure(card(page, 'The Damp Garden'))
    await made.focus()
    await page.keyboard.press('Enter')
    await expect(made).toHaveAttribute('aria-expanded', 'false')
    await settled(page)
    expect(await page.evaluate(() => [...document.querySelectorAll('[data-combatant]')].filter(el => el.style.transform || el.style.opacity || el.hasAttribute('data-moving')).length)).toBe(0)
    const { top } = await made.boundingBox().then(box => ({ top: box.y }))
    for (const name of ['Moss', 'Wet Sock']) expect((await disclosure(card(page, name)).boundingBox()).y).toBeGreaterThan(top)
  })

  test('a result corrected to a merger opens the new form', async ({ page }) => {
    const table = await sit(page)
    land(table)
    await settled(page)
    await forget(page)
    table.update(round => { round.winner = null; Object.assign(round, outcomes.merge.result(round.combatants)) })
    await expect(disclosure(card(page, 'The Damp Garden'))).toHaveAttribute('aria-expanded', 'true')
    expect(await moved(page)).toEqual([])
  })

  test('each card is as tall as its own story, and only the nearest three animate opening', async ({ page }) => {
    const table = await sit(page, { count: 6 })
    table.update(round => { round.combatants[1].bio = 'It never ends. '.repeat(120) })
    land(table)
    await settled(page)
    const height = name => card(page, name).evaluate(el => el.offsetHeight)
    expect(await height('Nova')).toBeGreaterThan(await height('Moss') + 100)
    await page.evaluate(() => {
      window.opening = new Set()
      new MutationObserver(all => all.forEach(({ target }) => { if (target.hasAttribute('data-moving')) window.opening.add(target.dataset.combatant) }))
        .observe(document.querySelector('.matchup'), { subtree: true, attributeFilter: ['data-moving'] })
    })
    await disclosure(card(page, 'Moss')).click()
    await expect(page.locator('.matchup-card[data-open=true]')).toHaveCount(0)
    await expect(page.locator('[data-moving]')).toHaveCount(0)
    expect(await page.evaluate(() => window.opening.size)).toBe(3)
  })

  test('a corrected result puts the new winner in front, without a replay', async ({ page }) => {
    const table = await sit(page)
    land(table)
    await settled(page)
    await forget(page)
    await page.locator('.coverflow-names button', { hasText: 'Nova' }).click()
    table.update(round => { round.winner = round.combatants[2] })
    await expect(outcome(page)).toContainText('Wet Sock wins')
    await expect(page.locator('.coverflow-names [aria-pressed=true]')).toHaveText('Wet Sock')
    await expect(card(page, 'Wet Sock')).not.toHaveAttribute('data-aside')
    // And if the one brought forward is replaced, the winner stands there instead.
    await page.locator('.coverflow-names button', { hasText: 'Nova' }).click()
    table.update(round => { round.combatants[1] = { ...round.combatants[1], id: 'f9', name: 'Tuesday' } })
    await expect(page.locator('.coverflow-names [aria-pressed=true]')).toHaveText('Wet Sock')
    expect(await moved(page)).toEqual([])
  })

  test('the keyboard passes over what a turned card only half shows', async ({ page }) => {
    const table = await sit(page)
    land(table, 'evolution')
    await settled(page)
    const change = page.locator('.matchup-change')
    await expect(change).not.toHaveAttribute('tabindex')
    await expect(disclosure(card(page, 'Moss'))).toHaveAttribute('aria-expanded', 'true')
    await page.locator('.coverflow-names button', { hasText: 'Nova' }).click()
    await expect(change).toHaveAttribute('tabindex', '-1')
    await expect(disclosure(card(page, 'Moss'))).not.toHaveAttribute('aria-expanded')
  })

  test('every control works while the cards are still moving', async ({ page }) => {
    const table = await sit(page, { actor: 'p0' })
    await page.evaluate(() => { window.hold = true })
    land(table)
    await expect(page.locator('p.sr-only[role=status]')).toHaveText('Moss wins') // said at once
    expect(await moved(page)).toHaveLength(3)
    await button(page, 'Review').click()
    await expect(review(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await button(page, 'Reveal Round 2').click()
    await expect(page.getByRole('heading', { name: /Round 2/ })).toBeVisible()
    await expect(button(page, /^Vote for/)).toHaveCount(3)
  })

  test('hidden owners and picks stay hidden through it', async ({ page }) => {
    const table = await sit(page, { settings: { anonymousCombatants: true, blindVoting: true } })
    await page.evaluate(() => { window.hold = true })
    land(table)
    await expect(outcome(page)).toContainText('Moss wins')
    expect(await page.locator('.round-main').innerHTML()).not.toMatch(/Robin|Sage/)
  })

  test('Brackets plays a result once, and carries the winner of the final to the title', async ({ page }) => {
    await watch(page)
    const table = await serveBracket(page, buildBracket({ decided: 5, live: true, as: 'p1' }))
    await expect(page.locator('.matchup')).toHaveAttribute('data-motion', 'full')
    await table.update(buildBracket({ decided: 6, as: 'p1' }))
    await expect(outcome(page)).toContainText('wins')
    await settled(page)
    expect((await moved(page)).filter(m => m[1] === 'travel')).toHaveLength(2)
    const said = page.locator('p.sr-only[role=status]')
    await expect(said).toContainText('wins')
    await table.update({ ...buildBracket({ decided: 5, live: true, as: 'p1' }), _revision: 50 }) // an undo opens the same round
    await expect(page.locator('.matchup-vote')).toHaveCount(2)
    await expect(said).toHaveText('')
    await table.update(buildBracket({ decided: 14, live: true, as: 'p1' }))
    await expect(page.getByRole('heading', { name: /15 of 15/ })).toBeVisible()
    await settled(page)
    await forget(page)
    await table.update(buildBracket({ decided: 15, as: 'p1', phase: 'review', championship: { champions: [], runnerUp: null, awards: [] } }))
    await expect(page.getByRole('region', { name: 'Champion', exact: true })).toBeVisible()
    await settled(page)
    expect(await moved(page)).toHaveLength(1)
  })

  test('anyone who fought can be brought forward by a tap, a name, a key or a swipe', async ({ page }, info) => {
    const table = await sit(page)
    land(table)
    await settled(page)
    const front = name => expect(disclosure(card(page, name))).toHaveAttribute('aria-expanded', 'true')
    await front('Moss')
    await bringForward(page, 'Nova')
    await front('Nova')
    expect((await expansion(page)).filter(Boolean)).toHaveLength(1)
    await disclosure(card(page, 'Moss')).focus()
    await page.keyboard.press('Enter')
    await front('Moss')
    await settled(page)
    const box = await card(page, 'Wet Sock').boundingBox()
    await page.mouse.click(box.x + box.width - 25, box.y + 60) // the part of it that shows
    await front('Wet Sock')
    await settled(page)
    const { x, y } = await card(page, 'Wet Sock').boundingBox()
    const across = Array.from({ length: 6 }, (_, i) => ({ x: x + 40 + i * 34, y: y + 150 + i }))
    if (info.project.use.hasTouch) {
      const touch = await page.context().newCDPSession(page)
      const send = (type, point) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] })
      await send('touchStart', across[0])
      for (const point of across.slice(1)) await send('touchMove', point)
      await send('touchEnd')
      await front('Moss')
      // A swipe leaves nothing behind that would eat the next key or tap.
      await disclosure(card(page, 'Wet Sock')).press('Enter')
      await front('Wet Sock')
    } else {
      // A mouse drag is for selecting text.
      const bio = await card(page, 'Wet Sock').locator('.matchup-bio').boundingBox()
      await page.mouse.move(bio.x + 1, bio.y + 8)
      await page.mouse.down()
      await page.mouse.move(bio.x + bio.width - 2, bio.y + 10, { steps: 5 })
      await page.mouse.up()
      expect(await page.evaluate(() => getSelection().toString().length)).toBeGreaterThan(5)
      await front('Wet Sock')
    }
    await bringForward(page, 'Moss')
    await front('Moss')
    // The front card still opens and closes, and the rest follow it.
    await disclosure(card(page, 'Moss')).click()
    expect(await expansion(page)).toEqual([false, false, false])
  })
})

for (const [level, expected] of [['reduced', 'fade'], ['off', null]]) test.describe(`on ${level}`, () => {
  test.use({ storageState: motion(level) })
  for (const kind of ['winner', 'merge']) test(`a ${kind} ends on the same screen as Full`, async ({ page, browser }, info) => {
    const { viewport, isMobile, hasTouch, colorScheme, baseURL } = info.project.use
    const full = await (await browser.newContext({ viewport, isMobile, hasTouch, colorScheme, baseURL, storageState: motion('full') })).newPage()
    for (const [seat, own] of [[page, level], [full, 'full']]) {
      const table = await sit(seat, { level: own })
      land(table, kind)
      await expect(outcome(seat)).toContainText(outcomes[kind].title)
      await settled(seat)
    }
    const how = await moved(page)
    expect(how.map(m => m[1])).toEqual(expected ? Array(kind === 'merge' ? 4 : 3).fill(expected) : [])
    for (const [, , time] of how) expect(time).toBeLessThanOrEqual(200)
    expect(await places(page)).toEqual(await places(full))
    expect(await outcome(page).innerText()).toBe(await outcome(full).innerText())
    await full.context().close()
  })
})
