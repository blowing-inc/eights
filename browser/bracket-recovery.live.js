import { expect } from '@playwright/test'
import { bracketTable, career } from './bracket-live.js'
import { api, button, ok, test, text } from './live-fixtures.js'

// People drop out, swap devices, sign in and change their minds. Each story ends with the
// published record, checked against what the story did.
const region = (page, name) => page.getByRole('region', { name, exact: true })
const fighters = made => made.filter(m => m.kind === 'combatant')
const named = prefix => (kind, i) => prefix + ' ' + kind + ' ' + i
const publish = async host => {
  await button(host, 'Publish championship').click()
  await host.getByRole('dialog').getByRole('button', { name: 'Publish', exact: true }).click()
  await expect(host.getByRole('heading', { name: /^Bracket [A-Z]{4}$/ })).toBeVisible()
}

// What the host does before and after dropping out, and what a helper must never do meanwhile.
const absences = {
  lobby: {
    forbidden: 'start_draft', control: 'Start Draft',
    async after({ host, helper, bracket, made }) {
      await button(host, 'Start Draft').click()
      await expect(host.getByRole('heading', { name: 'The Fight Card' })).toBeVisible()
      made.push(...await bracket.fill([host, helper], named('Lobby')))
    },
  },
  draft: {
    forbidden: 'approve_all', control: /^Review the field/,
    async before({ host, helper, bracket, made }) {
      made.push(...await bracket.fill([helper], named('Draft helper')))
      const form = region(host, 'Combatant 1')
      await form.getByLabel('Combatant 1 name').fill('Half Written Hare')
      await expect(form.getByText('Saved privately ✓')).toBeVisible()
    },
    async after({ host, bracket, made }) {
      const form = region(host, 'Combatant 1')
      await expect(form.getByLabel('Combatant 1 name')).toHaveValue('Half Written Hare')
      await form.getByRole('button', { name: 'Submit', exact: true }).click()
      await expect(form.getByText('Submitted', { exact: true })).toBeVisible()
      made.push({ kind: 'combatant', name: 'Half Written Hare', page: host }, ...await bracket.fill([host], named('Draft host')))
    },
  },
  opening: {
    forbidden: 'skip_opening', control: 'Next combatant',
    async before({ host }) {
      await button(host, 'Next combatant').click()
      await expect(host.getByText('Combatant 2 of 4')).toBeVisible()
    },
    async after({ host, helper }) {
      await expect(host.getByText('Combatant 2 of 4')).toBeVisible()
      await button(host, 'Next combatant').click()
      await expect(helper.getByText('Combatant 3 of 4')).toBeVisible({ timeout: 16_000 })
      await button(host, 'Skip the opening for everyone').click()
      await button(host, 'Skip for everyone').click()
      await expect(button(host, 'Start Semifinal 1')).toBeVisible()
    },
  },
  review: {
    forbidden: 'publish', control: 'Publish championship',
    async before({ host, helper }) {
      await button(host, 'Open the vote for Most memorable combatant').click()
      const ballot = helper.getByRole('group', { name: 'Most memorable combatant ballot' })
      await ballot.getByRole('button', { name: /^Review/ }).first().click()
      await ballot.getByRole('button', { name: 'Lock in' }).click()
      await expect(ballot.getByText(/^You nominated/)).toBeVisible()
      await expect(host.getByText('1 of 2 locked in')).toBeVisible({ timeout: 16_000 })
    },
    async after({ host }) {
      const ballot = host.getByRole('group', { name: 'Most memorable combatant ballot' })
      await expect(ballot.getByText('1 of 2 locked in')).toBeVisible()
      await ballot.getByRole('button', { name: 'Abstain' }).click()
      await expect(ballot).toHaveCount(0)
    },
  },
}

