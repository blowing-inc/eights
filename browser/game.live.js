import { test, expect } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'

const api = createClient('http://supabase_kong_' + process.env.EIGHTS_STACK + ':8000', process.env.SUPABASE_ANON_KEY)
async function ok(request) {
  const { data, error } = await request
  if (error || data?.error) throw new Error(error?.message || data.error)
  return data
}
const button = (page, name) => page.getByRole('button', { name })
const text = (page, name) => page.getByText(name, { exact: true }).first()
async function capture(page, name) {
  await test.info().attach(name, { body: await page.screenshot({ fullPage: true, animations: 'disabled' }), contentType: 'image/png' })
}

test('three players and a spectator complete a game', async ({ browser, baseURL }) => {
  const pages = []
  async function seat({ username, phone, superHost } = {}) {
    const storageState = { cookies: [], origins: [] }
    if (username) {
      const { token, id } = await ok(api.rpc('eights_guest_session'))
      await ok(api.rpc('eights_register', { p_token: token, p_username: username, p_pin: '12345' }))
      if (superHost) {
        const { token: admin } = await ok(api.functions.invoke('verify-admin-pin', { body: { pin: process.env.EIGHTS_TEST_ADMIN_PIN } }))
        await ok(api.functions.invoke('admin-action', { body: { token: admin, action: 'set-super-host', params: { userId: id, isSuperHost: true } } }))
      }
      storageState.origins.push({ origin: baseURL, localStorage: [{ name: 'eights_session_token', value: token }] })
    }
    const page = await browser.newPage({ baseURL, storageState, ...(phone && {
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark',
    }) })
    pages.push(page)
    page.setDefaultTimeout(12_000)
    return page
  }
  try {
    const host = await seat({ username: 'Robin' })
    const helper = await seat({ username: 'Morgan', phone: true, superHost: true })
    const guest = await seat({ phone: true })
    const viewer = await seat()
    await host.goto('/')
    await button(host, /Create a room/).click()
    for (let i = 0; i < 5; i++) await button(host, '−').click()
    await expect(host).toHaveScreenshot('new-room.png')
    await capture(host, 'Room settings')
    await button(host, 'Create room').click()
    const title = host.getByText(/^Room [A-Z0-9]{4}$/)
    await expect(title).toBeVisible()
    const code = (await title.innerText()).slice(-4)
    const room = async () => (await ok(api.from('rooms').select('data').eq('id', code).single())).data
    async function join(page, name) {
      await page.goto('/?' + (page === viewer ? 'spectate' : 'join') + '=' + code)
      if (name) await page.getByPlaceholder('Enter your name').fill(name)
      await button(page, 'Join room').click()
      if (page === viewer) await button(page, /Watch as spectator/).click()
      await expect(text(page, 'Room ' + code)).toBeVisible()
    }
    await join(helper)
    await join(guest, 'Sage')
    await join(viewer, 'River')
    await expect(text(host, 'Sage')).toBeVisible({ timeout: 16_000 })
    await expect(button(host, 'Transfer game host')).toBeVisible({ timeout: 15_000 })
    await expect(button(host, /👁.*1/)).toBeVisible({ timeout: 15_000 })
    await expect.poll(async () => (await room()).spectators.length).toBe(1)
    await capture(host, 'Lobby')
    await button(host, /Start game/).click()
    const players = [host, helper, guest]
    const rosters = [['Kestrel', 'Flint', 'Luna'], ['Echo', 'Moss', 'Sol'], ['Nova', 'Elm', 'Ash']]
    for (const [i, page] of players.entries()) {
      for (const [j, name] of rosters[i].entries()) await page.getByPlaceholder('Combatant ' + (j + 1)).fill(name)
      await expect(page.getByText(/Draft saved/)).toBeVisible()
      if (page === helper) await capture(page, 'Phone draft')
      await button(page, /Lock in my 3/).click()
      if (page !== guest) await expect(text(page, 'Draft submitted!')).toBeVisible()
    }
    await button(host, /Begin Round 1/).click()
    await expect(text(viewer, 'Kestrel')).toBeVisible({ timeout: 12_000 })
    await button(viewer, /❤/).first().click()
    await expect(button(host, /❤.*1/).first()).toBeVisible()
    await expect(viewer).toHaveScreenshot('spectator.png')
    await Promise.all(players.map((p, i) => text(p, rosters[i][0]).click()))
    await expect.poll(async () => Object.keys((await room()).rounds[0].picks).length).toBe(3)
    await capture(host, 'Votes')
    await button(host, /Evolve/).click()
    await host.getByPlaceholder('Kestrel').fill('Phoenix')
    await expect(host.getByPlaceholder('Kestrel').locator('..')).toHaveScreenshot('evolution.png')
    await capture(host, 'Evolution')
    await button(host, /Confirm evolution/).click()
    await button(host, /Round 2/).click()
    await button(host, /Declare draw/).click()
    await button(host, /Next/).click()
    await button(host, /All advance/).click()
    await button(host, /^Merge/).click()
    await button(host, /Morgan.*Moss/).click()
    await button(host, /Next/).click()
    await button(host, /Let Morgan write/).click()
    await helper.getByPlaceholder('What are they called now?').fill('Wildfire')
    await expect(helper.getByPlaceholder('What are they called now?').locator('..')).toHaveScreenshot('merge.png')
    await capture(helper, 'Delegated merge')
    await button(helper, /Confirm merge/).click()
    await expect(button(host, /Round 3/)).toBeVisible({ timeout: 15_000 })
    const saved = await room()
    expect(saved.rounds[0].evolution.toName).toBe('Phoenix')
    expect(saved.rounds[1].merge).toMatchObject({ toName: 'Wildfire', authorId: saved.players[1].id })
    await host.goto('/')
    const claim = button(helper, 'Assist absent host')
    await expect(claim).toHaveCount(0)
    await expect(claim).toBeVisible({ timeout: 85_000 })
    await claim.click()
    const acting = /Morgan is temporarily acting for Robin/
    await expect(viewer.getByText(acting)).toBeVisible({ timeout: 15_000 })
    await expect(helper.getByText(acting)).toBeVisible()
    await expect(button(helper, /End game early|Transfer game host/)).toHaveCount(0)
    await capture(helper, 'Temporary host')
    await button(helper, /Round 3/).click()
    await expect(text(helper, 'Luna')).toBeVisible()
    await host.goto('/?join=' + code)
    await button(host, 'Join room').click()
    await expect(button(host, 'Transfer game host')).toBeVisible()
    await expect(helper.getByText(acting)).toHaveCount(0, { timeout: 15_000 })
    await expect(button(helper, /Declare draw/)).toHaveCount(0)
    await text(host, 'Luna').click()
    await button(host, /Confirm win/).click()
    await button(host, /Start MVP vote/).click()
    await expect(button(host, /Luna/)).toBeVisible()
    await capture(host, 'MVP ballot')
    await Promise.all(players.map(async page => {
      await button(page, /Luna/).click()
      await button(page, /^Lock in$/).click()
    }))
    await expect(button(host, /Complete game/)).toBeVisible({ timeout: 15_000 })
    await expect(text(host, 'Game complete!').locator('..')).toContainText('Luna')
    await expect(text(host, 'Game complete!').locator('..')).toHaveScreenshot('results.png')
    await capture(host, 'Results and MVP')
    await button(host, /Complete game/).click()
    await expect(button(host, /Create a room/)).toBeVisible()
    expect((await room()).phase).toBe('ended')
    await button(host, /The Chronicles/).click()
    await text(host, code).click()
    await expect(text(host, 'Room ' + code)).toBeVisible()
    await capture(host, 'Chronicles')
    await host.goto('/')
    await button(host, /The Archive/).click()
    await button(host, 'All forms').click()
    await expect(text(host, 'Phoenix')).toBeVisible()
    await expect(text(host, 'Wildfire')).toBeVisible()
    await capture(host, 'The Cast')
  } finally {
    for (const page of pages) {
      if (!page.isClosed() && test.info().errors.length) await capture(page, 'Last screen ' + pages.indexOf(page))
      await page.close()
    }
  }
})
