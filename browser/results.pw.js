import { expect, test } from '@playwright/test'
import { arena, artwork, card, cards, createTable, disclosure, expansion, indicator, laundromat, longText, portrait, sidebar, vote } from './matchup-fixtures.js'
import { buildResolved, chat, decisions, evolvedArena, goHome, marks, mergeOf, openChronicle, outcome, outcomes, pager, review } from './results-fixtures.js'
import { layoutIssues } from './visual-checks.js'

// Resolved rounds at the table and in the record. matchup.pw.js covers the live
// round, and the multiplayer tests cover saving a result on the real server.
const button = (page, name) => page.getByRole('button', { name })
async function another(browser, info) {
  const { viewport, isMobile, hasTouch, colorScheme, baseURL } = info.project.use
  return (await browser.newContext({ viewport, isMobile, hasTouch, colorScheme, baseURL })).newPage()
}
const then = page => button(page, /^Then\. Show Moss/)
const now = page => button(page, /^Now\. Show Moss/)
// Moss was redrawn after the round. Nova was first drawn after it.
const before = portrait('f0', 5), after = portrait('f0', 20), late = portrait('f1', 20)

for (const [i, [kind, { title, story, marks: expected }]] of Object.entries(outcomes).entries()) {
  const actor = ['p1', 's', 'p0'][i % 3]
  test(`${kind}: the table and the record tell the same story`, async ({ page }) => {
    const table = createTable(buildResolved(kind))
    await table.seat(page, actor)
    const tells = async () => {
      await expect(outcome(page)).toContainText(title)
      await expect(outcome(page)).toContainText(story)
      await expect(cards(page).getByRole('heading')).toHaveText(['Moss', 'Nova', 'Wet Sock'])
      expect(await marks(page)).toEqual(expected)
      await expect(card(page, 'Moss')).toContainText('❤️ 1')
      await expect(card(page, 'Nova')).toContainText('😂 1')
      await expect(card(page, 'Moss')).toContainText('Picked by Robin, Morgan')
      await expect(sidebarOf(page)).toContainText(chat[0].text)
      // The round is over. Nothing on it can still be voted on, reacted to or written.
      await expect(vote(page)).toHaveCount(0)
      await expect(button(page, /❤|😡|😂/)).toHaveCount(0)
      await expect(page.getByPlaceholder('Add a message…')).toHaveCount(0)
    }
    await tells()
    expect(await expansion(page)).toEqual(expected.map(Boolean)) // whoever won or tied starts open

    const form = { evolution: ['Old Growth', 'Has outlived the argument.'], merge: ['The Damp Garden', 'Nobody planted it.'] }[kind]
    if (form) {
      const links = button(page, new RegExp('into ' + form[0]))
      await expect(links).toHaveCount(kind === 'merge' ? 2 : 1)
      await links.first().focus()
      await page.keyboard.press('Enter')
      const sheet = page.getByRole('dialog', { name: 'Combatant record' })
      for (const text of form) await expect(sheet).toContainText(text)
      await page.goBack()
      await expect(sheet).toHaveCount(0)
      await expect(card(page, 'Moss')).toBeVisible()
    }
    await goHome(page)
    await openChronicle(page)
    await tells()
    expect(await expansion(page)).toEqual([true, true, true])
  })
}
const sidebarOf = page => page.locator('.round-sidebar')

for (const [role, actor] of [['player', 'p1'], ['host', 'p0'], ['assisting host', 'p1'], ['spectator', 's']]) {
  test(`${role} keeps hidden owners and picks hidden after the result, and only sees their own actions`, async ({ page }) => {
    const table = createTable(buildResolved('winner', { settings: { anonymousCombatants: true, blindVoting: true, arenaEvolutionEnabled: true },
      round: { picks: { p0: 'f0', p2: 'f1' } } }), { actingHost: role === 'assisting host' ? 'p1' : null })
    await table.seat(page, actor)
    await expect(outcome(page)).toContainText('Moss wins')
    for (const closed of ['Nova', 'Wet Sock']) await disclosure(card(page, closed)).click()
    // Attributes count too. A label or title would give a name away.
    const leaked = async scope => (await scope.evaluateAll(all => all.map(el => el.outerHTML).join())).match(/Robin|Morgan|Sage/g)
    expect(await leaked(page.locator('.matchup, .round-outcome'))).toBeNull()
    await expect(sidebar(page)).not.toContainText('Picked')

    const runs = role === 'host' || role === 'assisting host', host = role === 'host' ? 1 : 0
    await expect(button(page, 'Reveal Round 2')).toHaveCount(runs ? 1 : 0)
    for (const name of [/Undo last round/, 'End game early', /Evolve arena/, 'Transfer game host']) await expect(button(page, name)).toHaveCount(host)
    if (!runs) await expect(page.getByText(/Waiting for (the )?host to/)).toBeVisible()

    await button(page, 'Review').click()
    await expect(cards(review(page))).toHaveCount(3)
    for (const reviewed of await cards(review(page)).all()) await disclosure(reviewed).click()
    expect(await leaked(review(page).locator('.matchup'))).toBeNull()
  })
}

