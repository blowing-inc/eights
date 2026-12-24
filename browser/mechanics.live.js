import { expect } from '@playwright/test'
import { api, button, capture, findCastForm, ok, pick, seed, test, text } from './live-fixtures.js'

async function draw(host, exclude, outcome) {
  await button(host, /Declare draw/).click()
  if (exclude) await host.getByRole('button', { name: '✓ ' + exclude, exact: true }).click()
  await button(host, /Next/).click()
  await button(host, outcome).click()
}

async function undo(host) {
  await button(host, /Undo last round/).click()
  await button(host, 'Yes, undo it').click()
}

async function evolve(host, name, variant, { forOwner } = {}) {
  await pick(host, name).click()
  await button(host, /Evolve/).click()
  if (forOwner) await button(host, "I'll write it").click()
  await host.getByPlaceholder(name).fill(variant)
  await button(host, /Confirm evolution/).click()
}

const fighter = id => ok(api.from('combatants').select('id,name,wins,losses,draws,lineage,status').eq('id', id).single())
const room = async code => (await ok(api.from('rooms').select('data').eq('id', code).single())).data

test('partial draw, undo, all advance and a three-parent merge survive publication', async ({ table }) => {
  const host = await table.seat({ username: 'Iris' })
  const pages = [host, await table.seat({ username: 'Arlo' }), await table.seat({ guestName: 'Zoe' })]
  const { read } = await seed(table, 'FUSE', pages, 'voting')
  const original = await read()
  // This fixture starts at voting. Create the same global records as a draft lock.
  for (const page of pages) {
    const { token, id, name } = table.actor(page)
    for (const c of original.combatants[id]) {
      await ok(api.rpc('eights_upsert_own_draft_combatant', {
        p_id: c.id, p_name: c.name, p_bio: '', p_owner_id: id, p_owner_name: name,
      }).setHeader('x-eights-session', token))
    }
  }
  const [a, b, c] = original.rounds[0].combatants
  await draw(host, c.name, /Neither advances|No one advances/)
  await expect(button(host, /Round 2/)).toBeVisible()
  expect((await read()).rounds[0].draw.combatantIds).toEqual([a.id, b.id])
  expect(await fighter(c.id)).toMatchObject({ losses: 1, draws: 0 })
  expect(await fighter(a.id)).toMatchObject({ draws: 1 })
  await undo(host)
  await button(host, /Begin Round 1/).click()
  expect(await fighter(c.id)).toMatchObject({ losses: 0 })
  expect(await fighter(a.id)).toMatchObject({ draws: 0 })
  await draw(host, b.name, /All advance/)
  await button(host, /No merge/).click()
  await button(host, /Round 2/).click()
  const replay = (await read()).rounds[0]
  expect(replay.draw.combatantIds).toEqual([a.id, c.id])
  expect(replay.merge).toBeUndefined()
  expect(await fighter(b.id)).toMatchObject({ losses: 1, draws: 0 })
  expect(await fighter(c.id)).toMatchObject({ wins: 1, losses: 0 })
  await draw(host, null, /All advance/)
  await button(host, /^Merge/).click()
  await button(host, /Iris.*Fox[)]$/).click()
  await button(host, /Next/).click()
  await host.getByPlaceholder('What are they called now?').fill('Three Foxes in a Trenchcoat')
  await button(host, /Confirm merge/).click()
  await button(host, /Round 3/).click()
  const { merge, combatants } = (await read()).rounds[1]
  const ids = combatants.map(f => f.id)
  expect(merge.fromIds).toEqual(ids)
  expect(merge.coOwnerIds).toEqual(combatants.slice(1).map(f => f.ownerId))
  for (const id of ids) expect(await fighter(id)).toMatchObject({ wins: 1 })
  await draw(host, null, /Neither advances|No one advances/)
  await expect(button(host, /Complete game/)).toBeVisible()
  await expect.poll(async () => (await fighter(merge.toId)).status).toBe('published')
  expect((await fighter(merge.toId)).lineage).toMatchObject({
    parentId: ids[0], coParentIds: ids.slice(1), bornFrom: { parentIds: ids, gameCode: 'FUSE' },
  })
  await button(host, /Complete game/).click()
  await expect(button(host, /Create a room/)).toBeVisible()
  await button(host, /The Chronicles/).click()
  await text(host, 'FUSE').click()
  await expect(text(host, 'Room FUSE')).toBeVisible()
  await expect(button(host, /Round 1.*Iris Owl.*Zoe Owl/)).toBeVisible()
  await button(host, /Round 2.*Three Foxes/).click()
  await expect(text(host, 'Iris Fox, Arlo Fox and Zoe Fox merge into Three Foxes in a Trenchcoat')).toBeVisible()
  await capture(host, 'Draw and merge history')
  await host.reload()
  await expect(text(host, 'Room FUSE')).toBeVisible()
  await button(host, /Back/).click()
  await expect(host.getByRole('heading', { name: 'The Chronicles' })).toBeVisible()
  await host.goBack()
  await button(host, /The Archive/).click()
  await button(host, 'All forms').click()
  await findCastForm(host, merge.toName)
})

