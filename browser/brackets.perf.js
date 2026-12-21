import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { buildBracket, serveBracket } from './bracket-fixtures.js'

const samples = []

for (let sample = 1; sample <= 3; sample++) test('return to a 32-entry bracket, sample ' + sample, async ({ page }) => {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 80, downloadThroughput: 1_000_000, uploadThroughput: 250_000,
  })
  const calls = {}
  let unfilteredRooms = 0
  page.on('request', request => {
    const url = new URL(request.url())
    if (!url.pathname.includes('/rest/v1/')) return
    const endpoint = url.pathname.split('/').pop()
    calls[endpoint] = (calls[endpoint] || 0) + 1
    // Opening the app also looks up this player's own active games, as Classic does.
    if (endpoint === 'rooms' && !url.searchParams.has('id') && !url.searchParams.has('data->>phase')) unfilteredRooms++
  })
  const timings = {}
  const view = buildBracket({ decided: 20, live: true, as: 'p1', settings: { fieldSize: 32 } })
  const current = view.rounds.find(round => round.status === 'live')
  const fighter = current.combatants[0]
  const start = performance.now()
  await serveBracket(page, view, { answer: (action, payload, next) => {
    if (action === 'pick') {
      next.you.pick = payload.combatantId
      next.rounds.find(round => round.id === payload.roundId).picks.p1 = payload.combatantId
    }
    return next
  } })
  const pick = page.getByRole('button', { name: 'Vote for ' + fighter.name, exact: true })
  await expect(pick).toBeVisible()
  timings.reconnect = Math.round(performance.now() - start)
  const voteAt = performance.now()
  await pick.click()
  const chosen = page.getByRole('button', { name: 'Your pick: ' + fighter.name, exact: true })
  await expect(chosen).toBeVisible()
  timings.pick = Math.round(performance.now() - voteAt)
  const readsBefore = calls.eights_bracket_view
  const treeAt = performance.now()
  await page.getByRole('button', { name: 'View Bracket', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Bracket', exact: true })).toBeVisible()
  timings.tree = Math.round(performance.now() - treeAt)
  await page.goBack()
  await expect(chosen).toBeVisible()
  expect(calls.eights_bracket_view).toBe(readsBefore)
  expect(calls.eights_bracket_act).toBe(1)
  expect(unfilteredRooms).toBe(0)
  samples.push({ timings, calls, viewBytes: Buffer.byteLength(JSON.stringify(view)) })
})

test.afterAll(() => {
  if (!samples.length) return
  writeFileSync('performance-results/brackets.json', JSON.stringify({ samples }, null, 2))
  process.stdout.write('Brackets phone performance: ' + JSON.stringify(samples) + '\n')
})