test('the host goes on to the next round and everyone follows', async ({ page, browser }, info) => {
  const table = createTable(buildResolved('evolution'))
  const [player, spectator] = await Promise.all([another(browser, info), another(browser, info)])
  await Promise.all([table.seat(page, 'p0'), table.seat(player, 'p1'), table.seat(spectator, 's')])
  await Promise.all([page, player, spectator].map(table.live))
  const names = await decisions(page).getByRole('button').allInnerTexts()
  expect(names[0]).toBe('Reveal Round 2')
  expect(names.slice(-2).join()).toMatch(/Undo last round,End game early/)
  await expect(disclosure(card(player, 'Moss'))).toHaveAttribute('aria-expanded', 'true')

  await button(page, 'Reveal Round 2').click()
  for (const seat of [page, player, spectator]) {
    await expect(seat.getByRole('heading', { name: /Round 2/ })).toBeVisible()
    await expect(outcome(seat)).toHaveCount(0)
    expect(await expansion(seat)).toEqual([false, false, false])
    expect(await marks(seat)).toEqual([null, null, null])
  }
  // The evolved form waits for the next game. Round two has the original.
  expect(table.round().combatants.map(c => c.name)).toEqual(['Moss', 'Nova', 'Wet Sock'])
  await button(player, 'Review').click()
  await button(review(player), /Round 1/).click()
  await expect(review(player)).toContainText('Moss beat Nova and Wet Sock')
  await expect(button(review(player), /into Old Growth/)).toBeVisible()
  await Promise.all([player, spectator].map(seat => seat.context().close()))
})

test('corrections ask first, cancel cleanly and tell the table', async ({ page, browser }, info) => {
  const table = createTable(buildResolved('merge'))
  const player = await another(browser, info)
  await Promise.all([table.seat(page, 'p0'), table.seat(player, 'p1')])
  await Promise.all([table.live(page), table.live(player)])
  for (const [name, question] of [[/Undo last round/, /reverse the draw/], ['End game early', /no-contest/]]) {
    await button(page, name).click()
    await expect(page.getByText(question)).toBeVisible()
    await expect(button(page, 'Reveal Round 2')).toHaveCount(0)
    await button(page, 'Cancel').click()
    await expect(page.getByText(question)).toHaveCount(0)
    await expect(button(page, 'Reveal Round 2')).toBeVisible()
  }
  expect(table.saves).toEqual([])
  await button(page, /Undo last round/).click()
  await button(page, 'Yes, undo it').click()
  await expect(player.getByText('Host undid Round 1')).toBeVisible()
  for (const seat of [page, player]) await expect(outcome(seat)).toHaveCount(0)
  expect(table.room).toMatchObject({ currentRound: 0, rounds: [], phase: 'battle' })
  await expect(button(page, /Begin Round 1/)).toBeVisible()
  await player.context().close()
})

