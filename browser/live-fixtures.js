import { expect, test as base } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { motion } from './motion.js'

export const api = createClient('http://supabase_kong_' + process.env.EIGHTS_STACK + ':8000', process.env.SUPABASE_ANON_KEY)
export async function ok(request) {
  const { data, error } = await request
  if (error || data?.error) throw new Error(error?.message || data.error)
  return data
}
export const button = (page, name) => page.getByRole('button', { name })
export const text = (page, name) => page.getByText(name, { exact: true }).first()
const card = name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// Voting and opening a card are separate controls on a live matchup.
export const pick = (page, name) => page.getByRole('button', { name: new RegExp('^(Vote for|Your pick:) ' + card(name) + '$') })
export async function openCard(page, name) {
  const side = page.locator('.matchup').getByRole('button', { name: 'Bring ' + name + ' to the front', exact: true })
  if (await side.count()) await side.press('Enter')
  const toggle = page.locator('.matchup').getByRole('button', { name: 'More about ' + name, exact: true })
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
}
// Other games can publish enough fighters to push a form off the first page.
export async function findCastForm(page, name) {
  await page.getByPlaceholder(/Search by name/).fill(name)
  await expect(page.getByRole('button').filter({ hasText: name }).filter({ hasText: /#1\D/ })).toBeVisible()
  await expect(text(page, name)).toBeVisible()
}

export async function capture(page, name) {
  await test.info().attach(name, { body: await page.screenshot({ fullPage: true, animations: 'disabled' }), contentType: 'image/png' })
}

export const test = base.extend({
  table: async ({ browser, baseURL }, provide) => {
    const actors = new WeakMap()
    const pages = []
    const trouble = []
    const waiting = new Map()
    // `as` opens another device for someone already seated.
    async function seat({ username, guestName, phone, superHost, as } = {}) {
      let actor = actors.get(as)
      if (username || guestName) {
        const { token, id } = await ok(api.rpc('eights_guest_session'))
        if (username) await ok(api.rpc('eights_register', { p_token: token, p_username: username, p_pin: '12345' }))
        if (superHost) {
          const { token: admin } = await ok(api.functions.invoke('verify-admin-pin', { body: { pin: process.env.EIGHTS_TEST_ADMIN_PIN } }))
          await ok(api.functions.invoke('admin-action', { body: { token: admin, action: 'set-super-host', params: { userId: id, isSuperHost: true } } }))
        }
        actor = { id, token, name: username || guestName, isGuest: !username }
      }
      const storageState = motion('off', actor && [{ name: 'eights_session_token', value: actor.token }])
      const page = await browser.newPage({ baseURL, storageState, ...(phone && {
        viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark',
      }) })
      actors.set(page, actor)
      pages.push(page)
      page.setDefaultTimeout(12_000)
      // Paths only, so a report never holds a credential.
      const note = (what, url) => trouble.push(new Date().toISOString() + ' page ' + pages.indexOf(page) + ' ' + what + (url ? ' ' + new URL(url).pathname : ''))
      page.on('request', request => waiting.set(request, { page, since: Date.now() }))
      page.on('requestfinished', request => waiting.delete(request))
      page.on('requestfailed', request => {
        waiting.delete(request)
        note(request.failure()?.errorText, request.url())
      })
      page.on('pageerror', error => note('page error: ' + error.message))
      return page
    }
    try {
      await provide({ seat, actor: page => actors.get(page) })
    } finally {
      if (test.info().errors.length) {
        for (const [request, { page, since }] of waiting) if (!page.isClosed())
          trouble.push('page ' + pages.indexOf(page) + ' still waiting after ' + (Date.now() - since) + ' ms ' + new URL(request.url()).pathname)
        await test.info().attach('Failed and unfinished requests', { body: trouble.join('\n') || 'None', contentType: 'text/plain' })
      }
      for (const page of pages) {
        if (!page.isClosed() && test.info().errors.length) await capture(page, 'Last screen ' + pages.indexOf(page))
        await page.close()
      }
    }
  },
})

// Start at a particular phase through the same authorized RPC as CreateRoom.
// Only public seat attributes go into the room. Tokens stay in the fixtures.
export async function seed(table, code, seats, phase, { spectator, settings, seasonId } = {}) {
  function publicSeat(page) {
    const { id, name, isGuest } = table.actor(page)
    return { id, name, isGuest, color: '#73509c' }
  }
  const players = seats.map(publicSeat)
  const host = players[0].id
  const combatants = {}
  const rounds = []
  if (phase === 'voting') {
    for (const p of players) {
      combatants[p.id] = ['Owl', 'Fox', 'Bear'].slice(0, settings?.rosterSize).map((animal, i) => ({
        id: code + p.id + i, name: p.name + ' ' + animal, ownerId: p.id, ownerName: p.name,
        wins: 0, losses: 0, draws: 0, bio: '',
      }))
    }
    rounds.push({ id: code + '1', number: 1, combatants: players.map(p => combatants[p.id][0]),
      picks: {}, winner: null, createdAt: Date.now(), arena: null })
  }
  const game = { id: code, code, host, seriesOwnerId: host, players, phase, combatants, rounds,
    currentRound: rounds.length, spectators: spectator ? [publicSeat(spectator)] : [],
    seasonId, settings: { rosterSize: 3, ...settings }, createdAt: Date.now() }
  await ok(api.rpc('eights_save_room_authorized', { p_id: code, p_data: game, p_expected_revision: null })
    .setHeader('x-eights-session', table.actor(seats[0]).token))
  async function enter(page) {
    await page.goto('/?join=' + code)
    await button(page, 'Join room').click()
  }
  const read = async () => (await ok(api.from('rooms').select('data').eq('id', code).single())).data
  await Promise.all([...seats, ...(spectator ? [spectator] : [])].map(enter))
  await expect(button(seats[0], 'Transfer game host')).toBeVisible()
  return { read, enter }
}
