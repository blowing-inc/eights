import { test, expect } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  const actor = { id: 'guest-test', username: null }
  // Keep the shuffled home ticker in its original order for snapshots.
  await page.addInitScript(() => { Math.random = () => 0.5 })
  await page.route('**/rest/v1/**', route => {
    const request = route.request()
    const endpoint = new URL(request.url()).pathname.split('/').pop()
    if (endpoint === 'eights_guest_session') return route.fulfill({ json: { ...actor, token: 'mock' } })
    if (endpoint === 'eights_register') actor.username = request.postDataJSON().p_username
    if (['eights_session', 'eights_register'].includes(endpoint)) return route.fulfill({ json: actor })
    return route.fulfill({ json: [] })
  })
  await page.goto('/')
})

async function capture(page, name) {
  await expect(page).toHaveScreenshot(name + '.png')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
}

test('guest Workshop and sign-in preserve browser history', async ({ page }) => {
  const home = page.getByRole('button', { name: /Create a room/ })
  const workshop = page.getByText(/Build your bench/)
  const login = page.getByPlaceholder('Your username')
  const back = page.getByRole('button', { name: /Back/ }).first()
  await expect(home).toBeVisible()
  await expect(page.getByText(/Today's forecast/).first()).toBeAttached()
  await capture(page, 'home')
  await page.getByRole('button', { name: /My Workshop/ }).click()
  await expect(workshop).toBeVisible()
  await capture(page, 'guest-workshop')
  await page.goBack()
  await expect(home).toBeVisible()
  await page.goForward()
  await expect(workshop).toBeVisible()
  await page.getByRole('button', { name: /Log in/ }).click()
  await expect(login).toBeVisible()
  await capture(page, 'sign-in')
  await page.goBack()
  await expect(workshop).toBeVisible()
  await page.goForward()
  await expect(login).toBeVisible()
  await back.click()
  await expect(workshop).toBeVisible()
  await page.reload()
  await expect(workshop).toBeVisible()
  await back.click()
  await expect(home).toBeVisible()
})

test('registration returns to the signed-in Workshop', async ({ page }) => {
  await page.getByRole('button', { name: /My Workshop/ }).click()
  await page.getByRole('button', { name: /Log in/ }).click()
  await page.getByPlaceholder('Your username').fill('Test')
  await page.getByRole('button', { name: /Continue/ }).click()
  for (const name of '12345') await page.getByRole('button', { name, exact: true }).click()
  await expect(page.getByRole('button', { name: 'Combatants' }).first()).toBeVisible()
  await expect(page.getByText(/Create your first combatant above/)).toBeVisible()
  await capture(page, 'workshop')
  await page.getByRole('button', { name: /Back/ }).first().click()
  await expect(page.getByRole('button', { name: /Create a room/ })).toBeVisible()
})