async function hostDropsOut(table, phase) {
  const { before, after, forbidden, control } = absences[phase]
  const host = await table.seat({ username: 'Host' + phase })
  const helper = await table.seat({ username: 'Help' + phase, superHost: true, phone: true })
  const bracket = bracketTable(table, phase.slice(0, 4).toUpperCase())
  const made = [], results = []
  const story = { host, helper, bracket, made }
  await bracket.create([host, helper], { fieldSize: 4, arenaCount: 2 })
  if (phase !== 'lobby') await bracket.act(host, 'start_draft')
  if (phase === 'opening' || phase === 'review') {
    made.push(...await bracket.fill([host, helper], named(phase === 'review' ? 'Review' : 'Opening')))
    await bracket.act(host, 'approve_all')
    await bracket.act(host, 'begin_opening')
  }
  if (phase === 'review') {
    await bracket.act(host, 'skip_opening')
    results.push(...await bracket.playOut(host))
  }
  await bracket.enter(host)
  await bracket.enter(helper)
  await before?.(story)
  expect((await host.waitForResponse('**/rest/v1/rpc/eights_room_heartbeat', { timeout: 16_000 })).ok()).toBeTruthy()

  // The connection goes, not the page. The host sees the same screen when it comes back.
  const kept = async () => {
    const { phase, draft, opening, rounds, championship, settings, players } = await bracket.view(host)
    return { phase, draft, opening, rounds, championship, settings, players }
  }
  const left = await kept()
  const at = Date.now()
  await host.context().setOffline(true)
  await expect(button(helper, 'Assist absent host')).toBeVisible({ timeout: 90_000 })
  expect(Date.now() - at).toBeGreaterThanOrEqual(50_000)
  await button(helper, 'Assist absent host').click()
  await expect(helper.getByText(/temporarily acting for/)).toBeVisible()
  await expect(button(helper, control)).toHaveCount(0)
  expect(await bracket.refused(helper, forbidden)).toBe('not_allowed')

  await host.context().setOffline(false)
  await expect(helper.getByText(/temporarily acting for/)).toHaveCount(0, { timeout: 25_000 })
  expect(await kept()).toEqual(left)
  await after(story)
  if (phase === 'lobby' || phase === 'draft') {
    await bracket.act(host, 'approve_all')
    await bracket.act(host, 'begin_opening')
    await bracket.act(host, 'skip_opening')
  }
  results.push(...await bracket.playOut(host))
  await publish(host)
  await bracket.expectPublished(results, fighters(made), results.at(-1).winner)
  if (phase === 'review') {
    const [award] = (await bracket.view(null)).championship.awards
    const { result } = await ok(api.from('awards').select('result').eq('id', award.awardId).single())
    expect(result.map(r => r.name)).toEqual([expect.stringMatching(/^Review combatant/)])
  }
}

// Every absence has to last a real minute, so the four tables wait together.
test('a host who drops out of the lobby, draft, opening or an award vote returns to the same table', async ({ table }) => {
  await Promise.all(Object.keys(absences).map(phase => hostDropsOut(table, phase)))
})

