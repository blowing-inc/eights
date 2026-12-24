import { randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'
import { api, button, capture, findCastForm, ok, pick, test, text } from './live-fixtures.js'
import { bracketTable, career } from './bracket-live.js'

const region = (page, name) => page.getByRole('region', { name })
const winner = (page, name) => button(page, new RegExp('^' + name + ' wins'))

test('a table builds a bracket and crowns a champion', async ({ table }) => {
  const host = await table.seat({ username: 'Rowan' })
  const guest = await table.seat({ guestName: 'Wren', phone: true })
  const viewer = await table.seat({ guestName: 'Lark' })
  await host.goto('/')
  await button(host, /Create a room/).click()
  await host.getByText('Brackets', { exact: true }).click()
  await host.getByRole('radio', { name: /^4/ }).check()
  await host.getByRole('switch', { name: 'Arena evolution' }).click()
  await capture(host, 'New bracket')
  await button(host, 'Create room').click()
  await expect(host.getByRole('heading', { name: /^Room [A-Z0-9]{4}$/ })).toBeVisible()
  const code = (await host.getByRole('heading', { name: /^Room / }).innerText()).slice(-4)
  const bracket = bracketTable(table, code)
  await bracket.enter(guest)
  await bracket.enter(viewer, true)
  await expect(host.getByRole('heading', { name: 'Players (2)' })).toBeVisible({ timeout: 15_000 })
  // A draft never starts from a lobby that has changed since the host last saw it.
  await expect(button(host, '1 watching')).toBeVisible({ timeout: 15_000 })
  await button(host, 'Start Draft').click()

  // Everyone gets two combatants and one arena.
  const names = new Map([[host, ['Teapot', 'Sun', 'Library']], [guest, ['Moon', 'Duck', 'Car Park']]])
  async function write(page, slot, name) {
    const form = region(page, slot)
    await form.getByLabel(slot + ' name').fill(name)
    await form.getByRole('button', { name: 'Submit', exact: true }).click()
    await expect(form.getByText('Submitted', { exact: true })).toBeVisible()
  }
  await write(host, 'Combatant 1', 'Teapot')
  await write(host, 'Combatant 2', 'Sun')
  await write(host, 'Arena 1', 'Library')
  await expect(text(guest, 'Teapot')).toHaveCount(0)
  await write(guest, 'Combatant 1', 'Moon')
  await write(guest, 'Arena 1', 'Car Park')

  // Unfinished words stay with whoever wrote them when an assignment is passed off.
  await region(guest, 'Combatant 2').getByLabel('Combatant 2 name').fill('Private idea')
  await expect(region(guest, 'Combatant 2').getByText('Saved privately ✓')).toBeVisible()
  await region(guest, 'Combatant 2').getByRole('button', { name: 'Pass off' }).click()
  await button(guest, 'Put it on the Block').click()
  await button(host, 'Take on a combatant').click({ timeout: 15_000 })
  // Find the new assignment by its editable form rather than its display number.
  const claimed = host.getByRole('region', { name: /^Combatant / }).filter({ has: button(host, 'Pass off') })
  await expect(claimed.getByRole('textbox', { name: /^Combatant .* name$/ })).toHaveValue('')
  await claimed.getByRole('textbox', { name: /^Combatant .* name$/ }).fill('Duck')
  await button(claimed, 'Submit').click()
  await expect(host.getByRole('region', { name: /^Combatant / }).filter({ hasText: 'Duck' }).getByText('Submitted', { exact: true })).toBeVisible()
  await capture(guest, 'Draft on a phone')

  await button(host, /Review the field/).click()
  await button(host, 'Veto Moon').click()
  await host.getByLabel('Reason (optional)').fill('Too close to the Sun')
  await button(host, 'Ask Wren for another').click()
  await expect(guest.getByText(/Too close to the Sun/)).toBeVisible({ timeout: 15_000 })
  await write(guest, 'Combatant 1', 'Goose')
  // The host can also hand a slot to the whole table, whether it is approved or still blank.
  await button(host, 'Approve Goose').click({ timeout: 15_000 })
  await button(host, 'Veto Goose').click()
  await button(host, 'Put the slot on the Block').click()
  await button(guest, 'Take on a combatant').click({ timeout: 15_000 })
  await button(host, 'Put on the Block: Wren’s combatant').click({ timeout: 15_000 })
  await expect(region(guest, 'Combatant 1')).toHaveCount(0, { timeout: 15_000 })
  await button(guest, 'Take on a combatant').click({ timeout: 15_000 })
  await write(guest, 'Combatant 1', 'Heron')
  // Approving everything covers only what the host can already see.
  await expect(button(host, 'Approve Heron')).toBeVisible({ timeout: 15_000 })
  await button(host, /Approve all/).click()
  await capture(host, 'Host review')
  await button(host, 'Shuffle the bracket').click()

  // The ceremony moves together. One person can look away without changing anything.
  await expect(guest.getByRole('heading', { name: 'Meet the field' })).toBeVisible({ timeout: 15_000 })
  await button(guest, 'Skip for me').click()
  await expect(guest.getByText(/sitting out the introductions/)).toBeVisible()
  await expect(viewer.getByRole('heading', { name: 'Meet the field' })).toBeVisible()
  await button(host, /Show the other/).click()
  await button(host, 'On to the arenas').click()
  await button(host, 'Next arena').click()
  await button(host, 'Reveal the bracket').click()
  for (const page of [guest, viewer]) await expect(page.getByRole('heading', { name: 'The bracket' })).toBeVisible({ timeout: 15_000 })
  await capture(viewer, 'Opening bracket')
  await button(host, 'Start Semifinal 1').click()

  // Round one: everyone votes, the guest writes the evolution and the arena changes.
  await expect(host.getByRole('heading', { name: /^Semifinal 1 ·/ })).toBeVisible()
  const first = (await bracket.row()).rounds[0]
  const [a, b] = first.combatants.map(c => c.name)
  await pick(guest, a).click({ timeout: 15_000 })
  await pick(host, a).click()
  await expect(host.getByText('2 of 2 picked')).toBeVisible({ timeout: 15_000 })
  await button(guest, 'View Bracket').click()
  await capture(guest, 'Bracket on a phone')
  await guest.goBack()
  await expect(pick(guest, a)).toHaveAccessibleName('Your pick: ' + a)
  await winner(host, a).click()
  await button(host, 'Evolve ' + a + '…').click()
  await host.getByLabel('Or ask').selectOption({ label: await host.getByLabel('Or ask').locator('option').filter({ hasText: 'Wren' }).innerText() })
  await button(host, 'Ask them').click()
  await guest.getByLabel('New name').fill(a + ' the Second', { timeout: 15_000 })
  await guest.reload()
  await expect(guest.getByLabel('New name')).toHaveValue(a + ' the Second', { timeout: 15_000 })
  await button(guest, 'Confirm evolution').click()
  await expect(host.getByText(a + ' beat ' + b + ' and became ' + a + ' the Second.')).toBeVisible({ timeout: 15_000 })
  await button(host, /^Evolve .*…$/).click()
  await button(host, 'I’ll write it').click()
  await host.getByLabel('New name').fill('Flooded ' + first.arena.name)
  await button(host, 'Confirm arena evolution').click()
  await expect.poll(async () => (await bracket.row()).rounds[0].arenaEvolution?.toName).toBe('Flooded ' + first.arena.name)

  // Round two is a merge, with nobody out of the running.
  await button(host, 'Start Semifinal 2').click()
  await button(host, 'Draw and merge…').click()
  await region(host, 'Merge them').getByRole('button').first().click()
  await button(host, 'I’ll write it').click()
  await host.getByLabel('Name', { exact: true }).fill('The Committee')
  await button(host, 'Confirm merge').click()

  await button(host, 'Start Final').click()
  await expect(text(viewer, 'The Committee')).toBeVisible({ timeout: 15_000 })
  await capture(viewer, 'Final as a spectator')
  await winner(host, 'The Committee').click()
  await button(host, 'Keep them as they are').click()

  await expect(host.getByRole('heading', { name: 'Championship review' })).toBeVisible()
  await button(host, 'Open the vote for Most memorable combatant').click()
  for (const page of [host, guest]) {
    const ballot = page.getByRole('group', { name: 'Most memorable combatant ballot' })
    await ballot.getByRole('button', { name: 'The Committee' }).click({ timeout: 15_000 })
    await ballot.getByRole('button', { name: 'Lock in' }).click()
  }
  const champion = (await bracket.row()).championship.champions[0]
  expect(await career(champion.id)).toMatchObject({ wins: 0, status: 'stashed' })
  await capture(host, 'Championship review')
  await button(host, 'Publish championship').click({ timeout: 15_000 })
  await host.getByRole('button', { name: 'Publish', exact: true }).click()
  await expect(host.getByRole('heading', { name: 'Bracket ' + code })).toBeVisible()
  await expect.poll(() => career(champion.id)).toMatchObject({ wins: 1, status: 'published' })
  await capture(guest, 'Champion on a phone')

  // The story is readable by a stranger and its ancestors hold no title.
  const stranger = await table.seat()
  await stranger.goto('/?room=' + code)
  await expect(stranger.getByRole('region', { name: 'Champion', exact: true })).toContainText('The Committee')
  await stranger.getByRole('button', { name: 'Back', exact: true }).click()
  await button(stranger, /The Archive/).click()
  await button(stranger, 'All forms').click()
  await findCastForm(stranger, 'The Committee')
  await stranger.getByRole('button').filter({ hasText: 'The Committee' }).first().click()
  await expect(region(stranger, 'Career')).toContainText('Champion')
  await capture(stranger, 'Career in The Cast')
  await button(host, 'Next Game').click()
  await expect(host.getByRole('radio', { name: /^4/ })).toBeChecked()
  await expect(host.getByRole('switch', { name: 'Arena evolution' })).toBeChecked()
  expect(names.size).toBe(2)
})

test('Submit all recovers after an accepted reply is lost during disconnect', async ({ table }) => {
  const host = await table.seat({ username: 'Raven' })
  const maker = await table.seat({ username: 'Osprey', phone: true })
  const bracket = bracketTable(table, 'DROP')
  await bracket.create([host, maker], { fieldSize: 4, arenaCount: 2 })
  await bracket.act(host, 'start_draft')
  await bracket.enter(maker)
  const names = ['Lost Lantern', 'Lost Compass', 'Lost Harbor']
  for (const [i, label] of ['Combatant 1', 'Combatant 2', 'Arena 1'].entries()) {
    const form = region(maker, label)
    await form.getByLabel(label + ' name').fill(names[i])
    await expect(form.getByText('Saved privately ✓')).toBeVisible()
  }

  let submissions = 0
  let lost = false
  await maker.route('**/rest/v1/rpc/eights_bracket_act', async route => {
    const body = route.request().postDataJSON()
    if (body.p_action !== 'submit_slot' || ++submissions !== 2) return route.continue()
    const response = await route.fetch()
    expect(response.ok()).toBeTruthy()
    lost = true
    await maker.context().setOffline(true)
    await route.abort('internetdisconnected')
  })
  await button(maker, 'Submit all').click()
  await expect.poll(() => lost).toBe(true)
  await expect(maker.getByRole('alert').first()).toContainText('Could not confirm')
  const interrupted = (await bracket.view(maker)).draft.mine
  expect(interrupted.filter(s => s.status === 'submitted')).toHaveLength(2)
  expect(interrupted.filter(s => s.status === 'open')).toHaveLength(1)
  await maker.context().setOffline(false)
  await maker.unrouteAll({ behavior: 'wait' })
  await maker.reload()
  await expect(region(maker, 'Arena 1').getByLabel('Arena 1 name')).toHaveValue(names[2])
  await button(maker, 'Submit all').click()
  await expect(maker.getByText('Your assignments are done')).toBeVisible()
  const mine = (await bracket.view(maker)).draft.mine
  expect(mine.map(s => s.entry.name).sort()).toEqual([...names].sort())
  expect(new Set(mine.map(s => s.entry.id)).size).toBe(3)
  for (const slot of mine) {
    const catalog = slot.kind === 'arena' ? 'arenas' : 'combatants'
    const owned = await ok(api.from(catalog).select('id,owner_id,status').eq('id', slot.entry.id).single().setHeader('x-eights-session', table.actor(maker).token))
    expect(owned).toMatchObject({ owner_id: table.actor(maker).id, status: 'stashed' })
    expect(JSON.stringify(await bracket.view(null))).not.toContain(slot.entry.name)
  }
  expect(JSON.stringify(await bracket.view(host))).toContain(names[0])
  for (const slot of mine) {
    const catalog = slot.kind === 'arena' ? 'arenas' : 'combatants'
    expect(await ok(api.from(catalog).select('id').eq('id', slot.entry.id))).toEqual([])
  }

  // Continue the same interrupted draft to publication. The host goes offline during
  // the first live round while the other session records a pick.
  await bracket.fill([host])
  await bracket.act(host, 'approve_all')
  await bracket.act(host, 'begin_opening')
  await bracket.act(host, 'skip_opening')
  await bracket.enter(host)
  const first = await bracket.startNext(host)
  await host.context().setOffline(true)
  await bracket.act(maker, 'pick', { roundId: first.id, voteNumber: first.voteNumber, combatantId: first.combatants[0].id })
  await host.context().setOffline(false)
  await host.reload()
  await expect(host.getByRole('heading', { name: /^Semifinal 1 ·/ })).toBeVisible()
  const resumed = (await bracket.view(host)).rounds.find(r => r.id === first.id)
  expect(resumed.combatants.map(c => c.id)).toEqual(first.combatants.map(c => c.id))
  expect(resumed.arena.id).toBe(first.arena.id)
  expect((await bracket.view(maker)).you.pick).toBe(first.combatants[0].id)

  const expected = new Map()
  const record = async round => {
    const [winner, loser] = round.combatants
    for (const c of [winner, loser]) if (!expected.has(c.id)) expected.set(c.id, { wins: 0, losses: 0, draws: 0 })
    expected.get(winner.id).wins++
    expected.get(loser.id).losses++
    await bracket.act(host, 'resolve', { roundId: round.id, winnerId: winner.id })
    return { id: round.id, winner: winner.id, loser: loser.id, arena: round.arena.id }
  }
  const history = [await record(first)]
  history.push(await record(await bracket.startNext(host)))
  history.push(await record(await bracket.startNext(host)))
  const review = await bracket.view(host)
  const champion = history[2].winner
  expect(review.championship.champions[0].id).toBe(champion)
  for (const id of expected.keys()) expect(await career(id)).toMatchObject({ wins: 0, losses: 0, draws: 0, status: 'stashed' })
  await bracket.act(host, 'publish')
  const published = await bracket.view(null)
  expect(published.endedReason).toBe('published')
  expect(published.championship.champions[0].id).toBe(champion)
  for (const result of history) {
    const round = published.rounds.find(r => r.id === result.id)
    expect(round.winner.id).toBe(result.winner)
    expect(round.combatants.map(c => c.id)).toEqual([result.winner, result.loser])
    expect(round.arena.id).toBe(result.arena)
  }
  for (const [id, counts] of expected) expect(await career(id)).toMatchObject({ ...counts, status: 'published' })
  for (const slot of mine.filter(s => s.kind === 'combatant')) {
    const row = await ok(api.from('combatants').select('owner_id').eq('id', slot.entry.id).single())
    expect(row.owner_id).toBe(table.actor(maker).id)
  }
})

test('an absent bracket host returns after a helper resolves a round', async ({ table }) => {
  const host = await table.seat({ username: 'Kite' })
  const helper = await table.seat({ username: 'Tern', superHost: true, phone: true })
  const bracket = bracketTable(table, 'AWAY')
  await bracket.create([host, helper], { fieldSize: 4, arenaCount: 2 })
  await bracket.toPlay(host, [host, helper])
  const round = await bracket.startNext(host)
  await bracket.enter(host)
  await bracket.enter(helper)
  const heartbeat = await host.waitForResponse('**/rest/v1/rpc/eights_room_heartbeat', { timeout: 16_000 })
  expect(heartbeat.ok()).toBeTruthy()
  const left = Date.now()
  await host.goto('about:blank')
  const claim = button(helper, 'Assist absent host')
  await expect(claim).toBeVisible({ timeout: 85_000 })
  expect(Date.now() - left).toBeGreaterThanOrEqual(50_000)
  await claim.click()
  await expect(helper.getByText(/temporarily acting for/)).toBeVisible()
  await bracket.act(helper, 'resolve', { roundId: round.id, winnerId: round.combatants[0].id })
  await bracket.enter(host)
  await expect(helper.getByText(/temporarily acting for/)).toHaveCount(0, { timeout: 16_000 })
  expect(await bracket.refused(helper, 'advance')).toBe('not_allowed')
  const restored = (await bracket.view(host)).rounds.find(r => r.id === round.id)
  expect(restored.winner.id).toBe(round.combatants[0].id)
  expect(restored.arena.id).toBe(round.arena.id)
  expect((await bracket.view(host)).host).toBe(table.actor(host).id)
})

test('nothing hidden can be read by a player, a spectator or an outsider', async ({ table }) => {
  const host = await table.seat({ username: 'Quinn' })
  const guest = await table.seat({ guestName: 'Finch' })
  const viewer = await table.seat({ guestName: 'Swift' })
  const bracket = bracketTable(table, 'HUSH')
  await bracket.create([host, guest], { fieldSize: 4, arenaCount: 2, revealField: 'meet', hideArenaPool: true, anonymousCombatants: true, blindVoting: true })
  await bracket.act(host, 'start_draft')
  await bracket.act(viewer, 'spectate', { name: 'Swift' })
  const made = await bracket.fill([host, guest], (kind, i) => 'Hush ' + kind + ' ' + i)
  await bracket.act(host, 'approve_all')
  await bracket.act(host, 'begin_opening')

  const fighters = made.filter(m => m.kind === 'combatant')
  // Everything one person can reach: their view, the public row and every catalog table.
  async function reach(page) {
    const token = page && table.actor(page).token
    const read = async (name, columns = '*') => {
      const request = api.from(name).select(columns)
      const { data } = await (token ? request.setHeader('x-eights-session', token) : request)
      return data || []
    }
    return JSON.stringify([await bracket.view(page), await bracket.row(), ...await Promise.all(['combatants', 'arenas', 'combatant_portraits', 'combatant_groups', 'awards', 'votes'].map(n => read(n)))])
  }
  for (const [page, who] of [[guest, 'player'], [viewer, 'spectator'], [null, 'outsider']]) {
    const seen = await reach(page)
    for (const entry of made) if (entry.page !== page) expect(seen, who + ' before play').not.toContain(entry.name)
  }

  const live = await bracket.startNext(host)
  const shown = live.combatants.map(c => c.name)
  for (const page of [viewer, null]) {
    const seen = await reach(page)
    for (const entry of fighters) expect(seen.includes(entry.name)).toBe(shown.includes(entry.name))
    expect(await bracket.view(page)).toMatchObject({ settings: { anonymousCombatants: true } })
  }
  // A fighter on the table has no maker yet, anywhere.
  const onShow = (await bracket.view(viewer)).rounds.find(r => r.id === live.id)
  for (const c of onShow.combatants) for (const key of ['ownerId', 'ownerName', 'submittedBy', 'submittedByName', 'isExisting']) expect(c).not.toHaveProperty(key)

  await bracket.act(guest, 'pick', { roundId: live.id, voteNumber: live.voteNumber, combatantId: live.combatants[0].id })
  const voting = (await bracket.view(viewer)).rounds.find(r => r.id === live.id)
  expect(voting.pickedCount).toBe(1)
  expect(JSON.stringify(voting)).not.toContain(table.actor(guest).id)
  expect((await bracket.view(guest)).you.pick).toBe(live.combatants[0].id)

  // The host's review is for the host alone, and only the host drives the ceremony.
  expect((await bracket.view(guest)).draft?.review).toBeUndefined()
  expect(await bracket.refused(guest, 'resolve', { roundId: live.id, winnerId: live.combatants[0].id })).toBe('not_allowed')
  const { rounds } = await bracket.act(host, 'resolve', { roundId: live.id, winnerId: live.combatants[0].id })
  const done = rounds.find(r => r.id === live.id)
  expect(done.combatants[1].ownerName).toBeTruthy()
  expect(done.combatants[0].ownerName).toBeUndefined()

  // A late joiner restores exactly what the table has seen.
  await bracket.enter(guest)
  await expect(guest.getByText(/Semifinal 1/).first()).toBeVisible()
  await button(guest, 'View Bracket').click()
  await expect(guest.getByText('Hidden until they meet').first()).toBeVisible()
  await capture(guest, 'Hidden opponents')
})

test('a correction repairs only what depended on it', async ({ table }) => {
  const host = await table.seat({ username: 'Marlow' })
  const guest = await table.seat({ guestName: 'Pip' })
  const bracket = bracketTable(table, 'GREG')
  await bracket.create([host, guest], { fieldSize: 8, arenaCount: 1, arenaEvolutionEnabled: true })
  await bracket.toPlay(host, [host, guest])
  const played = []
  for (let i = 0; i < 4; i++) played.push(await bracket.playNext(host))
  const q1 = await bracket.playNext(host)
  expect(q1.combatants[0].id).toBe(played[0].winner.id)

  // The other semifinal waits on a writer when the mistake is noticed.
  const s2 = await bracket.startNext(host)
  await bracket.act(guest, 'pick', { roundId: s2.id, voteNumber: s2.voteNumber, combatantId: s2.combatants[0].id })
  await bracket.act(host, 'request_evolution', { roundId: s2.id, winnerId: s2.combatants[0].id, writerId: table.actor(guest).id })
  expect((await bracket.view(guest)).you.writing).toHaveLength(1)

  await bracket.enter(host)
  await button(host, 'Correct an earlier round').click()
  await button(host, 'Correct Quarterfinal 1').click()
  await host.getByRole('radio', { name: new RegExp(played[0].combatants[1].name + ' won') }).check()
  await button(host, 'See what changes').click()
  await expect(region(host, 'Rounds to repair')).toContainText('Semifinal 1')
  await capture(host, 'Correction preview')
  const before = await bracket.row()
  await button(host, 'Correct and revise').click()
  await expect.poll(async () => (await bracket.view(host)).repair?.path).toBe('revise')
  const after = await bracket.view(host)
  expect(after.rounds.find(r => r.id === s2.id).combatants).toEqual(before.rounds.find(r => r.id === s2.id).combatants)
  const repaired = after.rounds.find(r => r.id === q1.id)
  expect(repaired).toMatchObject({ status: 'affected', superseded: [{ winner: { id: q1.winner.id } }] })
  expect(repaired.picks || {}).toEqual({})
  expect(repaired.arena.name).toBe(q1.arena.name)
  expect(await bracket.refused(guest, 'pick', { roundId: q1.id, voteNumber: q1.voteNumber, combatantId: q1.winner.id })).toMatch(/stale/)
  await bracket.act(host, 'revise_round', { roundId: q1.id, winnerId: repaired.combatants[1].id })
  expect((await bracket.view(host)).repair).toBeNull()

  // The same mistake again, replayed by the table this time.
  const change = { winnerId: played[0].winner.id }
  const look = await ok(api.rpc('eights_bracket_preview', { p_room_id: 'GREG', p_payload: { roundId: played[0].id, change } }).setHeader('x-eights-session', table.actor(host).token))
  await bracket.act(host, 'apply_correction', { roundId: played[0].id, change, previewToken: look.previewToken, path: 'replay' })
  expect(await bracket.refused(host, 'apply_correction', { roundId: played[0].id, change, previewToken: look.previewToken, path: 'replay' })).toBe('stale')
  const again = await bracket.startNext(host)
  expect(again.id).toBe(q1.id)
  expect(again.voteNumber).toBeGreaterThan(q1.voteNumber)
  await bracket.act(host, 'resolve', { roundId: again.id, winnerId: again.combatants[0].id })

  // The request outlived both corrections, and can still be taken back.
  const open = (await bracket.view(host)).rounds.find(r => r.id === s2.id)
  if (open.evolutionPending) await bracket.act(host, 'take_back', { roundId: s2.id, kind: 'evolution' })
  await bracket.startNext(host).catch(() => {})
  await bracket.act(host, 'resolve', { roundId: s2.id, winnerId: s2.combatants[0].id })

  // Publishing credits the story as corrected, once, even when asked twice.
  await bracket.playNext(host, () => ({ draw: true }))
  const final = await bracket.view(host)
  expect(final.championship.champions).toHaveLength(2)
  expect(final.championship.runnerUp).toBeNull()
  const requestId = randomUUID()
  await bracket.act(host, 'publish', {}, { requestId })
  await bracket.act(host, 'publish', {}, { requestId })
  expect(await career(played[0].winner.id)).toMatchObject({ wins: 2, losses: 0, draws: 1 })
  expect(await career(played[0].combatants[1].id)).toMatchObject({ wins: 0, losses: 1 })
  expect(await bracket.refused(host, 'undo_last')).toBe('stale')
})

test('a Playlist supplies the pool and an early end can be picked up again', async ({ table }) => {
  const host = await table.seat({ username: 'Sable' })
  const guest = await table.seat({ guestName: 'Jay', phone: true })
  const bracket = bracketTable(table, 'DECK')
  const owner = table.actor(host)
  const signed = request => request.setHeader('x-eights-session', owner.token)
  const playlistId = randomUUID()
  const arenas = ['Pier', 'Attic', 'Moonbase'].map((name, i) => ({ id: 'deck-arena-' + i, name, owner_id: owner.id, owner_name: owner.name, status: 'published' }))
  await ok(signed(api.from('arenas').insert(arenas)))
  await ok(signed(api.from('arena_playlists').insert({ id: playlistId, name: 'Small places', owner_id: owner.id, owner_name: owner.name, status: 'stashed' })))
  await ok(signed(api.from('arena_playlist_slots').insert(arenas.map((a, i) => ({ playlist_id: playlistId, arena_id: a.id, position: i })))))

  const pool = { fieldSize: 4, arenaCount: 5, arenaSource: 'playlist', playlistId, playlistName: 'Small places' }
  await bracket.create([host, guest], pool)
  await bracket.enter(guest)
  await bracket.enter(host)
  await button(host, 'Start Draft').click()
  await expect(host.getByRole('alert')).toContainText('Choose Change in Settings')
  expect((await bracket.row()).phase).toBe('lobby')
  await button(host, 'Change', { exact: true }).click()
  await button(host, 'Players add 2').click()
  await button(host, 'Save settings').click()
  await button(host, 'Start Draft').click()
  await expect(host.getByRole('heading', { name: 'The Fight Card' })).toBeVisible()
  const mine = [...(await bracket.view(host)).draft.mine, ...(await bracket.view(guest)).draft.mine]
  expect(mine.filter(s => s.kind === 'arena')).toHaveLength(2)

  await bracket.fill([host, guest])
  await bracket.act(host, 'approve_all')
  await bracket.act(host, 'begin_opening')
  await bracket.act(host, 'skip_opening')
  const first = await bracket.playNext(host)
  await bracket.act(host, 'end_early')
  expect(await career(first.winner.id)).toMatchObject({ wins: 0 })
  await expect(guest.getByRole('region', { name: 'Ended early' })).toBeVisible({ timeout: 15_000 })

  // The host finds it in The Chronicles and goes back to the table.
  await button(host, 'Home').click()
  await button(host, /The Chronicles/).click()
  await button(host, /DECK/).click()
  await button(host, 'Return to the table').click()
  await button(host, 'Reopen this bracket').click()
  await button(host, 'Reopen it').click()
  await expect(button(host, 'Start Semifinal 2')).toBeVisible()
  const reopened = await bracket.row()
  expect(reopened.rounds[0].winner.id).toBe(first.winner.id)
  expect(reopened.rounds[0].arena.name).toBe(first.arena.name)
  await host.reload()
  await expect(button(host, 'Start Semifinal 2')).toBeVisible()
})

test('work from an unfinished bracket is in its maker’s Stash', async ({ table }) => {
  const host = await table.seat({ username: 'Merle' })
  const maker = await table.seat({ username: 'Corvid' })
  const names = { combatant: 'Unfinished Heron', arena: 'Unfinished Pier' }
  const bracket = bracketTable(table, 'HALF')
  await bracket.create([host, maker], { fieldSize: 4, arenaCount: 2 })
  await bracket.act(host, 'start_draft')
  const entered = {}
  for (const kind of ['combatant', 'arena']) {
    const { slotId } = (await bracket.view(maker)).draft.mine.find(s => s.kind === kind)
    const { draft } = await bracket.act(maker, 'submit_slot', { slotId, work: { name: names[kind], bio: 'Never got to fight', houseRules: '', sourceId: null } })
    entered[kind] = draft.mine.find(s => s.slotId === slotId).entry.id
  }
  await bracket.act(host, 'end_early')

  await maker.goto('/')
  await button(maker, /Workshop/).click()
  await expect(text(maker, names.combatant)).toBeVisible()
  await button(maker, /^Arenas/).click()
  await expect(text(maker, names.arena)).toBeVisible()

  // Both can be chosen in another draft, as the same creations.
  const again = bracketTable(table, 'NEXT')
  await again.create([host, maker], { fieldSize: 4, arenaCount: 2 })
  await again.act(host, 'start_draft')
  await again.enter(maker)
  for (const kind of ['combatant', 'arena']) {
    const label = (kind === 'arena' ? 'Arena' : 'Combatant') + ' 1'
    const form = region(maker, label)
    await form.getByLabel(label + ' name').click()
    await expect(form.getByText(/Your stash/)).toBeVisible()
    await form.getByText(names[kind], { exact: true }).click()
    await form.getByRole('button', { name: 'Submit', exact: true }).click()
    await expect(form.getByText('Submitted', { exact: true })).toBeVisible()
  }
  const { mine } = (await again.view(maker)).draft
  for (const kind of ['combatant', 'arena']) expect(mine.some(s => s.entry?.id === entered[kind])).toBe(true)
  // What was just entered is no longer offered for the next slot.
  await region(maker, 'Combatant 2').getByLabel('Combatant 2 name').click()
  await expect(region(maker, 'Combatant 2').getByText(names.combatant, { exact: true })).toHaveCount(0)
})

test('a bio rewritten in the final leaves the semifinal as it was fought', async ({ table }) => {
  const host = await table.seat({ username: 'Teal' })
  const maker = await table.seat({ username: 'Plover' })
  const viewer = await table.seat({ guestName: 'Dunlin' })
  const bracket = bracketTable(table, 'WORD')
  await bracket.create([host, maker], { fieldSize: 4, arenaCount: 1 })
  await bracket.toPlay(host, [host, maker])
  // Someone the maker wrote reaches the final.
  const mine = table.actor(maker).id
  const ours = round => ({ winnerId: (round.combatants.find(c => c.ownerId === mine) || round.combatants[0]).id })
  await bracket.playNext(host, ours)
  await bracket.playNext(host, ours)
  const final = await bracket.startNext(host)
  const { id, name, bio } = final.combatants.find(c => c.ownerId === mine)
  for (const page of [maker, viewer]) await bracket.enter(page, page === viewer)
  await maker.getByRole('button', { name: 'More about ' + name, exact: true }).click()
  await button(maker, 'Edit ' + name).click()
  await maker.getByRole('dialog').getByLabel('Bio').fill('Changed by the semifinal')
  await button(maker, 'Save bio').click()
  await expect(text(maker, 'Changed by the semifinal')).toBeVisible()
  await viewer.getByRole('button', { name: 'More about ' + name, exact: true }).click()
  await expect(text(viewer, 'Changed by the semifinal')).toBeVisible({ timeout: 15_000 })
  await maker.reload()
  const { rounds } = await bracket.view(viewer)
  const semifinal = rounds.find(r => r.number < 3 && r.combatants.some(c => c.id === id))
  expect(semifinal.combatants.find(c => c.id === id).bio).toBe(bio)
  expect((await ok(api.from('combatants').select('bio').eq('id', id).single())).bio).toBe('Changed by the semifinal')
  await button(viewer, 'View Bracket').click()
  await viewer.getByRole('region', { name: 'Bracket' }).getByRole('button', { name: new RegExp('^Semifinal ' + semifinal.number) }).click()
  await viewer.getByRole('dialog', { name: 'Semifinal ' + semifinal.number }).getByRole('button', { name: 'More about ' + name, exact: true }).click()
  await expect(viewer.getByRole('dialog', { name: 'Semifinal ' + semifinal.number })).toContainText(bio)
})
