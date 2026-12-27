import { test, expect } from '@playwright/test'
import { motion } from './motion.js'

// Invitations go to registered players, so everyone here is already signed in.
test.use({ storageState: motion('off', [{ name: 'eights_session_token', value: 'private-test-token' }]) })

const button = (page, name) => page.getByRole('button', { name }).first()
const invitation = (id, name) => ({ id: 'inv-' + id, room_id: 'NEST', invitee_id: id, invitee_name: name, status: 'pending' })

// `state` can change during a test, as it does when other players act.
async function open(page, me, state) {
  await page.routeWebSocket('**/realtime/**', () => {})
  await page.route('**/rest/v1/**', route => {
    const url = new URL(route.request().url())
    const endpoint = url.pathname.split('/').pop()
    let json = []
    if (endpoint === 'eights_session') json = me
    if (endpoint === 'rooms') {
      const id = url.searchParams.get('id')
      json = (id ? !id.startsWith('gt.') : state.isSeated) ? [{ id: 'NEST', data: state.room }] : []
    }
    if (endpoint === 'room_invitations') {
      const isLobbyRead = url.searchParams.has('room_id') // the home page reads the player's own invitations
      if (isLobbyRead && state.isFailing) return route.fulfill({ status: 500, json: { message: 'Unavailable' } }).then(() => state.failures++)
      // A slow answer is sent when the test releases it, with what was true when it was asked.
      const answer = state.invitations
      if (state.held) return state.held.push(() => route.fulfill({ json: answer }))
      json = answer
    }
    return route.fulfill({ json })
  })
  await page.goto('/')
}

const lobby = players => ({ id: 'NEST', code: 'NEST', host: 'finch', players, phase: 'lobby', rounds: [], combatants: {}, settings: {}, _revision: 1 })
const finch = { id: 'finch', name: 'Finch', username: 'Finch' }
const robin = { id: 'robin', name: 'Robin', username: 'Robin' }

test('the host sees only people who have not answered', async ({ page }) => {
  await page.clock.install()
  const state = { isSeated: true, room: lobby([finch, robin]), invitations: [invitation('robin', 'Robin'), invitation('wren', 'Wren')] }
  await open(page, finch, state)
  await button(page, /My open lobbies/).click()
  await button(page, /^Rejoin/).click()
  const list = page.locator('.lobby-players')
  await expect(list.getByText('Wren', { exact: true })).toBeVisible()
  await expect(list.getByText('invited', { exact: true })).toHaveCount(1) // Robin joined with the code

  state.invitations = [] // Wren declines
  await page.clock.runFor(11_000)
  await expect(list.getByText('Wren', { exact: true })).toHaveCount(0)
})

async function openLobby(page, state) {
  await page.clock.install()
  await open(page, finch, state)
  await button(page, /My open lobbies/).click()
  await button(page, /^Rejoin/).click()
  return page.locator('.lobby-players').getByText('Wren', { exact: true })
}

test('a decline still reaches the host when each answer takes longer than the wait between checks', async ({ page }) => {
  const state = { isSeated: true, room: lobby([finch]), invitations: [invitation('wren', 'Wren')] }
  const wren = await openLobby(page, state)
  await expect(wren).toBeVisible()

  state.invitations = [] // Wren declines
  state.held = []
  await page.clock.runFor(10_000)
  await expect.poll(() => state.held.length).toBe(1)
  await page.clock.runFor(11_000)
  state.held[0]()
  await expect(wren).toHaveCount(0)
})

test('the host sees who is invited after the first read fails', async ({ page }) => {
  const state = { isSeated: true, isFailing: true, failures: 0, room: lobby([finch]), invitations: [invitation('wren', 'Wren')] }
  const wren = await openLobby(page, state)
  await expect.poll(() => state.failures).toBeGreaterThan(0)
  await page.clock.runFor(1_000) // lets a second read that started with the first fail too
  await expect(wren).toHaveCount(0)

  state.isFailing = false
  await page.clock.runFor(10_000)
  await expect(wren).toBeVisible()
})

test('accepting an invitation the host has canceled says so and takes no seat', async ({ page }) => {
  const state = { room: lobby([finch]), invitations: [invitation('robin', 'Robin')] }
  let saves = 0
  page.on('request', request => { if (request.url().includes('eights_save_room')) saves++ })
  await open(page, robin, state)
  await button(page, /My open lobbies/).click()
  await expect(button(page, 'Accept')).toBeVisible()
  state.invitations = []
  await button(page, 'Accept').click()
  await expect(page.getByRole('alert')).toContainText('no longer open')
  await expect(button(page, 'Accept')).toHaveCount(0)
  expect(saves).toBe(0)
})