test('an arena changes after its round while the original setting stays', async ({ page, browser }, info) => {
  const table = createTable(buildResolved('winner', { settings: { arenaEvolutionEnabled: true } }))
  const spectator = await another(browser, info)
  await Promise.all([table.seat(page, 'p0'), table.seat(spectator, 's')])
  await Promise.all([table.live(page), table.live(spectator)])
  await page.route('**/rpc/eights_save_arena_variant', route => {
    const { p_data } = route.request().postDataJSON()
    return route.fulfill({ json: table.update((round, room) => Object.assign(room, p_data))._revision })
  })
  await button(page, /Evolve arena/).click()
  await expect(button(page, /Reveal Round 2|Undo last round/)).toHaveCount(0)
  await button(page, 'Cancel').click()
  await expect(button(page, 'Reveal Round 2')).toBeVisible()
  await button(page, /Evolve arena/).click()
  await page.getByPlaceholder('What is this arena called now?').fill(evolvedArena.name)
  await page.getByPlaceholder("What's different about this version?").fill(evolvedArena.description)
  await page.getByPlaceholder('Any rule changes for this form?').fill(evolvedArena.houseRules)
  await button(page, /Save evolution/).click()
  for (const seat of [page, spectator]) {
    for (const place of [laundromat, evolvedArena]) for (const text of [place.name, place.description, place.houseRules])
      await expect(arena(seat)).toContainText(text)
    await expect(arena(seat).getByRole('button')).toHaveCount(0)
  }
  await expect(button(page, /Evolve arena/)).toHaveCount(0)
  await button(page, 'Reveal Round 2').click()
  await expect(arena(spectator)).toContainText(evolvedArena.name)
  await expect(arena(spectator)).not.toContainText(laundromat.description)
  await spectator.context().close()
})

for (const place of ['at the table', 'in The Chronicles']) test(`portraits switch between then and now ${place}`, async ({ page }) => {
  const table = createTable(buildResolved('winner'), { portraits: [before] })
  await table.seat(page, 's')
  if (place === 'at the table') await table.live(page)
  else await goHome(page).then(() => openChronicle(page)) // reads again as it connects, so nothing below can be missed
  const moss = card(page, 'Moss'), shown = moss.locator('.matchup-details').locator('.portrait img[data-loaded=true]')
  await expect(shown).toHaveAttribute('src', /f0-5/)
  await expect(then(page)).toHaveCount(0)

  // A drawing submitted later never replaces how they looked then.
  table.submitPortrait(after)
  await expect(then(moss)).toBeVisible()
  await expect(shown).toHaveAttribute('src', /f0-5/)
  await then(moss).focus()
  await page.keyboard.press('Enter')
  await expect(shown).toHaveAttribute('src', /f0-20/)
  await expect(moss.locator('.matchup-details .portrait-empty')).toBeHidden() // it would show through a round portrait
  await expect(now(moss)).toBeFocused()
  await expect(disclosure(moss)).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Space')
  await expect(shown).toHaveAttribute('src', /f0-5/)

  const nova = card(page, 'Nova')
  table.submitPortrait(late)
  if (place === 'at the table') {
    await expect(indicator(nova)).toBeVisible()
    await disclosure(nova).click()
  }
  await expect(nova.getByText('Now', { exact: true }).first()).toBeVisible()
  await expect(button(nova, /^(Then|Now)\./)).toHaveCount(0)

  // With everyone drawn, every card gets a thumbnail of the same size.
  table.submitPortrait(portrait('f2', 20))
  const thumbs = page.locator('.matchup-thumb')
  await expect(artwork(thumbs)).toHaveCount(3)
  const sizes = await thumbs.evaluateAll(all => all.map(el => el.getBoundingClientRect()).map(r => Math.round(r.width) + 'x' + Math.round(r.height)))
  expect(new Set(sizes).size).toBe(1)
  table.removePortrait('f0-5')
  await expect(shown).toHaveAttribute('src', /f0-20/)
  await expect(button(moss, /^(Then|Now)\./)).toHaveCount(0)
  table.removePortrait('f0-20')
  await expect(thumbs).toHaveCount(0)
  await expect(moss.locator('.portrait')).toHaveCount(0)
})

