import { expect, test } from '@playwright/test'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const fighters = ['Robin', 'Moss'].map((name, i) => ({ id: 'f' + i, name: name + ' Owl', ownerId: 'p' + i, ownerName: name, bio: 'Hoots.', wins: 0, losses: 0 }))
const room = { id: 'MOON', code: 'MOON', _revision: 1, host: 'p0', phase: 'voting', spectators: [], currentRound: 1,
  players: [{ id: 'p0', name: 'Robin' }, { id: 'p1', name: 'Moss' }], settings: { rosterSize: 1 }, createdAt: 1,
  combatants: { p0: [fighters[0]], p1: [fighters[1]] },
  rounds: [{ id: 'r1', number: 1, createdAt: 1, combatants: fighters, picks: {} }] }

test('closing the bio editor during a slow hold leaves no hold behind', async ({ page, isMobile }) => {
  // Holds take effect only when the slow request reaches the server.
  const holds = new Set(), arrived = Promise.withResolvers()
  let asked = 0, released = 0
  await page.routeWebSocket('**/realtime/**', () => {})
  await page.route('**/rest/v1/**', async route => {
    const endpoint = new URL(route.request().url()).pathname.split('/').pop()
    if (endpoint === 'eights_round_writers') {
      const { p_editor: editor, p_fighter: fighter } = route.request().postDataJSON()
      if (editor && fighter) {
        asked++
        await arrived.promise
        holds.add(editor)
      } else if (editor) {
        released++
        holds.delete(editor)
      }
    }
    return route.fulfill({ json: {
      eights_session: { id: 'p0', username: 'Robin' }, rooms: [{ data: room }],
      eights_room_heartbeat: { revision: 1, host_id: 'p0' },
    }[endpoint] ?? [] })
  })
  await page.addInitScript(() => localStorage.setItem('eights_session_token', 'secret-token'))
  await page.goto('/?join=MOON')
  await button(page, 'Join room').click()
  await button(page, 'Robin Owl').click()
  await button(page, 'Edit Robin Owl').click()
  const editor = page.getByRole('dialog', { name: 'Edit combatant' })
  await expect(editor).toBeVisible()
  await expect.poll(() => asked).toBeGreaterThan(0)
  const panel = await editor.locator('section').boundingBox()
  const { height } = page.viewportSize()
  if (isMobile) expect(panel.y + panel.height).toBeCloseTo(height, 0)
  else expect(panel.y + panel.height / 2).toBeCloseTo(height / 2, 0)
  await page.goBack()
  await expect(editor).toHaveCount(0)
  arrived.resolve()
  await expect.poll(() => released).toBe(asked)
  expect([...holds]).toEqual([])
})
