import { test, expect } from '@playwright/test'
import { inspect, layoutIssues } from './visual-checks.js'
import { motion } from './motion.js'

const button = (page, name) => page.getByRole('button', { name })
const longName = 'The Last Cartographer of the Unreasonably Distant Moon 🌙'
const bio = 'Carries a map that redraws itself each time someone tells a lie. ' +
  'Nobody has seen the original coastline. 🗺️ '.repeat(4)
const players = ['Robin', 'Morgan', 'Sage', 'TheInfiniteStoryteller', 'June', 'Kit', 'August', 'River'].map((name, i) =>
  ({ id: 'p' + i, name, color: '#73509c', isGuest: i > 1 }))
const fighters = [longName, 'Moss', 'Nova ⚡'].map((name, i) => ({
  name, id: 'f' + i, ownerId: players[i].id, ownerName: players[i].name,
  bio: i ? 'A worthy opponent.' : bio, wins: 0, losses: 0, draws: 0, battles: [],
}))
const combatants = Object.fromEntries(fighters.map(c => [c.ownerId, [c]]))
const round = { id: 'r1', number: 1, createdAt: Date.UTC(2025, 1, 1), combatants: fighters, picks: { p0: 'f0', p1: 'f1' },
  chat: [{ playerName: 'Morgan', text: 'The map says otherwise! 🗺️' }], playerReactions: { p1: { f0: 'heart' } } }
const game = { id: 'MOON', code: 'MOON', _revision: 1, host: 'p0', players: players.slice(0, 3),
  spectators: [{ id: 's', name: 'Jules' }], phase: 'voting', currentRound: 1, rounds: [round],
  combatants, settings: { rosterSize: 3 }, createdAt: Date.UTC(2025, 1, 1) }
const resolvedAt = Date.UTC(2025, 1, 2), serverResolvedAt = resolvedAt
const complete = { ...game, phase: 'ended', rounds: [{ ...round, winner: fighters[0], resolvedAt, serverResolvedAt }] }
const character = { ...fighters[0], owner_id: 'p0', owner_name: 'Robin', status: 'published', created_at: '2025-02-01' }

// Fixed drawings. The first fighter changed after the round, the second was first
// drawn after it and the third has no portrait.
const portraits = [['f0', 'before', 15], ['f0', 'after', 60], ['f1', 'first', 60]].map(([combatant_id, name, day]) =>
  ({ id: combatant_id + name, combatant_id, image_path: name + '.png', submitted_at: new Date(Date.UTC(2025, 0, day)).toISOString(), removed_at: null }))
const drawing = { before: '#63c8f2', after: '#e0262b', first: '#9bdc3c' }