// Round one changed the arena and round two was never decided.
function recorded(extra) {
  const room = buildResolved('merge', { round: { arenaEvolution: { variantId: 'a2', variantName: evolvedArena.name, snapshot: evolvedArena } }, ...extra })
  const [first] = room.rounds
  return { ...room, phase: 'ended', endedEarly: true, currentRound: 2, rounds: [first,
    { id: 'r2', number: 2, createdAt: 2, combatants: first.combatants.slice(1), picks: {}, arena: evolvedArena }] }
}
for (const view of ['The Chronicles', 'a shared link']) test(`${view} pages through a game and keeps each arena as it was`, async ({ page }) => {
  const table = createTable(buildResolved('winner', { settings: { anonymousCombatants: true } }))
  await table.seat(page, 'p1')
  await goHome(page)
  table.room = recorded({ settings: { anonymousCombatants: true } })
  if (view === 'The Chronicles') await openChronicle(page)
  else await page.goto('/?room=MOON')
  const rounds = pager(page)
  await expect(outcome(rounds)).toContainText(outcomes.merge.title)
  await expect(card(page, 'Moss')).toContainText('by Robin') // a finished game names its owners
  await expect(arena(page)).toContainText(laundromat.houseRules)
  await expect(arena(page)).toContainText(evolvedArena.name)
  await expect(button(rounds, 'Previous round')).toBeDisabled()
  await button(rounds, 'Next round').click()
  await expect(outcome(rounds)).toContainText('No result recorded')
  await expect(cards(page)).toHaveCount(2)
  expect(await marks(page)).toEqual([null, null])
  await expect(arena(page)).toContainText(evolvedArena.houseRules)
  await expect(arena(page)).not.toContainText(laundromat.description)
  await expect(page.getByText(/Round chat/)).toHaveCount(0)
  await button(rounds, 'Previous round').click()
  await expect(outcome(rounds)).toContainText(outcomes.merge.title)
})

test('the last round leads to the MVP ballot, then completion', async ({ page }) => {
  const table = createTable(buildResolved('shared win', { roster: 1 }))
  const nominees = table.round().combatants.map(({ id, name }) => ({ id, name }))
  const award = { id: 'mvp', result: null, votes: [], ballot_state: { phase: 'nomination', lockedVoterIds: [], runoffPool: null, nominees, voters: { p0: 'Robin', p1: 'Morgan' } } }
  await table.seat(page, 'p0')
  await page.route('**/rest/v1/awards?**', route => route.fulfill({ json: award }))
  await page.route('**/rpc/eights_open_room_ballot', route => route.fulfill({ json: table.update((round, room) => { room.mvpVote = { awardId: 'mvp' } }) }))
  await page.route('**/rpc/eights_submit_ballot', route => {
    award.result = [nominees[2]]
    return route.fulfill({ json: award })
  })
  const complete = button(page, /Complete game/), last = decisions(page)
  await expect(complete).toBeVisible()
  await expect(button(page, /Reveal Round|End game early/)).toHaveCount(0)
  expect((await last.getByRole('button').allInnerTexts()).at(-1)).toMatch(/Undo last round/)
  await button(page, 'Full roster').click()
  await button(page, 'Start MVP vote').click()
  await expect(page.getByText('0 of 2 locked in')).toBeVisible()
  await expect(button(page, /Complete game|Next Game/)).toHaveCount(0)
  await button(last, 'Wet Sock').click()
  await button(page, 'Lock in').click()
  await expect(last.getByText('Wet Sock', { exact: true })).toBeVisible()
  await complete.click()
  await expect.poll(() => table.room.phase).toBe('ended')
  await expect(button(page, 'Create a room')).toBeVisible()
})

// The saved game and its live update both send the host Home. A browser moves through
// history a little later, so hold each move long enough for the second to arrive.
for (const [name, roster, buttons] of [['completing', 1, [/Complete game/]], ['ending', 2, ['End game early', /^Yes/]]]) {
  test(`${name} a game takes the host and players Home once`, async ({ page, browser }, info) => {
    const table = createTable(buildResolved('winner', { roster }))
    const player = await another(browser, info), seats = [[page, 'p0'], [player, 'p1']]
    await Promise.all(seats.map(async ([seat, actor]) => {
      await seat.addInitScript(() => {
        const go = history.go.bind(history)
        history.go = distance => setTimeout(go, 250, distance)
      })
      await table.seat(seat, actor)
      await table.live(seat)
    }))
    for (const step of buttons) await button(page, step).click()
    await Promise.all(seats.map(async ([seat]) => {
      await expect(button(seat, 'Create a room')).toBeVisible()
      // A second move would leave Eights, or fail here on its way out.
      await seat.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)))
      await expect(button(seat, 'Create a room')).toBeVisible()
    }))
    expect(table.room.phase).toBe('ended')
    await player.context().close()
  })
}