async function delegateMerge(host, owner) {
  await button(host, /Declare draw/).click()
  await button(host, /All advance/).click()
  await button(host, /^Merge/).click()
  await button(host, new RegExp('^(✓ )?' + owner + ' [(]')).click()
  await button(host, /Next/).click()
  await button(host, 'Let ' + owner + ' write it').click()
}

async function transferTo(host, name) {
  await button(host, 'Transfer game host').click()
  await host.getByLabel('New game host').selectOption({ label: name })
  host.once('dialog', dialog => dialog.accept())
  await host.getByRole('button', { name: 'Transfer', exact: true }).click()
}

test('a player asked to name a merge can write it, or skip it, after becoming the host', async ({ table }) => {
  const seats = [await table.seat({ username: 'Lars' }), await table.seat({ username: 'Mina', phone: true })]
  const { read } = await seed(table, 'PASS', seats, 'voting')
  const [lars, mina] = seats
  await delegateMerge(lars, 'Mina')
  await expect(button(mina, /Confirm merge/)).toBeVisible()
  await transferTo(lars, 'Mina')
  await expect(button(mina, 'Transfer game host')).toBeVisible({ timeout: 15_000 })
  await mina.getByPlaceholder('What are they called now?').fill('Owl Squared')
  await capture(mina, 'New host writes the merge')
  await button(mina, /Confirm merge/).click()
  await button(mina, /Round 2/).click()
  expect((await read()).rounds[0].merge).toMatchObject({ toName: 'Owl Squared', authorId: table.actor(mina).id })

  await expect(button(lars, 'Vote for Lars Fox')).toBeVisible()
  await delegateMerge(mina, 'Lars')
  await expect(button(lars, /Confirm merge/)).toBeVisible()
  await transferTo(mina, 'Lars')
  await expect(button(lars, 'Transfer game host')).toBeVisible({ timeout: 15_000 })
  await button(lars, /Decline/).click()
  await expect(button(lars, /Round 3/)).toBeVisible()
  const skipped = (await read()).rounds[1]
  expect(skipped).toMatchObject({ drawOutcome: 'all_advance' })
  expect(skipped.merge).toBeUndefined()
})

