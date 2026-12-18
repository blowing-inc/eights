import { test, expect } from '@playwright/test'

const button = (page, name) => page.getByRole('button', { name }).first()
const heading = (page, name) => page.getByRole('heading', { name, exact: true }).first()

test.beforeEach(async ({ page }) => {
  await page.route('**/rest/v1/**', route => {
    const url = new URL(route.request().url())
    const endpoint = url.pathname.split('/').pop()
    let json = []
    const headers = {}
    if (endpoint === 'eights_guest_session') json = { id: 'guest', token: 'private-test-token' }
    if (endpoint === 'eights_session') json = { id: 'guest' }
    if (endpoint === 'users') {
      json = [{ id: 'p', username: 'Finch', created_at: '2026-12-01' }]
      headers['content-range'] = '0-0/1'
    }
    if (endpoint === 'combatants') {
      const offset = Number(url.searchParams.get('offset'))
      const total = url.searchParams.has('owner_id') || url.searchParams.has('id') ? 1 : 40
      json = Array.from({ length: Math.min(20, total) }, (_, i) => {
        const id = url.searchParams.get('id')?.slice(3) || String(i + offset + 1)
        return { id, name: 'Sparrow ' + id, owner_name: 'Finch', owner_id: 'p', bio: 'A secret draft.', wins: 2, losses: 0, tags: [] }
      })
      headers['content-range'] = offset + '-' + (offset + json.length - 1) + '/' + total
    }
    return route.fulfill({ json, headers })
  })
  await page.goto('/')
})

test('Archive preserves results across detail, reload, Back and Forward', async ({ page }) => {
  await button(page, /The Archive/).click()
  await button(page, 'All forms').click()
  await button(page, 'Losses').click()
  const query = page.getByPlaceholder(/Search by name/)
  const searched = page.waitForRequest(r => new URL(r.url()).searchParams.get('or')?.includes('Sparrow'))
  await query.fill('Sparrow')
  await searched
  await button(page, /Next/).click()
  const result = button(page, /Sparrow 39/)
  await result.scrollIntoViewIfNeeded()
  const position = await page.evaluate(() => window.scrollY)
  expect(position).toBeGreaterThan(0)
  await result.click()
  await expect(heading(page, 'Sparrow 39')).toBeVisible()
  const state = await page.evaluate(() => JSON.stringify(history.state))
  expect(state).not.toMatch(/secret draft|private-test-token/)
  await page.reload()
  await expect(heading(page, 'Sparrow 39')).toBeVisible()
  const restored = page.waitForRequest(r => {
    const params = new URL(r.url()).searchParams
    return params.get('offset') === '20' && params.get('order') === 'losses.desc' && !params.has('lineage')
  })
  await page.goBack()
  await restored
  await expect(query).toHaveValue('Sparrow')
  await expect(result).toBeInViewport()
  await page.goForward()
  await expect(heading(page, 'Sparrow 39')).toBeVisible()
  await button(page, /Back/).click()
  await expect(result).toBeVisible()
  await button(page, /Back/).click()
  await expect(button(page, /Create a room/)).toBeVisible()
})

test('a fighter opened from Players returns to the profile, then the directory', async ({ page }) => {
  await button(page, /Players/).click()
  const query = page.getByPlaceholder(/Search by username/)
  await query.fill('Fin')
  await button(page, /Finch/).click()
  await expect(heading(page, 'Finch')).toBeVisible()
  await button(page, /Sparrow 1/).click()
  await expect(heading(page, 'Sparrow 1')).toBeVisible()
  await page.goBack()
  await expect(heading(page, 'Finch')).toBeVisible()
  await page.reload()
  await expect(heading(page, 'Finch')).toBeVisible()
  await button(page, /Back/).click()
  await expect(query).toHaveValue('Fin')
})

test('Workshop protects dirty edits through canceled navigation and a failed save', async ({ page }) => {
  await page.route('**/rpc/eights_session', route => route.fulfill({ json: { id: 'p', username: 'Finch' } }))
  await page.route('**/rpc/eights_save_workshop_combatant', route =>
    route.fulfill({ status: 403, json: { message: 'Test refusal' } }), { times: 1 })
  await page.reload()
  await button(page, /My Workshop/).click()
  const add = button(page, /New combatant/)
  await add.click()
  const field = page.getByPlaceholder('What is this fighter called?')
  await field.fill('Stowaway')
  const prompts = []
  page.on('dialog', async dialog => {
    prompts.push(dialog.type())
    await dialog.dismiss()
  })
  await page.goBack()
  await expect.poll(() => prompts.length).toBe(1)
  await expect.poll(() => page.evaluate(() => history.state.eights.page)).toBe('workshop-form')
  await expect(field).toHaveValue('Stowaway')
  await button(page, /Add to stash/).click()
  await expect(page.getByText(/Save failed/)).toBeVisible()
  await button(page, /Cancel/).click()
  await expect.poll(() => prompts.length).toBe(2)
  await expect.poll(() => page.evaluate(() => history.state.eights.page)).toBe('workshop-form')
  await expect(field).toHaveValue('Stowaway')
  await page.evaluate(() => location.reload())
  await expect.poll(() => prompts.at(-1)).toBe('beforeunload')
  await expect(field).toHaveValue('Stowaway')
  await button(page, /Add to stash/).click()
  await expect(add).toBeVisible()
  expect(prompts).toEqual(['confirm', 'confirm', 'beforeunload'])
  await button(page, /Arenas/).click()
  await button(page, /New arena/).click()
  const arena = page.getByPlaceholder('What is this place called?')
  await arena.fill('Mines')
  page.removeAllListeners('dialog')
  const discarded = page.waitForEvent('dialog').then(dialog => dialog.accept())
  await button(page, /Back/).click()
  await discarded
  await expect(button(page, /New arena/)).toBeVisible()
  await page.goForward()
  await expect(arena).toHaveValue('')
  await page.reload()
  await expect(arena).toHaveValue('')
})