test('a result without an arena, chat, picks, reactions or bios leaves nothing empty', async ({ page }) => {
  const room = buildResolved('winner', { round: { arena: null, chat: [], picks: {}, playerReactions: undefined } })
  room.rounds[0].combatants = room.rounds[0].combatants.map(c => ({ ...c, bio: '' }))
  const table = createTable(room)
  await table.seat(page, 's')
  for (const record of [false, true]) {
    if (record) await goHome(page).then(() => openChronicle(page))
    await expect(outcome(page)).toContainText('Moss wins')
    await expect(arena(page)).toHaveCount(0)
    await expect(page.locator('.round-context, .arena-panel, blockquote, .portrait')).toHaveCount(0)
    await expect(page.getByText(/Round chat|Picked by|undefined|null/)).toHaveCount(0)
  }
})

// Columns from docs/ui-refresh.md, as in matchup.pw.js.
const columns = (count, width) => width < 768 ? (count === 3 ? 1 : 2) : [2, 4].includes(count) ? 2 : 3
for (const [count, kind, actor] of [[2, 'evolution', 'p1'], [3, 'merge', 's'], [4, 'evolution', 'p0'], [6, 'merge', 'p1'], [8, 'legacy draw', 'p0']]) {
  test(`${count} combatants fit every width after ${kind}`, async ({ page }, info) => {
    const phone = info.project.name === 'phone'
    const room = buildResolved(kind, { count, long: true, settings: { arenaEvolutionEnabled: true }, round: {
      arena: { ...laundromat, houseRules: longText.rules },
      arenaEvolution: { variantId: 'a2', variantName: longText.name, snapshot: { ...evolvedArena, description: longText.bio } } } })
    const round = room.rounds[0]
    if (round.evolution) round.evolution.toName = longText.name + ' Returns'
    if (round.merge) round.merge = { ...mergeOf(round.combatants.slice(0, -1)), toName: longText.unbroken + 'landed' }
    if (round.merge) round.draw.combatantIds = round.merge.fromIds
    const drawn = Array.from({ length: count }, (_, i) => portrait('f' + i, i % 2 ? 5 : 20))
    const table = createTable(room, { portraits: [before, ...(count % 4 ? drawn : drawn.slice(0, -1))] })
    await table.seat(page, actor)
    for (const state of ['table', 'record']) {
      if (state === 'record') await goHome(page).then(() => openChronicle(page))
      await expect(cards(page)).toHaveCount(count)
      await expect(page.locator('.portrait').first()).toBeVisible()
      for (const width of phone ? [320, 390] : [768, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 })
        const where = `${state} at ${width}px`
        const lefts = await cards(page).evaluateAll(all => all.map(el => Math.round(el.getBoundingClientRect().left)))
        expect.soft(new Set(lefts).size, 'columns, ' + where).toBe(columns(count, width))
        const [main, side] = await Promise.all(['.round-main', '.round-sidebar'].map(name => page.locator(name).first().boundingBox()))
        expect.soft(side.x >= main.x + main.width, 'sidebar beside the round, ' + where).toBe(width >= 1100)
        expect.soft(await page.evaluate(layoutIssues), where).toEqual([])
      }
    }
  })
}

test('a result brings everyone back to the top, however far down they were', async ({ page }) => {
  const resolved = buildResolved('winner', { count: 6 })
  const { winner, resolvedAt, serverResolvedAt, ...live } = resolved.rounds[0]
  const table = createTable({ ...resolved, phase: 'vote', rounds: [live] })
  await page.setViewportSize({ width: page.viewportSize().width, height: 420 })
  await table.seat(page, 'p1')
  await table.live(page)
  await expect(vote(page).first()).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
  table.update((round, room) => { Object.assign(round, { winner, resolvedAt, serverResolvedAt }); room.phase = 'battle' })
  await expect(outcome(page)).toContainText(winner.name + ' wins')
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  await expect(outcome(page)).toBeInViewport()
})

