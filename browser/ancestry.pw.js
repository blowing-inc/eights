import { expect, test } from '@playwright/test'
import { buildRoom, card, createTable, laundromat, vote } from './matchup-fixtures.js'
import { buildResolved, evolvedArena } from './results-fixtures.js'

// A new form keeps its place in the family tree for good, and that place comes from its
// parent's record. A record that could not be read must not pass for one with no ancestors.
const button = (page, name) => page.getByRole('button', { name })
const born = { gameCode: 'SUN', roundNumber: 1, opponentName: 'Fog', parentName: 'Pebble' }
const moss = { id: 'f0', name: 'Moss', lineage: { rootId: 'pebble', parentId: 'lichen', generation: 2, bornFrom: born } }

// Seats the host and answers reads of one table with `records`, or fails them while `down`.
async function start(page, room, name, records) {
  const table = createTable(room)
  const server = { down: true, variants: [] }
  await table.seat(page, 'p0')
  await table.live(page)
  await page.route(`**/rest/v1/${name}?**`, route => {
    const id = new URL(route.request().url()).searchParams.get('id')?.replace('eq.', '')
    if (!id) return route.fulfill({ json: [] })
    if (server.down) return route.fulfill({ status: 504, json: { message: 'Timed out' } })
    return route.fulfill({ json: records.filter(record => record.id === id) })
  })
  for (const rpc of ['eights_save_room_variant', 'eights_save_arena_variant']) await page.route('**/rpc/' + rpc, route => {
    const { p_data, p_variant } = route.request().postDataJSON()
    server.variants.push(p_variant)
    return route.fulfill({ json: table.update((round, next) => Object.assign(next, p_data))._revision })
  })
  return server
}

// The first try fails and keeps the words. The second finds the parent and saves.
async function submitTwice(page, server, submit, name) {
  await submit.click()
  await expect(page.getByRole('alert').filter({ hasText: 'Could not load' })).toBeVisible()
  await expect(name).not.toHaveAttribute('aria-invalid', 'true')
  expect(server.variants).toEqual([])
  const words = await name.inputValue()
  server.down = false
  await submit.click()
  await expect.poll(() => server.variants.length).toBe(1)
  expect(server.variants[0].name).toBe(words)
  return server.variants[0]
}

test('an evolution waits for its ancestry and keeps the words', async ({ page }) => {
  const server = await start(page, buildRoom(), 'combatants', [moss])
  await vote(card(page, 'Moss')).click()
  await button(page, /Evolve/).click()
  await page.getByLabel('New name').fill('Old Growth')
  const variant = await submitTwice(page, server, button(page, 'Confirm evolution'), page.getByLabel('New name'))
  expect(variant.lineage).toMatchObject({ rootId: 'pebble', parentId: 'f0', generation: 3 })
})

test('a merger waits for the ancestry of every parent', async ({ page }) => {
  const server = await start(page, buildRoom({ count: 2, settings: { allowDraws: true, allowMerges: true } }), 'combatants', [moss, { id: 'f1', name: 'Nova', lineage: null }])
  await button(page, /Declare draw/).click()
  await button(page, 'All advance').click()
  await button(page, /^Merge/).click()
  await button(page, /^Next/).click()
  const name = page.getByLabel('Name', { exact: true })
  await name.fill('The Damp Garden')
  const variant = await submitTwice(page, server, button(page, 'Confirm merge'), name)
  expect(variant.lineage).toMatchObject({ rootId: 'pebble', parentId: 'f0', coParentIds: ['f1'], generation: 3 })
})

test('an arena evolution waits for its ancestry', async ({ page }) => {
  const parent = { ...laundromat, root_id: 'laundry', generation: 2, tags: ['wet'] }
  const server = await start(page, buildResolved('winner', { settings: { arenaEvolutionEnabled: true } }), 'arenas', [parent])
  await button(page, /Evolve arena/).click()
  await page.getByLabel('New name').fill(evolvedArena.name)
  const variant = await submitTwice(page, server, button(page, 'Confirm arena evolution'), page.getByLabel('New name'))
  expect(variant).toMatchObject({ rootId: 'laundry', parentId: laundromat.id, generation: 3, tags: ['wet'] })
})