test('declining or writing an evolution leaves the votes as cast, and an undone name can be used again', async ({ table }) => {
  const [host, owner] = [await table.seat({ username: 'Nell' }), await table.seat({ guestName: 'Otto', phone: true })]
  const { read } = await seed(table, 'CAST', [host, owner], 'voting')
  const votes = { [table.actor(host).id]: 'CAST' + table.actor(owner).id + '0', [table.actor(owner).id]: 'CAST' + table.actor(host).id + '0' }
  async function ask() {
    await pick(host, 'Otto Owl').click()
    await pick(owner, 'Nell Owl').click()
    await expect.poll(async () => (await read()).rounds[0].picks).toEqual(votes)
    await button(host, /Evolve/).click()
    await button(host, /Let Otto write/).click()
  }
  await ask()
  await button(owner, 'Decline evolution').click()
  await expect(button(host, /Round 2/)).toBeVisible()
  const declined = (await read()).rounds[0]
  expect(declined.winner.name).toBe('Otto Owl')
  expect(declined.picks).toEqual(votes)
  await undo(host)
  await button(host, /Begin Round 1/).click()
  await ask()
  await owner.getByPlaceholder('Otto Owl').fill('Owl at Law')
  await button(owner, /Confirm evolution/).click()
  await expect(button(host, /Round 2/)).toBeVisible()
  const evolved = (await read()).rounds[0]
  expect(evolved.evolution.toName).toBe('Owl at Law')
  expect(evolved.picks).toEqual(votes)
  await undo(host)
  await button(host, /Begin Round 1/).click()
  await evolve(host, 'Otto Owl', 'Owl at Law', { forOwner: true })
  await expect(button(host, /Round 2/)).toBeVisible()
  const again = (await read()).rounds[0].evolution
  expect(again.toName).toBe('Owl at Law')
  expect(again.toId).not.toBe(evolved.evolution.toId)
  // The undone form is kept, and a name this game still uses stays taken.
  expect((await fighter(evolved.evolution.toId)).status).toBe('stashed')
  await button(host, /Round 2/).click()
  await evolve(host, 'Nell Fox', 'owl at law')
  await expect(host.getByText(/already exists/)).toBeVisible()
})

async function roster(page, names, { champion, trap } = {}) {
  for (const [index, name] of names.entries()) {
    const field = page.getByPlaceholder('Combatant ' + (index + 1))
    if (index === 0 && champion) {
      await field.click()
      await button(page, new RegExp(name)).click()
    } else await field.fill(name)
  }
  if (trap) {
    await button(page, /Set trap/).first().click()
    await button(page, new RegExp(trap)).click()
  }
  await expect(page.getByText(/Draft saved/)).toBeVisible({ timeout: 10_000 })
  await button(page, /Lock in my 3/).click()
}