// Exercise the actual app and link entry paths with only the transport stubbed.
async function open(page, { room, actor = 'p0', assisting = false, disconnected = false, series = false, drawings = portraits, path } = {}) {
  await page.routeWebSocket('**/realtime/**', () => {})
  await page.route('**/storage/v1/object/public/portraits/*', route => route.fulfill({ contentType: 'image/svg+xml', body:
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" width="512" height="512"><path fill="#fff" d="M0 0h8v8H0z"/><path fill="${
      drawing[route.request().url().match(/(\w+)\.png/)[1]]}" stroke="#000" stroke-width=".3" d="M1 7V3l2-2h2l2 2v4z"/><path d="M2.5 3.5h1v1h-1zm2 0h1v1h-1z"/></svg>` }))
  await page.route('**/rest/v1/**', route => {
    const url = new URL(route.request().url())
    const endpoint = url.pathname.split('/').pop()
    let json = []
    if (endpoint === 'eights_guest_session') json = { id: actor, token: 'fixture' }
    if (endpoint === 'eights_session') json = { id: actor, username: players.find(p => p.id === actor)?.name }
    if (endpoint === 'rooms') json = url.searchParams.has('id') ? [{ data: room }] :
      url.searchParams.has('data') ? [] : [{ data: complete }]
    if (series && endpoint === 'rooms' && !url.searchParams.has('data')) {
      json = ['MOON', 'STAR'].map((id, i) => ({ data: { ...complete, id, code: id, seriesId: 'SKY', seriesIndex: i + 1 } }))
    }
    if (endpoint === 'users') json = players.slice(0, 2).map(p => ({ id: p.id, username: p.name, is_super_host: p.id === 'p1' }))
    if (endpoint === 'combatants') json = url.searchParams.get('id') === 'eq.fern' ? [] : [character]
    if (endpoint === 'combatant_portraits') json = drawings
    if (endpoint === 'combatants' && url.searchParams.get('or')?.includes('rootId')) {
      json.push({ ...character, id: 'f3', name: 'The Uncharted Moon', lineage: {
        rootId: 'f0', parentId: 'f0', generation: 1,
        bornFrom: { gameCode: 'MOON', roundNumber: 1, parentName: longName, opponentName: 'Moss' },
      } })
    }
    if (endpoint === 'awards' && url.searchParams.has('id')) json = { id: 'mvp', result: [fighters[0]] }
    if (endpoint === 'eights_room_heartbeat') {
      if (disconnected) return route.abort()
      json = { revision: 1, host_id: 'p0', acting_host_id: assisting ? 'p1' : null }
    }
    return route.fulfill({ json })
  })
  await page.addInitScript(() => localStorage.setItem('eights_session_token', 'fixture'))
  const watching = room?.spectators.some(s => s.id === actor)
  if (path) return page.goto(path)
  await page.goto(room ? (watching ? '/?spectate=MOON' : '/?join=MOON') : '/')
  if (room) await button(page, 'Join room').click()
}

test('the checker detects broken layouts', async ({ page }) => {
  await page.setContent('<meta name="viewport" content="width=device-width"><button style="width:101vw">Wide</button>' +
    '<button style="position:absolute;left:5px;top:50px;width:20px;overflow:hidden;white-space:nowrap">Truncated</button>' +
    '<input style="position:absolute;left:5px;top:50px">' +
    '<span style="position:absolute;left:10px;top:52px">Hidden label</span>')
  const findings = (await page.evaluate(layoutIssues)).join(' ')
  for (const name of ['Outside viewport', 'Text exceeds box', 'Covered control', 'Overlapping controls', 'Text under control']) expect(findings).toContain(name)
})

test('crowded lobby and invitations', async ({ page }) => {
  await open(page, { room: { ...game, phase: 'lobby', players, rounds: [], currentRound: 0, combatants: {} } })
  await expect(button(page, 'Transfer game host')).toBeVisible()
  await expect(button(page, /Invite a player/)).toBeVisible() // the lobby downloads after the host controls
  await inspect(page, 'Lobby', 'full-table')
  await button(page, /Invite a player/).click()
  await expect(page.getByPlaceholder(/Search by username/)).toBeVisible()
  await inspect(page, 'Lobby', 'invitation', ['Search by username…'])
  await button(page, 'Transfer game host').click()
  await page.getByRole('combobox').selectOption('p3')
  await expect(button(page, /^Transfer$/)).toBeEnabled()
  await inspect(page, 'Lobby', 'transfer')
})

for (const state of ['empty', 'partial', 'submitted']) {
  test('draft · ' + state, async ({ page }) => {
    const drafts = state === 'partial' ? { p0: { names: [longName], bios: [bio] } } : {}
    const roster = state === 'submitted' ? { p0: fighters } : {}
    await open(page, { room: { ...game, phase: 'draft', currentRound: 0, rounds: [], drafts, combatants: roster } })
    await expect(button(page, 'Transfer game host')).toBeVisible()
    if (state === 'submitted') {
      await expect(page.getByText('Draft submitted!')).toBeVisible()
      await expect(button(page, /Lock in my/)).toHaveCount(0)
      await inspect(page, 'Draft', state)
    } else {
      if (state === 'partial') await expect(page.getByText(/Draft restored/)).toBeVisible()
      const bios = page.getByPlaceholder('Bio (optional)')
      await expect(bios).toHaveCount(3)
      for (const field of await bios.all()) await expect(field).toBeEditable()
      await expect(button(page, /Lock in my 3/)).toBeDisabled()
      await expect(page.getByPlaceholder('Combatant 1')).toHaveValue(state === 'partial' ? longName : '')
      await inspect(page, 'Draft', state, ['Combatant 1', 'Combatant 2', 'Combatant 3'])
    }
  })
}

for (const state of ['voting', 'blind', 'assisting', 'disconnected']) {
  test('matchup · ' + state, async ({ page }) => {
    const blind = state === 'blind'
    await open(page, { room: { ...game, settings: { ...game.settings, blindVoting: blind } },
      actor: 'p1', assisting: state === 'assisting', disconnected: state === 'disconnected' })
    await expect(page.getByText(longName, { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: /^❤️ 1 love/ })).toBeVisible()
    await expect(page.getByText('Votes hidden until everyone picks')).toHaveCount(blind ? 1 : 0)
    if (state === 'assisting') {
      await expect(page.getByText(/temporarily acting/)).toBeVisible()
      await expect(button(page, /Confirm .* as winner/)).toBeEnabled()
    } else await expect(button(page, /Confirm .* as winner/)).toHaveCount(0)
    if (state === 'disconnected') await expect(page.getByText(/Checking the host/)).toBeVisible()
    await inspect(page, 'Round', state, ['Add a message…'])
  })
}

const arena = { id: 'a1', name: 'The Laundromat', description: 'Midnight. Every machine is spinning.', houseRules: 'No touching the floor.' }
const context = { seriesIndex: 2, tone: { tags: ['silly'], premise: 'Everyone is slightly damp.' } }
const fourth = { ...fighters[2], id: 'f3', name: 'Wet Sock', bio: '', ownerId: 'p3', ownerName: players[3].name }
const four = { ...game, ...context, players: players.slice(0, 4), combatants: { ...combatants, p3: [fourth] },
  rounds: [{ ...round, arena, combatants: [...fighters, fourth] }] }

test('matchup · host compares open cards', async ({ page }) => {
  await open(page, { room: four })
  await expect(button(page, 'Confirm ' + longName + ' as winner')).toBeVisible()
  await expect(page.locator('.matchup-drawn')).toHaveCount(2)
  for (const name of [longName, 'Wet Sock']) await page.getByRole('button', { name: 'More about ' + name, exact: true }).click()
  await expect(page.getByRole('img', { name: 'Portrait of ' + longName })).toBeVisible()
  await expect(page.getByText('No bio yet.')).toBeVisible()
  await inspect(page, 'Round', 'compare', ['Add a message…'])
})

test('matchup · everyone illustrated', async ({ page }) => {
  const pair = { ...round, arena, combatants: fighters.slice(0, 2) }
  await open(page, { room: { ...game, players: players.slice(0, 2), rounds: [pair] }, actor: 'p1' })
  await expect(page.locator('.matchup-art')).toHaveCount(2)
  await inspect(page, 'Round', 'illustrated', ['Add a message…'])
})

// Three columns on a tablet leave little room for a picture beside a long name.
test('matchup · three illustrated', async ({ page }) => {
  const third = { ...portraits[2], id: 'f2first', combatant_id: 'f2' }
  await open(page, { room: { ...game, rounds: [{ ...round, arena }] }, actor: 'p1', drawings: [...portraits, third] })
  await expect(page.locator('.matchup-art')).toHaveCount(3)
  await inspect(page, 'Round', 'illustrated-three', ['Add a message…'])
})

test('matchup · spectating', async ({ page }) => {
  await open(page, { room: four, actor: 's' })
  await page.getByRole('button', { name: 'More about Nova ⚡', exact: true }).click()
  await expect(button(page, /Vote for|as winner|Declare draw|Edit/)).toHaveCount(0)
  await expect(button(page, /❤️.*for Nova/)).toBeVisible()
  await inspect(page, 'Round', 'spectating')
})

test('end of game and MVP', async ({ page }) => {
  await open(page, { room: { ...complete, phase: 'battle', mvpVote: { awardId: 'mvp' } } })
  await expect(button(page, /Complete game/)).toBeEnabled()
  await expect(page.getByText('MVP', { exact: true })).toBeVisible()
  await inspect(page, 'Round', 'results')
})

test('a spectator reads an evolution in a changed arena', async ({ page }) => {
  const changed = { ...four.rounds[0], resolvedAt, serverResolvedAt, winner: fighters[0],
    evolution: { fromId: 'f0', fromName: longName, toId: 'fern', toName: 'Fern', toBio: 'Finally grew leaves.' },
    arenaEvolution: { variantId: 'a2', variantName: 'The Flooded Laundromat', snapshot: { description: 'The rinse cycle won.', houseRules: 'Bring a snorkel.' } } }
  await open(page, { room: { ...four, phase: 'battle', rounds: [changed] }, actor: 's' })
  const place = page.getByRole('region', { name: 'Arena' })
  await expect(place).toContainText(arena.description)
  await expect(place).toContainText('Bring a snorkel.')
  await expect(page.getByRole('complementary')).toContainText('The map says otherwise!')
  await expect(button(page, /Undo|Reveal|End game|Evolve arena/)).toHaveCount(0)
  await inspect(page, 'Round', 'spectating-result')
})

test('shared game summary', async ({ page }) => {
  const second = { ...complete.rounds[0], id: 'r2', number: 2, winner: null, arena,
    draw: { combatantIds: ['f0', 'f2'] }, drawOutcome: 'no_advance' }
  await open(page, { room: { ...complete, currentRound: 2, rounds: [complete.rounds[0], second] }, path: '/?room=MOON' })
  await expect(page.getByRole('heading', { name: longName + ' wins' })).toBeVisible()
  await button(page, 'Next round').click()
  await expect(page.getByText('No one advances.')).toBeVisible()
  await inspect(page, 'History', 'summary')
})

test('combatant history', async ({ page }) => {
  await open(page)
  await button(page, /The Archive/).click()
  await expect(page.getByText(longName, { exact: true })).toBeVisible()
  await inspect(page, 'History', 'cast')
  await page.getByText(longName, { exact: true }).click()
  await expect(page.getByText('The Uncharted Moon', { exact: true }).first()).toBeVisible()
  await expect(page.getByRole('region', { name: 'Story' })).toBeVisible()
  await inspect(page, 'History', 'lineage')
})

test('series standings', async ({ page }) => {
  await open(page, { series: true })
  await button(page, /The Chronicles/).click()
  await button(page, /Expand/).click()
  await expect(page.getByText('STAR', { exact: true })).toBeVisible()
  await inspect(page, 'History', 'series')
})

test('history and season creation', async ({ page }) => {
  await open(page)
  await button(page, /The Chronicles/).click()
  await expect(page.getByText('MOON', { exact: true })).toBeVisible()
  await inspect(page, 'History', 'chronicles')
  await page.getByText('MOON', { exact: true }).click()
  await expect(button(page, /^Then\. Show/)).toBeVisible()
  await expect(page.getByText('Now', { exact: true })).toBeVisible()
  await inspect(page, 'History', 'chronicles-rounds')
  await button(page, /^Then\. Show/).click()
  await expect(button(page, /^Now\. Show/)).toBeVisible()
  await page.goBack()
  await button(page, /Seasons/).click()
  await button(page, /New season/).first().click()
  await expect(button(page, 'Create season')).toBeDisabled()
  await inspect(page, 'History', 'new-season', ['e.g. Spring 2026', 'Add a player name'])
})

test('Workshop editing and creation', async ({ page }) => {
  await open(page)
  await button(page, /The Workshop/).click()
  await expect(button(page, 'Draw ' + longName)).toBeVisible()
  await inspect(page, 'Workshop', 'workshop')
  await button(page, 'Edit').first().click()
  const fields = ['What is this fighter called?', 'Give them a line. Even one sentence.']
  await expect(page.getByPlaceholder(fields[0])).toHaveValue(longName)
  await inspect(page, 'Workshop', 'edit-fighter', fields)
  await button(page, /Cancel/).first().click()
  await button(page, /New combatant/).click()
  await expect(page.getByPlaceholder(fields[0])).toHaveValue('')
  await inspect(page, 'Workshop', 'new-fighter', fields)
  await button(page, /Cancel/).first().click()
  await button(page, 'Arenas').click()
  await button(page, /New arena/).click()
  await inspect(page, 'Workshop', 'new-arena', ['What is this place called?',
    'The setting, the vibe, what makes this place interesting.', 'Optional rules for fights in this arena. Not enforced by the app.'])
})

test('admin access', async ({ page }) => {
  await open(page)
  await button(page, /Admin/).click()
  await expect(page.getByText(/Enter the admin PIN/)).toBeVisible()
  for (const name of '0123456789') await expect(page.getByRole('button', { name, exact: true })).toBeEnabled()
  await inspect(page, 'Admin', 'pin')
  await page.route('**/functions/v1/verify-admin-pin', route => route.fulfill({ json: { token: btoa(JSON.stringify({ exp: Date.now() + 60000 })) + '.fixture' } }))
  for (const name of '12345') await page.getByRole('button', { name, exact: true }).click()
  await button(page, 'Users').click()
  await expect(page.getByText('Super Hosts', { exact: true })).toBeVisible()
  await expect(button(page, 'Revoke')).toBeVisible()
  await expect(button(page, 'Reset PIN')).toHaveCount(2)
  await expect(page.getByPlaceholder(/Search by username/)).toHaveCount(2)
  await expect(page.getByRole('combobox')).toHaveCount(3)
  await inspect(page, 'Admin', 'users', ['e.g. abc1234'])
})

test('transformed cards preserve opponents and open the new form', async ({ page }) => {
  const first = { ...round, winner: fighters[1], evolution: {
    fromId: 'f1', toId: 'fern', toName: 'Fern', toBio: 'Finally grew leaves.', ownerName: 'Morgan',
  } }
  const second = { ...round, id: 'r2', number: 2, draw: { combatantIds: ['f0', 'f2'] },
    merge: { fromIds: ['f0', 'f2'], toId: 'star', toName: 'The Navigator of the Northern Star' } }
  await open(page, { room: { ...game, phase: 'battle', currentRound: 2, rounds: [first, second] } })
  const merged = page.locator('.matchup-card[data-result=win]')
  await expect(merged).toHaveCount(3)
  await expect(merged.first()).toContainText('The Navigator of the Northern Star')
  await expect(merged.nth(1)).toContainText(fighters[0].name)
  await expect(merged.last()).toContainText(fighters[2].name)
  await expect(button(page, /Merged into The Navigator/)).toHaveCount(2)
  await inspect(page, 'Round', 'merged-forms')
  await button(page, 'Review').click()
  const review = page.getByRole('dialog', { name: 'Game review' })
  await button(review, /Round 1/).click()
  await expect(review.locator('.matchup-card[data-result=win]')).toContainText('Moss')
  await inspect(page, 'Round', 'evolved-form')
  await button(review, /Evolved into Fern/).click()
  const sheet = page.getByRole('dialog', { name: 'Combatant stats' })
  await expect(sheet).toContainText('Fern')
  await expect(sheet).toContainText('Finally grew leaves.')
  await page.goBack()
  await expect(sheet).toHaveCount(0)
  await page.goForward()
  await expect(sheet).toContainText('Finally grew leaves.')
})

test('revealed matchups and battle review', async ({ page }) => {
  const first = { ...round, resolvedAt, serverResolvedAt, winner: fighters[1], arena: { name: 'The Uncharted Moon', houseRules: 'No gravity.' } }
  const second = { ...round, resolvedAt, serverResolvedAt, id: 'r2', number: 2, draw: { combatantIds: ['f0', 'f2'] }, drawOutcome: 'all_advance' }
  const roster = Object.fromEntries(fighters.map(c => [c.ownerId, [c, c, { ...c, id: 'secret' + c.id, name: 'Unrevealed' }]]))
  await open(page, { room: { ...game, combatants: roster, phase: 'battle', currentRound: 2, rounds: [first, second] } })
  await expect(button(page, 'Reveal Round 3')).toBeVisible()
  await expect(page.getByText('Unrevealed')).toHaveCount(0)
  await inspect(page, 'Round', 'resolved')
  await button(page, 'View stats for ' + longName).click()
  await expect(button(page, /Draw portrait/)).toBeVisible()
  await inspect(page, 'Round', 'record')
  await page.route('**/functions/v1/portraits', route => route.fulfill({ status: 403, json: { error: 'not_owner' } }))
  await button(page, /Draw portrait/).click()
  await expect(page.getByRole('heading', { name: 'Drawing unavailable' })).toBeVisible()
  await inspect(page, 'Round', 'drawing-unavailable')
  await button(page, 'Close').last().click()
  await button(page, 'Close stats').click()
  await button(page, 'Review').click()
  const review = page.getByRole('dialog', { name: 'Game review' })
  await review.getByRole('button', { name: /Round 1/ }).click()
  await expect(review.getByText('No gravity.', { exact: false })).toBeVisible()
  await expect(review.getByText('Unrevealed')).toHaveCount(0)
  // The winner stands in front, closed. Opening it opens them all, and each comes forward by name.
  const toggle = c => review.getByRole('button', { name: 'More about ' + c.name, exact: true })
  await expect(toggle(fighters[1])).toHaveAttribute('aria-expanded', 'false')
  await toggle(fighters[1]).click()
  for (const c of [fighters[0], fighters[2], fighters[1]]) {
    await review.getByRole('group', { name: 'Bring to the front' }).getByRole('button', { name: c.name, exact: true }).click()
    await expect(button(review, 'View stats for ' + c.name)).toBeVisible()
  }
  await review.locator('.review-list').evaluate(list => { list.scrollTop = 0 })
  await inspect(page, 'Round', 'review')
})

if (process.env.EIGHTS_A11Y) {
  test('guest entry and room setup', async ({ page }) => {
    await page.route('**/rest/v1/**', route => route.fulfill({
      json: route.request().url().endsWith('eights_guest_session') ? { id: 'guest', token: 'fixture' } : [],
    }))
    await page.goto('/')
    const create = button(page, 'Create a room')
    await expect(create).toBeVisible()
    await inspect(page, 'Entry', 'home')
    await button(page, 'Join a room').click()
    await expect(button(page, 'Join room')).toBeVisible()
    await inspect(page, 'Entry', 'join')
    await page.goBack()
    await create.click()
    await expect(button(page, 'Create room')).toBeVisible()
    await inspect(page, 'Entry', 'create')
    await page.goBack()
    await button(page, /Log in .* Register/).first().click()
    await expect(page.getByLabel('Username')).toBeVisible()
    await inspect(page, 'Entry', 'login')
  })
}

test('join feedback during a slow read, failure and retry', async ({ page }) => {
  await open(page)
  const pending = Promise.withResolvers()
  let reject = true
  await page.route('**/rest/v1/rooms?**', async route => {
    if (new URL(route.request().url()).searchParams.get('data->>phase') !== 'eq.lobby') return route.fallback()
    await pending.promise
    return route.fulfill(reject ? { status: 403, json: {} } : { json: [] })
  })
  await button(page, 'Join a room').click()
  try {
    await expect(page.getByText(/Checking open lobbies/)).toBeVisible()
    await inspect(page, 'Entry', 'lobbies-loading')
  } finally { pending.resolve() }
  const retry = button(page, 'Retry lobbies')
  await expect(retry).toBeVisible()
  await inspect(page, 'Entry', 'lobbies-failed')
  reject = false
  await retry.click()
  await expect(page.getByText(/No open lobbies/)).toBeVisible()
  await inspect(page, 'Entry', 'lobbies-empty')
})

test.describe('with no motion choice', () => {
  test.use({ storageState: motion() })
  test('account menu', async ({ page }) => {
    await open(page, { actor: 'guest' })
    // The menu covers what is behind it, so open it over a page with no controls there.
    await button(page, /The Archive/).click()
    await page.getByText(longName, { exact: true }).click()
    await page.route('**/rest/v1/combatants?**', route => route.fulfill({ json: [] }))
    await page.reload()
    await expect(page.getByText('This entry is unavailable.')).toBeVisible()
    await page.locator('.account-menu > button').click()
    await expect(page.getByRole('radio', { name: 'Full' })).toBeChecked()
    await expect(page.getByText('Following your device')).toBeVisible()
    await inspect(page, 'Entry', 'account-menu')
  })
})