test('the host role changes hands both ways while someone is still writing', async ({ table }) => {
  const host = await table.seat({ username: 'Lapwing' })
  const next = await table.seat({ username: 'Godwit' })
  const writer = await table.seat({ guestName: 'Siskin', phone: true })
  const bracket = bracketTable(table, 'PASS')
  await bracket.create([host, next, writer], { fieldSize: 4, arenaCount: 2 })
  const made = await bracket.toPlay(host, [host, next, writer])
  const [round, results] = [await bracket.startNext(host), []]
  const [winner, loser] = round.combatants
  for (const page of [host, next, writer]) {
    page.on('dialog', dialog => dialog.accept())
    await bracket.enter(page)
  }
  async function transfer(from, to) {
    await button(from, 'Transfer game host').click()
    await from.getByLabel('New game host').selectOption(table.actor(to).id)
    await button(from, 'Transfer').last().click()
    await expect(button(to, 'Take it back')).toBeVisible({ timeout: 16_000 })
    await expect(button(from, 'Take it back')).toHaveCount(0)
  }

  await button(host, winner.name + ' wins').click()
  await button(host, 'Evolve ' + winner.name + '…').click()
  await host.getByLabel('Or ask').selectOption(table.actor(writer).id)
  await button(host, 'Ask them').click()
  await writer.getByLabel('New name').fill('Handed Over')
  await transfer(host, next)
  for (const action of ['take_back', 'publish']) expect(await bracket.refused(host, action, { roundId: round.id, kind: 'evolution' })).toBe('not_allowed')
  // The words were started under one host and arrive under another.
  await expect(writer.getByLabel('New name')).toHaveValue('Handed Over')
  await button(writer, 'Confirm evolution').click()
  await expect(button(next, 'Start Semifinal 2')).toBeVisible({ timeout: 16_000 })
  results.push({ id: round.id, winner: winner.id, loser: loser.id, arena: round.arena.id })

  // This time it is the new host who hands over, and the request is taken back.
  const second = await bracket.startNext(next)
  await bracket.act(next, 'request_merge', { roundId: second.id, primaryId: second.combatants[0].id, writerId: table.actor(writer).id })
  await writer.getByLabel('Name', { exact: true }).fill('Never Merged')
  await transfer(next, host)
  await button(host, 'Take it back').click()
  await expect(writer.getByLabel('Name', { exact: true })).toHaveCount(0, { timeout: 16_000 })
  expect(await bracket.refused(writer, 'write_merge', { roundId: second.id, name: 'Never Merged' })).toBe('not_allowed')
  await bracket.act(host, 'resolve', { roundId: second.id, winnerId: second.combatants[0].id })
  results.push({ id: second.id, winner: second.combatants[0].id, loser: second.combatants[1].id, arena: second.arena.id })

  results.push(...await bracket.playOut(host))
  await publish(host)
  await bracket.expectPublished(results, fighters(made), results.at(-1).winner)
  const { evolution } = (await bracket.view(null)).rounds.find(r => r.id === round.id)
  expect(evolution).toMatchObject({ toName: 'Handed Over', authorName: 'Siskin' })
  const [parent, form] = await Promise.all([winner.id, evolution.toId].map(id => ok(api.from('combatants').select('owner_id,lineage').eq('id', id).single())))
  expect(form).toMatchObject({ owner_id: parent.owner_id, lineage: { parentId: winner.id, generation: 1 } })
  expect(await ok(api.from('combatants').select('id').eq('name', 'Never Merged'))).toEqual([])
})

test('two devices rewrite one combatant at once and neither loses words unseen', async ({ table }) => {
  const host = await table.seat({ username: 'Brambling' })
  const maker = await table.seat({ username: 'Nuthatch' })
  const phone = await table.seat({ as: maker, phone: true })
  const bracket = bracketTable(table, 'TWIN')
  await bracket.create([host, maker], { fieldSize: 4, arenaCount: 2 })
  const made = await bracket.toPlay(host, [host, maker])
  const mine = table.actor(maker).id
  const results = []
  let round = await bracket.startNext(host)
  if (!round.combatants.some(c => c.ownerId === mine)) {
    const [winner, loser] = round.combatants
    await bracket.act(host, 'resolve', { roundId: round.id, winnerId: winner.id })
    results.push({ id: round.id, winner: winner.id, loser: loser.id, arena: round.arena.id })
    round = await bracket.startNext(host)
  }
  const { id, name, bio } = round.combatants.find(c => c.ownerId === mine)
  const editor = page => page.getByRole('dialog').getByLabel('Bio')
  for (const page of [maker, phone]) {
    page.on('dialog', dialog => dialog.accept())
    await bracket.enter(page)
    await page.getByRole('button', { name: 'More about ' + name, exact: true }).click()
    await button(page, 'Edit ' + name).click()
    await expect(editor(page)).toHaveValue(bio)
  }
  await editor(maker).fill('Written at the table')
  await editor(phone).fill('Written on the phone')

  // The phone sends first and arrives second.
  let arrive
  const held = new Promise(resolve => { arrive = resolve })
  let isSent = false
  await phone.route('**/rest/v1/rpc/eights_bracket_act', async route => {
    if (route.request().postDataJSON().p_action !== 'edit_bio') return route.continue()
    isSent = true
    await held
    await route.continue()
  })
  await button(phone, 'Save bio').click()
  await expect.poll(() => isSent).toBe(true)
  await button(maker, 'Save bio').click()
  await expect(text(maker, 'Written at the table')).toBeVisible()
  const refusal = phone.waitForResponse('**/rest/v1/rpc/eights_bracket_act')
  arrive()
  expect(await (await refusal).json()).toMatchObject({ details: 'stale' })
  await expect(phone.getByRole('dialog').getByRole('status')).toContainText('Copy your words')
  await expect(editor(phone)).toHaveValue('Written on the phone')
  const saved = () => ok(api.from('combatants').select('bio,bio_history,owner_id').eq('id', id).single().setHeader('x-eights-session', table.actor(maker).token))
  expect((await saved()).bio).toBe('Written at the table')

  // Opened again, it starts from the other device's words.
  await phone.unrouteAll({ behavior: 'wait' })
  await phone.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await button(phone, 'Edit ' + name).click()
  await expect(editor(phone)).toHaveValue('Written at the table')
  await editor(phone).fill('Settled on the phone')
  await button(phone, 'Save bio').click()
  await expect(text(maker, 'Settled on the phone')).toBeVisible({ timeout: 16_000 })

  const winner = round.combatants.find(c => c.id === id), loser = round.combatants.find(c => c.id !== id)
  await bracket.act(host, 'resolve', { roundId: round.id, winnerId: id })
  results.push({ id: round.id, winner: winner.id, loser: loser.id, arena: round.arena.id }, ...await bracket.playOut(host))
  await bracket.act(host, 'publish')
  await bracket.expectPublished(results, fighters(made), results.at(-1).winner)
  const row = await saved()
  expect(row).toMatchObject({ bio: 'Settled on the phone', owner_id: mine })
  expect(row.bio_history.map(h => h.bio)).toEqual([bio, 'Written at the table'])
  const told = (await bracket.view(null)).rounds.find(r => r.id === round.id).combatants.find(c => c.id === id)
  expect(told.bio).toBe('Settled on the phone')
})

