import { test, expect } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { setTimeout as delay } from 'node:timers/promises'

function lateGame() {
  const players = ['Robin', 'Sage', 'June'].map((name, i) => ({ id: 'p' + i, name }))
  const combatants = Object.fromEntries(players.map(p => [p.id, Array.from({ length: 8 }, (_, i) => ({
    id: p.id + i, ownerId: p.id, name: p.name + ' ' + (i + 1), wins: 0, losses: 0,
    bio: 'Carried a lantern through the forest. '.repeat(3),
  }))]))
  const rounds = Array.from({ length: 7 }, (_, i) => ({
    id: 'r' + i, number: i + 1, combatants: players.map(p => combatants[p.id][i]),
    winner: i < 6 ? combatants.p0[i] : null, picks: {},
  }))
  return { id: 'MOON', code: 'MOON', host: 'p0', phase: 'voting', players, combatants,
    settings: { rosterSize: 8 }, rounds, currentRound: 7, _revision: 1 }
}

test('return by invitation, vote, check Stats, resolve and reveal', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 80, downloadThroughput: 1_000_000, uploadThroughput: 250_000,
  })
  let game = lateGame()
  const history = Array.from({ length: 40 }, (_, i) => ({ ...game, id: 'old' + i, phase: 'ended' }))
  const calls = {}
  let responseBytes = 0
  await page.routeWebSocket('**/realtime/**', () => {})
  await page.route('**/rest/v1/**', async route => {
    const req = route.request()
    const url = new URL(req.url())
    const endpoint = url.pathname.split('/').pop()
    const q = url.searchParams
    const phase = q.get('data->>phase')
    const key = endpoint === 'rooms' ? 'rooms:' + (q.has('id') ? 'one' : phase || 'all') : endpoint
    calls[key] = (calls[key] || 0) + 1
    let json = []
    if (endpoint === 'eights_session') json = { id: 'p0', username: 'Robin' }
    if (endpoint === 'rooms') {
      const rows = q.has('id') ? [game] : [game, ...history]
      json = rows.filter(r => !phase || phase === 'eq.' + r.phase ||
        (phase.startsWith('in.(') && phase.slice(4, -1).split(',').includes(r.phase))).map(data => ({ data }))
    }
    if (endpoint === 'eights_room_heartbeat') json = { host_id: game.host, revision: game._revision }
    if (endpoint === 'eights_pick_round') {
      game.rounds.at(-1).picks.p0 = req.postDataJSON().p_fighter_id
      game._revision++
      json = game
    }
    if (endpoint === 'eights_save_room_authorized') {
      game = req.postDataJSON().p_data
      json = ++game._revision
    }
    responseBytes += Buffer.byteLength(JSON.stringify(json))
    await delay(80)
    await route.fulfill({ json })
  })
  await page.addInitScript(() => localStorage.setItem('eights_session_token', 'fixture'))
  const button = name => page.getByRole('button', { name, exact: true })
  const timings = {}
  async function measure(name, act, target) {
    const start = performance.now()
    await act()
    await target.waitFor({ timeout: 5000 })
    timings[name] = Math.round(performance.now() - start)
  }
  await measure('startup', () => page.goto('/?join=MOON'), button('Join room'))
  const scripts = await page.evaluate(() => performance.getEntriesByType('resource')
    .map(r => new URL(r.name).pathname).filter(path => path.endsWith('.js')))
  const startupGzip = [...new Set(scripts)].reduce((sum, path) =>
    sum + gzipSync(readFileSync('dist' + path)).length, 0)
  expect(startupGzip).toBeGreaterThan(0)
  await measure('join', () => button('Join room').click(), button('Sage 7'))
  await measure('vote', () => button('Sage 7').click(), button(/Confirm win/))
  await measure('stats', () => button('View record for Sage 7').click(),
    page.getByRole('dialog').getByText('Sage 7', { exact: true }).first())
  await button('Close record').click()
  await measure('resolve', () => button(/Confirm win/).click(), button('Reveal Round 8'))
  await measure('reveal', () => button('Reveal Round 8').click(), button('Sage 8'))
  expect(game.rounds[6].winner.id).toBe('p16')
  const report = { startupGzip, responseBytes, calls, timings }
  process.stdout.write(JSON.stringify(report) + '\n')
  writeFileSync('performance-results/table.json', JSON.stringify(report, null, 2))
})