for (const from of ['a combatant', 'an arena']) test(`the game behind ${from} opens at its round and returns to the same place`, async ({ page }) => {
  const table = createTable(buildResolved('evolution'))
  await table.seat(page, 'p1')
  await goHome(page)
  const moss = { id: 'f0', name: 'Moss', bio: longText.bio.repeat(4), owner_id: 'p0', owner_name: 'Robin', status: 'published' }
  const bornFrom = { gameCode: 'MOON', roundNumber: 1, opponentName: 'Nova' }
  await page.route('**/rest/v1/combatants?**', route => route.fulfill({ json: [moss,
    { ...moss, id: 'grown', name: 'Old Growth', lineage: { rootId: 'f0', parentId: 'f0', generation: 1, bornFrom } }] }))
  await page.route('**/rest/v1/arenas?**', route => route.fulfill({ json: [{ ...laundromat, bio: longText.bio.repeat(4), status: 'published' }] }))
  await page.setViewportSize({ width: page.viewportSize().width, height: 420 })
  await button(page, /The Archive/).click()
  if (from === 'an arena') {
    await button(page, /Arenas/).click()
    await button(page, new RegExp(laundromat.name)).first().click()
    await button(page, /^Appearances/).click()
  } else await button(page, /Moss/).first().click()
  const opener = from === 'an arena' ? button(page, /^MOON/) : page.getByTitle('View game summary').first()
  await opener.scrollIntoViewIfNeeded()
  await page.evaluate(() => window.scrollBy(0, 60))
  const position = await page.evaluate(() => window.scrollY)
  expect(position).toBeGreaterThan(0)
  await opener.click()
  await expect(outcome(pager(page))).toContainText(outcomes.evolution.title)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  await button(page, /Back/).first().click()
  await expect(opener).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(position)
})

test('Hall of Fame badges leave names readable, and a failed save keeps the induction note', async ({ page }) => {
  const table = createTable(buildResolved('evolution'))
  await table.seat(page, 'p1')
  await goHome(page)
  const fern = { id: 'fern', name: 'The Uncharted Moon', bio: 'Late.', owner_id: 'p0', owner_name: 'Robin', status: 'published', wins: 104, losses: 98,
    tags: [], hall_of_fame: true, inducted_at: '2026-01-04T12:00:00Z', inducted_by: 'Robin', induction_note: 'It simply won.',
    lineage: { rootId: 'f0', parentId: 'f0', generation: 3, bornFrom: { gameCode: 'MOON', roundNumber: 1, opponentName: 'Nova' } } }
  const session = { id: 'p1', username: 'Morgan', is_super_host: true }
  await page.route('**/rest/v1/combatants?**', route => route.fulfill({ json: route.request().url().includes('id=eq.') ? fern : [fern] }))
  await page.route('**/rest/v1/users?**', route => route.fulfill({ json: [session] }))
  await page.route('**/rpc/eights_session', route => route.fulfill({ json: session }))
  await page.route('**/rpc/eights_superhost_combatant_action', route => route.fulfill({ status: 400, json: { message: 'no' } }))
  await page.reload()
  const width = page.viewportSize().width
  await page.setViewportSize({ width: 320, height: 640 })
  await button(page, /The Archive/).click()
  const name = page.getByText(fern.name, { exact: true })
  await expect(name).toBeVisible()
  expect(await page.evaluate(layoutIssues)).toEqual([])
  // A squeezed name breaks after every letter or two.
  expect((await name.boundingBox()).height).toBeLessThan(60)
  await page.setViewportSize({ width, height: 640 })
  await name.click()
  await button(page, 'Edit note').click()
  await page.getByPlaceholder(/Induction note/).fill('It argued best.')
  await button(page, 'Save note').click()
  await expect(page.getByRole('alert')).toContainText('Could not save the Hall of Fame change')
  await expect(page.getByPlaceholder(/Induction note/)).toHaveValue('It argued best.')
})

