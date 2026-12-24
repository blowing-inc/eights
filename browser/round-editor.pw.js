import { expect, test } from '@playwright/test'
import { buildRoom, createTable } from './matchup-fixtures.js'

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
  await button(page, 'More about Robin Owl').click()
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

test('the owner draws from the editor without losing the text they typed', async ({ page }) => {
  const dialogs = []
  page.on('dialog', dialog => { dialogs.push(dialog.message()); return dialog.accept() })
  await createTable(buildRoom()).seat(page, 'p0')
  await page.route('**/rest/v1/combatants?**', route => route.fulfill({ json: [
    { id: 'f0', name: 'Moss', owner_id: 'p0' }, { id: 'f1', name: 'Nova', owner_id: 'p1' }]
    .filter(c => route.request().url().includes(c.id)) }))
  await page.route('**/functions/v1/portraits', route => route.fulfill({ json: { version: 0 } }))
  const editor = page.getByRole('dialog', { name: 'Edit combatant' })
  // The host may edit anyone's words, but only an owner draws.
  await button(page, 'More about Nova').click()
  await button(page, 'Edit Nova').click()
  await expect(editor).toContainText('Only the owner can draw this portrait.')
  await expect(editor.getByRole('button', { name: /Draw/ })).toHaveCount(0)
  await button(editor, 'Cancel').click()

  await button(page, 'More about Moss').click()
  await button(page, 'Edit Moss').click()
  await editor.getByLabel('Bio').fill('Rewritten')
  await button(editor, 'Draw portrait of Moss').click()
  await expect(page.getByRole('dialog')).toHaveCount(2)
  await page.goBack()
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(editor.getByLabel('Bio')).toHaveValue('Rewritten')
  expect(dialogs).toEqual([])
  // Leaving the editor itself still asks.
  await button(editor, 'Cancel').click()
  await expect(editor).toHaveCount(0)
  expect(dialogs).toHaveLength(1)
})

test('multi-step back past the portrait editor asks before discarding unsaved text', async ({ page }) => {
  let answer = 'dismiss'
  const dialogs = []
  page.on('dialog', dialog => {
    dialogs.push(dialog.message())
    return answer === 'dismiss' ? dialog.dismiss() : dialog.accept()
  })
  await createTable(buildRoom()).seat(page, 'p0')
  await page.route('**/rest/v1/combatants?**', route => route.fulfill({ json: [
    { id: 'f0', name: 'Moss', owner_id: 'p0' }] }))
  await page.route('**/functions/v1/portraits', route => route.fulfill({ json: { version: 0 } }))
  const editor = page.getByRole('dialog', { name: 'Edit combatant' })
  await button(page, 'More about Moss').click()
  await button(page, 'Edit Moss').click()
  await editor.getByLabel('Bio').fill('Rewritten')
  await button(editor, 'Draw portrait of Moss').click()
  await expect(page.getByRole('dialog')).toHaveCount(2)

  // Cancelling a multi-step Back keeps both dialogs and the unsaved text.
  await page.evaluate(() => window.history.go(-2))
  await expect.poll(() => dialogs.length).toBe(1)
  await expect.poll(() => page.evaluate(() => history.state?.eights?.sheet?.kind)).toBe('draw')
  await expect(page.getByRole('dialog')).toHaveCount(2)
  await page.goBack()
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(editor.getByLabel('Bio')).toHaveValue('Rewritten')
  expect(dialogs).toHaveLength(1)

  // Accepting the confirm closes the editor.
  await button(editor, 'Draw portrait of Moss').click()
  await expect(page.getByRole('dialog')).toHaveCount(2)
  answer = 'accept'
  await page.evaluate(() => window.history.go(-2))
  await expect(editor).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(dialogs).toHaveLength(2)
})
