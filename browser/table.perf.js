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

// Known by its own code as well as its file name, so new chunking cannot hide it.
const withMotion = scripts => scripts.filter(({ path, code }) =>
  path.includes('motionEngine') || /__MOTION_INSPECT__|iterationDuration/.test(code)).map(script => script.path)

async function runTable(page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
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
  const rendering = {}
  async function metrics() {
    const { metrics } = await cdp.send('Performance.getMetrics')
    return Object.fromEntries(metrics.map(m => [m.name, m.value]))
  }
  async function measure(name, act, target) {
    const before = await metrics()
    const start = performance.now()
    await act()
    await target.waitFor({ timeout: 5000 })
    timings[name] = Math.round(performance.now() - start)
    const after = await metrics()
    rendering[name] = {
      scriptMs: Math.round(1000 * (after.ScriptDuration - before.ScriptDuration)),
      layouts: after.LayoutCount - before.LayoutCount,
    }
  }
  const loadedScripts = async () => {
    const paths = await page.evaluate(() => performance.getEntriesByType('resource')
      .map(r => new URL(r.name).pathname).filter(path => path.endsWith('.js')))
    return [...new Set(paths)].map(path => ({ path, code: readFileSync('dist' + path) }))
  }
  const gzipSize = scripts => scripts.reduce((sum, { code }) => sum + gzipSync(code).length, 0)
  await measure('startup', () => page.goto('/?join=MOON'), button('Join room'))
  const startupScripts = await loadedScripts()
  const startupGzip = gzipSize(startupScripts)
  expect(startupGzip).toBeGreaterThan(0)
  expect(withMotion(startupScripts), 'Motion before joining').toEqual([])
  await measure('join', () => button('Join room').click(), button('Vote for Sage 7'))
  await measure('vote', () => button('Vote for Sage 7').click(), button(/Confirm .* as winner/))
  await button('More about Sage 7').click()
  await measure('stats', () => button('View stats for Sage 7').click(),
    page.getByRole('dialog').getByText('Wins', { exact: true }).first())
  await button('Close stats').click()
  await measure('resolve', () => button(/Confirm .* as winner/).click(), button('Reveal Round 8'))
  await measure('reveal', () => button('Reveal Round 8').click(), button('Vote for Sage 8'))
  expect(game.rounds[6].winner.id).toBe('p16')
  const requests = Object.values(calls).reduce((sum, count) => sum + count, 0)
  // The table downloads after the first screen. Report it so a saving is not just a delay.
  const sessionScripts = await loadedScripts()
  const sessionGzip = gzipSize(sessionScripts)
  // Also proves that the check above still recognizes Motion.
  expect(withMotion(sessionScripts), 'Motion by the end of the session').toHaveLength(1)
  return { startupGzip, sessionGzip, responseBytes, requests, calls, timings, rendering }
}

const samples = []
const limits = { startupGzip: 185000, responseBytes: 60000, requests: 16 }

for (let run = 1; run <= 3; run++) {
  test('cold invitation through Round 8, sample ' + run, async ({ page }) => {
    const result = await runTable(page)
    samples.push(result)
    for (const [key, limit] of Object.entries(limits)) {
      expect.soft(result[key], key).toBeLessThanOrEqual(limit)
    }
    expect.soft(result.calls['rooms:all'] || 0, 'unfiltered history reads').toBe(0)
    expect.soft(result.calls['rooms:one']).toBeLessThanOrEqual(2)
  })
}

test.afterAll(() => {
  if (!samples.length) return
  // Reference from the first production fixture run, before code splitting.
  const original = { startupGzip: 219857, responseBytes: 869843, requests: 16 }
  const lines = ['# Eights phone performance', '', 'Metric | Original | Current peak | Limit',
    '--- | ---: | ---: | ---:']
  for (const key of Object.keys(limits)) {
    lines.push([key, original[key], Math.max(...samples.map(s => s[key])), limits[key]].join(' | '))
  }
  lines.push(['sessionGzip', 'unmeasured', Math.max(...samples.map(s => s.sessionGzip)), 'reported'].join(' | '))
  lines.push('', 'Action | Median ms | Peak ms', '--- | ---: | ---:')
  for (const name of Object.keys(samples[0].timings)) {
    const times = samples.map(s => s.timings[name]).sort((a, b) => a - b)
    lines.push([name, times[Math.floor(times.length / 2)], times.at(-1)].join(' | '))
  }
  const summary = lines.join('\n') + '\n'
  process.stdout.write(summary)
  writeFileSync('performance-results/table.md', summary)
  writeFileSync('performance-results/table.json', JSON.stringify({ limits, samples }, null, 2))
})