for (const [kind, tab] of [['combatant'], ['arena', /Arenas/], ['group', /Groups/]]) {
  test(`a failed Super Host tag save on ${kind === 'arena' ? 'an' : 'a'} ${kind} keeps the tags and can be retried`, async ({ page }) => {
    const table = createTable(buildResolved('evolution'))
    await table.seat(page, 'p1')
    await goHome(page)
    const record = { id: 'fern', name: 'The Uncharted Moon', owner_id: 'p0', owner_name: 'Robin', status: 'published', tags: [] }
    const session = { id: 'p1', username: 'Morgan', is_super_host: true }
    let failing = true, saves = 0
    const save = route => { saves++; return route.fulfill(failing ? { status: 400, json: { message: 'no' } } : { json: {} }) }
    for (const name of ['combatants', 'arenas', 'groups']) await page.route(`**/rest/v1/${name}?**`, route =>
      route.request().method() === 'PATCH' ? save(route) : route.fulfill({ json: route.request().url().includes('id=eq.') ? record : [record] }))
    await page.route('**/rest/v1/users?**', route => route.fulfill({ json: [session] }))
    await page.route('**/rpc/eights_session', route => route.fulfill({ json: session }))
    for (const name of ['combatant_action', 'arena_metadata']) await page.route('**/rpc/eights_superhost_' + name, save)
    await page.reload()
    await button(page, /The Archive/).click()
    if (tab) await button(page, tab).click()
    await page.getByText(record.name, { exact: true }).first().click()
    await button(page, 'Edit').first().click()
    await page.getByPlaceholder(/tag/i).last().fill('cosmic')
    await page.keyboard.press('Enter')
    const saveChanges = page.getByRole('button', { name: 'Save', exact: true })
    await saveChanges.click()
    await expect.poll(() => saves).toBe(1)
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(saveChanges).toBeEnabled()
    await expect(button(page, 'Remove tag cosmic')).toBeVisible()
    failing = false
    await saveChanges.click()
    await expect(saveChanges).toHaveCount(0)
    await expect(page.getByText('cosmic', { exact: true }).first()).toBeVisible()
    expect(saves).toBe(2)
    if (kind !== 'arena') return
    failing = true
    await button(page, 'Edit').last().click()
    await page.getByRole('checkbox').first().check()
    await saveChanges.click()
    await expect.poll(() => saves).toBe(3)
    await expect(saveChanges).toBeEnabled()
    await expect(page.getByRole('checkbox').first()).toBeChecked()
    await button(page, 'Dismiss').click()
    failing = false
    await saveChanges.click()
    await expect(saveChanges).toHaveCount(0)
  })
}

test('a failed group membership save keeps the choices and can be retried', async ({ page }) => {
  const table = createTable(buildResolved('evolution'))
  await table.seat(page, 'p1')
  await goHome(page)
  const moon = { id: 'fern', name: 'The Uncharted Moon', owner_id: 'p0', owner_name: 'Robin', status: 'published', tags: [] }
  const session = { id: 'p1', username: 'Morgan', is_super_host: true }
  let failing = true
  await page.route('**/rest/v1/combatants?**', route => route.fulfill({ json: route.request().url().includes('id=eq.') ? moon : [moon] }))
  await page.route('**/rest/v1/groups?**', route => route.fulfill({ json: ['Sky things', 'Old friends'].map((name, i) =>
    ({ id: ['sky', 'old'][i], name, owner_name: 'Robin', tags: [] })) }))
  // The memberships load once. Any later read fails.
  let reads = 0
  await page.route('**/rest/v1/combatant_groups?**', route => {
    if (!route.request().url().includes('combatant_id=eq.')) return route.fulfill({ json: [] })
    return route.fulfill(reads++ ? { status: 400, json: { message: 'no' } } : { json: [{ group_id: 'old' }] })
  })
  await page.route('**/rest/v1/users?**', route => route.fulfill({ json: [session] }))
  await page.route('**/rpc/eights_session', route => route.fulfill({ json: session }))
  let sent
  await page.route('**/rpc/eights_replace_combatant_groups', route => {
    sent = route.request().postDataJSON().p_group_ids
    return route.fulfill(failing ? { status: 400, json: { message: 'no' } } : { json: null })
  })
  await page.reload()
  await button(page, /The Archive/).click()
  await page.getByText(moon.name, { exact: true }).first().click()
  await button(page, 'Manage').click()
  const membership = page.getByRole('checkbox', { name: 'Sky things' })
  await membership.check()
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await save.click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(membership).toBeChecked()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await button(page, 'Manage').click()
  await expect(membership).not.toBeChecked()
  const existing = page.getByRole('checkbox', { name: 'Old friends' })
  await expect(existing).toBeChecked()
  await membership.check()
  failing = false
  await save.click()
  await expect(membership).toHaveCount(0)
  expect(sent.sort()).toEqual(['old', 'sky'])
  // Cancel now returns to what was just saved.
  await button(page, 'Manage').click()
  await existing.uncheck()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await button(page, 'Manage').click()
  await expect(existing).toBeChecked()
  await expect(membership).toBeChecked()
})