test('force start, season continuation, heritage trap and second generation evolution', async ({ table }) => {
  const host = await table.seat({ username: 'Cleo' })
  const rival = await table.seat({ username: 'Felix' })
  const idle = await table.seat({ guestName: 'Uma' })
  const { id, name, token } = table.actor(host)
  const owner = { owner_id: id, owner_name: name }
  await ok(api.from('leagues').insert({ ...owner, id: 'LARK', name: 'Larks', season_count: 1 }).setHeader('x-eights-session', token))
  await ok(api.from('seasons').insert({ ...owner, id: 'SNOW', league_id: 'LARK', name: 'Winter', series_count: 1, series_played: 1 }).setHeader('x-eights-session', token))
  const settings = { allowDraws: false, allowMerges: false, blindVoting: true, anonymousCombatants: true }
  const { read } = await seed(table, 'NEST', [host, rival, idle], 'draft', { seasonId: 'SNOW', settings })
  await roster(host, ['Egg', 'Fork', 'Spoon'])
  await expect(text(host, 'Draft submitted!')).toBeVisible()
  await roster(rival, ['Boiler', 'Knife', 'Ladle'])
  await button(host, /Start with 2/).click()
  await button(host, /Begin Round 1/).click()
  await expect(button(host, /Declare draw/)).toHaveCount(0)
  await expect(text(host, 'Votes hidden until everyone picks')).toBeVisible()
  await evolve(host, 'Egg', 'Chick')
  for (const [i, winner] of ['Knife', 'Ladle'].entries()) {
    await button(host, new RegExp('Round ' + (i + 2))).click()
    await pick(host, winner).click()
    await button(host, /Confirm .* as winner/).click()
  }
  await expect(button(host, /Next Game/)).toBeVisible()
  const first = await read()
  const { fromId, toId } = first.rounds[0].evolution
  await expect.poll(async () => (await fighter(toId)).status).toBe('published')
  await button(host, /Next Game/).click()
  await expect(text(host, 'Chick')).toBeVisible()
  const next = (await read()).nextRoomId
  const second = await room(next)
  expect(second).toMatchObject({ seriesIndex: 2, seriesId: 'NEST', seasonId: 'SNOW', seriesOwnerId: id, settings })
  expect(second.prevWinners[id]).toMatchObject([{ id: toId, name: 'Chick' }])
  expect(await ok(api.from('seasons').select('league_id,owner_id').eq('id', second.seasonId).single()))
    .toEqual({ league_id: 'LARK', owner_id: id })
  await rival.goto('/?join=' + next)
  await button(rival, 'Join room').click()
  await roster(host, ['Chick', 'Nest', 'Straw'], { champion: true })
  await expect(text(host, 'Draft submitted!')).toBeVisible()
  await roster(rival, ['Net', 'Knife', 'Ladle'], { trap: 'Chick' })
  await button(host, /Start with 2/).click()
  await button(host, /Begin Round 1/).click()
  await expect(text(host, 'Trap sprung')).toBeVisible()
  await pick(host, 'Chick').click()
  await button(host, /Confirm .* as winner/).click()
  await expect(button(host, /Round 2/)).toBeVisible()
  const rivalId = table.actor(rival).id
  const trapped = (await room(next)).combatants[rivalId]
  expect(trapped[0].trapTriggered).toBe(true)
  expect(trapped.slice(1).map(c => c.id)).toEqual(second.prevWinners[rivalId].map(c => c.id))
  await undo(host)
  await button(host, /Begin Round 1/).click()
  expect((await room(next)).combatants[rivalId][0].trapTriggered).toBeFalsy()
  await evolve(host, 'Chick', 'Rooster')
  await expect(button(host, /Round 2/)).toBeVisible()
  const newest = (await room(next)).rounds[0].evolution
  expect((await fighter(newest.toId)).lineage).toMatchObject({ rootId: fromId, parentId: toId, generation: 2 })
  for (const [i, winner] of ['Nest', 'Straw'].entries()) {
    await button(host, new RegExp('Round ' + (i + 2))).click()
    await pick(host, winner).click()
    await button(host, /Confirm .* as winner/).click()
  }
  await button(host, /Complete game/).click()
  expect((await read()).rounds).toEqual(first.rounds)
  await expect(button(host, /Create a room/)).toBeVisible()
  await button(host, /The Chronicles/).click()
  await button(host, /Seasons/).click()
  await text(host, 'Winter').click()
  await expect(text(host, 'Ended')).toBeVisible()
  await expect(host.getByRole('row').filter({ hasText: 'Cleo' }).first().getByRole('cell'))
    .toHaveText(['Cleo', '4', '0', '2', '2'])
  await capture(host, 'Final season standings after heritage replay')

  // Leagues currently have persistence and ownership rules but no management screen.
  const league = api.from('leagues').update({ seasons_played: 1, status: 'ended' }).eq('id', 'LARK')
    .select('owner_id,seasons_played,status').single().setHeader('x-eights-session', token)
  expect(await ok(league)).toEqual({ owner_id: id, seasons_played: 1, status: 'ended' })
  expect(await ok(api.from('seasons').select('league_id,status').eq('id', 'SNOW').single()))
    .toEqual({ league_id: 'LARK', status: 'ended' })
})

for (const count of [2, 3]) {
  test(count + ' fighters resolve a draw with merges and evolutions disabled', async ({ table }) => {
    const host = await table.seat({ username: 'Drew' + count })
    const seats = [host, await table.seat({ guestName: 'Pine' })]
    if (count === 3) seats.push(await table.seat({ guestName: 'Birch' }))
    const settings = { allowMerges: false, allowEvolutions: false }
    const { read } = await seed(table, 'TIE' + count, seats, 'voting', { settings })
    await pick(host, 'Pine Owl').click()
    await expect(button(host, /Confirm .* as winner/)).toBeVisible()
    await expect(button(host, /Evolve/)).toHaveCount(0)
    if (count === 2) {
      await button(host, /Declare draw/).click()
      await button(host, /Neither advances/).click()
    }
    else await draw(host, null, /All advance/)
    await expect(button(host, /Round 2/)).toBeVisible()
    const game = await read()
    const result = game.rounds[0]
    expect(result.draw.combatantIds).toHaveLength(count)
    expect(result.merge).toBeUndefined()
    for (const roster of Object.values(game.combatants)) {
      expect(roster[0].battles[0].result).toBe(count === 2 ? 'draw' : 'win')
    }
  })
}