async function signIn(page, username, heading) {
  await button(page, /guest\)/).click()
  await button(page, 'Log in / Register').click()
  await page.getByLabel('Username').fill(username)
  await button(page, /Continue/).click()
  await expect(page.getByRole('heading', { name: heading })).toBeVisible()
  await page.keyboard.type('12345')
}

test('guests sign in halfway through a bracket and keep their work, vote and credit', async ({ table }) => {
  const host = await table.seat({ username: 'Brant' })
  const newcomer = await table.seat({ guestName: 'Curlew', phone: true })
  const returning = await table.seat({ guestName: 'Knot', phone: true })
  const account = await table.seat({ username: 'Dotterel' }) // The returning guest's own account.
  const bracket = bracketTable(table, 'JOIN')
  await bracket.create([host, newcomer, returning], { fieldSize: 4, arenaCount: 2 })
  await bracket.act(host, 'start_draft')

  // One registers with an assignment half written.
  await bracket.enter(newcomer)
  const title = (await bracket.view(newcomer)).draft.mine.some(s => s.kind === 'combatant') ? 'Combatant 1' : 'Arena 1'
  await region(newcomer, title).getByLabel(title + ' name').fill('Before The Account')
  await expect(region(newcomer, title).getByText('Saved privately ✓')).toBeVisible()
  await signIn(newcomer, 'CurlewKept', 'Choose a PIN')
  await expect(button(newcomer, /CurlewKept/)).toBeVisible({ timeout: 16_000 })
  await expect(region(newcomer, title).getByLabel(title + ' name')).toHaveValue('Before The Account')
  await newcomer.reload()
  await region(newcomer, title).getByRole('button', { name: 'Submit', exact: true }).click()
  await expect(region(newcomer, title).getByText('Submitted', { exact: true })).toBeVisible()
  const made = [{ kind: title === 'Arena 1' ? 'arena' : 'combatant', name: 'Before The Account', page: newcomer }]
  for (const page of [host, newcomer, returning]) made.push(...await bracket.fill([page], named('Join ' + table.actor(page).name)))
  await bracket.act(host, 'approve_all')
  await bracket.act(host, 'begin_opening')
  await bracket.act(host, 'skip_opening')

  // The other signs in to an existing account with a vote cast and a form to write.
  const round = await bracket.startNext(host)
  const [winner, loser] = round.combatants
  await bracket.act(returning, 'pick', { roundId: round.id, voteNumber: round.voteNumber, combatantId: winner.id })
  await bracket.act(host, 'request_evolution', { roundId: round.id, winnerId: winner.id, writerId: table.actor(returning).id })
  await bracket.enter(returning)
  await expect(returning.getByLabel('New name')).toBeVisible()
  await signIn(returning, 'Dotterel', 'Enter your PIN')
  await expect(button(returning, /Dotterel/)).toBeVisible({ timeout: 16_000 })
  await returning.getByLabel('New name').fill('Signed In Shape')
  const linked = await bracket.view(account)
  expect(linked.you).toMatchObject({ role: 'player', pick: winner.id, writing: [{ roundId: round.id, kind: 'evolution' }] })
  expect(JSON.stringify(linked)).not.toContain(table.actor(returning).id)
  await button(returning, 'Confirm evolution').click()
  await expect(returning.getByLabel('New name')).toHaveCount(0)

  const results = [{ id: round.id, winner: winner.id, loser: loser.id, arena: round.arena.id }, ...await bracket.playOut(host)]
  await bracket.act(host, 'publish')
  await bracket.expectPublished(results, fighters(made).map(m => ({ ...m, page: m.page === returning ? account : m.page })), results.at(-1).winner)
  const published = await bracket.view(null)
  expect(published.rounds.find(r => r.id === round.id).evolution).toMatchObject({ toName: 'Signed In Shape', authorId: table.actor(account).id })
  expect(JSON.stringify(published)).not.toContain(table.actor(returning).id)
  expect(await ok(api.from('combatants').select('id').eq('owner_id', table.actor(returning).id))).toEqual([])
})

