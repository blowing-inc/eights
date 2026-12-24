import { expect, test } from '@playwright/test'
import { createTable } from './matchup-fixtures.js'
import { buildResolved, goHome } from './results-fixtures.js'

// Saving groups replaces the whole set, so an editor must never save a list it
// could not read. A failed read and a combatant with no groups are different.
const button = (page, name) => page.getByRole('button', { name })
const exact = (page, name) => page.getByRole('button', { name, exact: true })
const refuse = { status: 400, json: { message: 'no' } }

async function start(page, groups) {
  const server = { groups, reads: [], failRead: false, failSave: false, holdRead: null, holdSave: null, saved: [] }
  await createTable(buildResolved('evolution')).seat(page, 'p1')
  await goHome(page)
  const moon = { id: 'fern', name: 'The Uncharted Moon', bio: 'Late.', bio_history: [], text_version: 1, owner_id: 'p1', owner_name: 'Morgan',
    source: 'created', status: 'published', wins: 1, losses: 0, draws: 0, tags: [] }
  const session = { id: 'p1', username: 'Morgan', is_super_host: true }
  await page.route('**/rest/v1/combatants?**', route => route.fulfill({ json: /[?&]id=eq\./.test(route.request().url()) ? moon : [moon] }))
  await page.route('**/rest/v1/groups?**', route => route.fulfill({ json: [['sky', 'Sky things'], ['old', 'Old friends']].map(([id, name]) =>
    ({ id, name, owner_id: 'p1', owner_name: 'Morgan', status: 'published', tags: [] })) }))
  await page.route('**/rest/v1/combatant_groups?**', async route => {
    if (!route.request().url().includes('combatant_id=eq.')) return route.fulfill({ json: [] })
    const reply = server.failRead ? refuse : { json: server.groups.map(group_id => ({ group_id })) }
    server.reads.push(reply)
    await server.holdRead
    return route.fulfill(reply)
  })
  for (const name of ['eights_replace_combatant_groups', 'eights_save_workshop_combatant']) await page.route('**/rpc/' + name, async route => {
    const reply = server.failSave ? refuse : { json: null }
    server.saved.push(route.request().postDataJSON().p_group_ids.sort())
    await server.holdSave
    return route.fulfill(reply)
  })
  await page.route('**/rest/v1/users?**', route => route.fulfill({ json: [session] }))
  await page.route('**/rpc/eights_session', route => route.fulfill({ json: session }))
  await page.reload()
  return server
}

function hold(server, key) {
  let release
  server[key] = new Promise(resolve => { release = resolve })
  return () => { server[key] = null; release() }
}

async function manage(page) {
  await button(page, /The Archive/).click()
  await page.getByText('The Uncharted Moon', { exact: true }).first().click()
  await button(page, 'Manage').click()
}
const box = (page, name) => page.getByRole('checkbox', { name })
const sky = page => box(page, 'Sky things'), old = page => box(page, 'Old friends')

test('a Super Host cannot save groups that did not load, and can try again', async ({ page }) => {
  const server = await start(page, ['old'])
  server.failRead = true
  await manage(page)
  await expect(page.getByRole('alert')).toContainText('Could not load')
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await expect(exact(page, 'Save')).toHaveCount(0)
  await exact(page, 'Cancel').click()
  await button(page, 'Manage').click()
  await expect(page.getByRole('alert')).toContainText('Could not load')
  server.failRead = false
  await button(page, 'Try again').click()
  await expect(old(page)).toBeChecked()
  await sky(page).check()
  await exact(page, 'Save').click()
  await expect(sky(page)).toHaveCount(0)
  expect(server.saved).toEqual([['old', 'sky']])
})

test('a combatant with no groups can join its first', { tag: '@once' }, async ({ page }) => {
  const server = await start(page, [])
  await manage(page)
  await expect(old(page)).not.toBeChecked()
  await sky(page).check()
  await exact(page, 'Save').click()
  await expect(sky(page)).toHaveCount(0)
  expect(server.saved).toEqual([['sky']])
})

test('a group save that fails keeps the choices, and Cancel returns to the saved groups', { tag: '@once' }, async ({ page }) => {
  const server = await start(page, ['old'])
  await manage(page)
  await sky(page).check()
  server.failSave = server.failRead = true
  await exact(page, 'Save').click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(sky(page)).toBeChecked()
  await exact(page, 'Cancel').click()
  await button(page, 'Manage').click()
  await expect(sky(page)).not.toBeChecked()
  await expect(old(page)).toBeChecked()
  await sky(page).check()
  server.failSave = false
  await exact(page, 'Save').click()
  await expect(sky(page)).toHaveCount(0)
  expect(server.saved.at(-1)).toEqual(['old', 'sky'])
  await button(page, 'Manage').click()
  await old(page).uncheck()
  await exact(page, 'Cancel').click()
  await button(page, 'Manage').click()
  await expect(old(page)).toBeChecked()
  await expect(sky(page)).toBeChecked()
})

test('Cancel works while groups are still loading or saving', { tag: '@once' }, async ({ page }) => {
  const server = await start(page, ['old'])
  const load = hold(server, 'holdRead')
  await manage(page)
  await expect.poll(() => server.reads.length).toBe(1)
  await exact(page, 'Cancel').click()
  // The abandoned read is older than the next one and must not replace it.
  server.holdRead = null
  server.groups = ['old', 'sky']
  await button(page, 'Manage').click()
  await expect(sky(page)).toBeChecked()
  await old(page).uncheck()
  const late = page.waitForResponse(/combatant_groups\?.*combatant_id=eq/)
  load()
  await late
  await expect(old(page)).not.toBeChecked()
  await expect(sky(page)).toBeChecked()
  const save = hold(server, 'holdSave')
  await exact(page, 'Save').click()
  await expect.poll(() => server.saved.length).toBe(1)
  await expect(sky(page)).toBeDisabled()
  await exact(page, 'Cancel').click()
  const done = page.waitForResponse(/eights_replace_combatant_groups/)
  save()
  await done
  await button(page, 'Manage').click()
  await expect(old(page)).not.toBeChecked()
  await expect(sky(page)).toBeChecked()
})

test('a Workshop edit waits for the groups instead of clearing them', { tag: '@once' }, async ({ page }) => {
  const server = await start(page, ['old'])
  server.failRead = true
  await button(page, /The Workshop/).click()
  await exact(page, 'Edit').click()
  const name = page.getByRole('textbox').first()
  await name.fill('The Charted Moon')
  await expect(page.getByRole('alert')).toContainText('Could not load')
  await expect(exact(page, 'Save')).toBeDisabled()
  server.failRead = false
  await button(page, 'Try again').click()
  await expect(button(page, 'Old friends')).toBeVisible()
  await expect(name).toHaveValue('The Charted Moon')
  await exact(page, 'Save').click()
  await expect.poll(() => server.saved).toEqual([['old']])
})