test('a correction unwinds two generations and a merge, and only the final story is credited', async ({ table }) => {
  const host = await table.seat({ username: 'Avocet' })
  const writer = await table.seat({ username: 'Whimbrel' })
  const bracket = bracketTable(table, 'TREE')
  await bracket.create([host, writer], { fieldSize: 8, arenaCount: 2 })
  const made = await bracket.toPlay(host, [host, writer])
  const results = []
  const won = ({ id, arena, combatants: [winner, loser] }) => results.push({ id, winner: winner.id, loser: loser.id, arena: arena.id })
  const evolve = name => ({ combatants }) => ({ winnerId: combatants[0].id, evolution: { name, bio: name + ' has a story' } })

  const opening = await bracket.playNext(host, evolve('Tree First Form'))
  won(opening)
  for (let i = 0; i < 3; i++) won(await bracket.playNext(host))
  const semifinal = await bracket.startNext(host)
  expect(semifinal.combatants[0].name).toBe('Tree First Form')
  await bracket.act(host, 'request_evolution', { roundId: semifinal.id, winnerId: semifinal.combatants[0].id, writerId: table.actor(writer).id })
  await bracket.act(writer, 'write_evolution', { roundId: semifinal.id, name: 'Tree Second Form', bio: '' })
  const other = await bracket.playNext(host, evolve('Tree Other Side'))
  won(other)
  const merge = name => ({ combatants }) => ({ merge: { primaryId: combatants[0].id, name } })
  const first = await bracket.playNext(host, merge('Tree Knot'))
  expect(first.combatants.map(c => c.name)).toEqual(['Tree Second Form', 'Tree Other Side'])

  await bracket.enter(host)
  await expect(region(host, 'Champion')).toContainText('Tree Knot')
  await button(host, 'Undo the final').click()
  await button(host, 'Undo it').click()
  await expect(host.getByRole('heading', { name: /^Final ·/ })).toBeVisible()
  await button(host, 'Correct an earlier round').click()
  await button(host, 'Correct Quarterfinal 1').click()
  const original = opening.combatants[0]
  await host.getByRole('radio', { name: new RegExp(original.name + ' won without changing') }).check()
  await button(host, 'See what changes').click()
  await expect(region(host, 'Rounds to repair')).toContainText('Semifinal 1')
  await button(host, 'Correct and revise').click()
  await expect.poll(async () => (await bracket.view(host)).repair?.path).toBe('revise')

  const broken = (await bracket.view(host)).rounds.find(r => r.id === semifinal.id)
  expect(broken).toMatchObject({ status: 'affected', superseded: [{ evolution: { toName: 'Tree Second Form', authorName: 'Whimbrel' } }] })
  expect(broken.combatants[0].id).toBe(original.id)
  await bracket.act(host, 'revise_round', { roundId: semifinal.id, winnerId: original.id, evolution: { name: 'Tree Later Form', bio: '' } })
  won(broken)
  const final = await bracket.playNext(host, merge('Tree True Knot'))
  expect(final.id).toBe(first.id)
  expect(final.combatants.map(c => c.name)).toEqual(['Tree Later Form', 'Tree Other Side'])
  results.push({ id: final.id, merged: final.combatants.map(c => c.id), arena: final.arena.id })

  await expect(region(host, 'Champion')).toContainText('Tree True Knot', { timeout: 16_000 })
  await publish(host)
  await bracket.expectPublished(results, fighters(made), final.merge.toId)
  const lineage = async id => (await ok(api.from('combatants').select('lineage').eq('id', id).single())).lineage
  const [later, side] = final.combatants
  expect(await lineage(later.id)).toMatchObject({ rootId: original.id, parentId: original.id, generation: 1 })
  expect(await lineage(final.merge.toId)).toMatchObject({ rootId: original.id, parentId: later.id, generation: 2, coParentIds: [side.id] })
  // Forms that no longer happened stay in the round's own history and earn nothing.
  const gone = ['Tree First Form', 'Tree Second Form', 'Tree Knot']
  expect(await ok(api.from('combatants').select('name').in('name', gone).eq('status', 'published'))).toEqual([])
})

test('a table packs up twice and finishes on new devices', async ({ table }) => {
  const host = await table.seat({ username: 'Grebe' })
  const player = await table.seat({ username: 'Scoter' })
  const bracket = bracketTable(table, 'PACK')
  await bracket.create([host, player], { fieldSize: 4, arenaCount: 2 })
  const made = await bracket.toPlay(host, [host, player])
  const done = await bracket.playNext(host)
  const live = await bracket.startNext(host)
  await bracket.enter(host)
  await bracket.enter(player)
  await button(player, 'Vote for ' + live.combatants[1].name).click()
  await expect(button(player, 'Your pick: ' + live.combatants[1].name)).toBeVisible()
  await bracket.act(host, 'request_evolution', { roundId: live.id, winnerId: live.combatants[1].id, writerId: table.actor(player).id })
  const left = await bracket.row()
  await Promise.all([host.close(), player.close()])

  // Another evening. The host signs in on a phone that has never seen this game.
  const evening = await table.seat({ phone: true })
  await evening.goto('/')
  await button(evening, 'Log in / Register').first().click()
  await evening.getByLabel('Username').fill('Grebe')
  await button(evening, /Continue/).click()
  await expect(evening.getByRole('heading', { name: 'Enter your PIN' })).toBeVisible()
  await evening.keyboard.type('12345')
  await button(evening, /My open lobbies/).click()
  await button(evening, /Rejoin bracket/).click()
  await expect(evening.getByText(/^Scoter is writing what/)).toBeVisible()
  expect((await bracket.row()).rounds).toEqual(left.rounds)
  const again = await table.seat({ as: player, phone: true })
  await again.goto('/')
  await button(again, /My open lobbies/).click()
  await button(again, /Rejoin bracket/).click()
  await expect(button(again, 'Your pick: ' + live.combatants[1].name)).toBeVisible()
  await again.getByLabel('New name').fill('Another Evening')
  await button(again, 'Confirm evolution').click()
  await expect(button(evening, 'Start Final')).toBeVisible({ timeout: 16_000 })
  await button(evening, 'End early').click()
  await button(evening, 'End it here').click()
  await expect(region(evening, 'Ended early')).toBeVisible()
  await Promise.all([evening.close(), again.close()])

  // Nothing was credited, and a third evening picks it up from The Chronicles.
  for (const c of done.combatants) expect(await career(c.id)).toMatchObject({ wins: 0, losses: 0, draws: 0, status: 'stashed' })
  const last = await table.seat({ as: host })
  await last.goto('/')
  await button(last, /The Chronicles/).click()
  await button(last, /PACK/).click()
  await button(last, 'Return to the table').click()
  await button(last, 'Reopen this bracket').click()
  await button(last, 'Reopen it').click()
  await expect(button(last, 'Start Final')).toBeVisible()
  const results = [
    { id: done.id, winner: done.combatants[0].id, loser: done.combatants[1].id, arena: done.arena.id },
    { id: live.id, winner: live.combatants[1].id, loser: live.combatants[0].id, arena: live.arena.id },
    ...await bracket.playOut(host),
  ]
  await publish(last)
  await bracket.expectPublished(results, fighters(made), results.at(-1).winner)
  expect((await bracket.view(null)).rounds.find(r => r.id === live.id).evolution).toMatchObject({ toName: 'Another Evening', authorName: 'Scoter' })
})
