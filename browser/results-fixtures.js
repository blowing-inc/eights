import { expect } from '@playwright/test'
import { buildRoom, cards, laundromat } from './matchup-fixtures.js'

// Resolved rounds in the shapes VoteScreen saves, for the table in
// matchup-fixtures.js. Moss is f0, Nova f1, Wet Sock f2 and so on.

export const resolvedAt = Date.UTC(2026, 0, 10)
export const chat = [{ playerName: 'Sage', text: 'Never trust a sock.' }, { playerName: 'Robin', text: 'I stand by the sock.' }]
export const evolvedArena = { id: 'a2', name: 'The Flooded Laundromat', description: 'Ankle deep and rising.', houseRules: 'Swimming counts as touching the floor.' }

// Each outcome takes the round's combatants and returns what resolving it adds.
// marks lists the label on each card in round order, null for anyone who lost.
export const outcomes = {
  winner: { title: 'Moss wins', story: 'Moss beat Nova and Wet Sock.', marks: ['Winner', null, null],
    result: ([a]) => ({ winner: a }) },
  evolution: { title: 'Moss wins and becomes Old Growth', story: 'Has outlived the argument.', marks: ['Winner', null, null],
    result: ([a]) => ({ winner: a, evolution: { fromId: a.id, fromName: a.name, toId: 'grown', toName: 'Old Growth',
      toBio: 'Has outlived the argument.', ownerId: a.ownerId, ownerName: a.ownerName, authorId: a.ownerId } }) },
  draw: { title: 'Moss, Nova and Wet Sock draw', story: 'No one advances.', marks: ['Draw', 'Draw', 'Draw'],
    result: all => ({ draw: { combatantIds: all.map(c => c.id) } }) },
  'legacy draw': { title: 'Moss, Nova and Wet Sock draw', story: 'No one advances.', marks: ['Draw', 'Draw', 'Draw'],
    result: () => ({ draw: true }) },
  'partial draw': { title: 'Moss and Wet Sock draw', story: 'No one advances.', marks: ['Draw', null, 'Draw'],
    result: ([a, , c]) => ({ draw: { combatantIds: [a.id, c.id] } }) },
  'shared win': { title: 'Moss and Wet Sock draw', story: 'Both advance.', marks: ['Advances', null, 'Advances'],
    result: ([a, , c]) => ({ draw: { combatantIds: [a.id, c.id] }, drawOutcome: 'all_advance' }) },
  merge: { title: 'Moss and Wet Sock merge into The Damp Garden', story: 'It was always going to smell like this.', marks: ['Merged', null, 'Merged'],
    result: ([a, , c]) => ({ draw: { combatantIds: [a.id, c.id] }, drawOutcome: 'all_advance', merge: mergeOf([a, c]) }) },
}

export const mergeOf = parents => ({ fromIds: parents.map(c => c.id), fromNames: parents.map(c => c.name), toId: 'garden', toName: 'The Damp Garden',
  toBio: 'Nobody planted it.', primaryOwnerId: parents[0].ownerId, primaryOwnerName: parents[0].ownerName,
  coOwnerIds: parents.slice(1).map(c => c.ownerId), coOwnerNames: parents.slice(1).map(c => c.ownerName),
  authorId: parents[0].ownerId, mergeNote: 'It was always going to smell like this.' })

// A room whose current round has resolved. roster sets how many rounds it has,
// 1 or 2, so 1 is the end of the game.
export function buildResolved(outcome, { count = 3, roster = 2, round, settings, ...room } = {}) {
  const createdAt = resolvedAt - 5 * 60_000
  const base = buildRoom({ count, phase: 'battle', createdAt, settings: { rosterSize: roster, ...settings }, ...room,
    round: { createdAt, arena: laundromat, chat, picks: { p0: 'f0', p1: 'f0', p2: 'f1' }, playerReactions: { p1: { f0: 'heart' }, s: { f1: 'cry' } }, ...round } })
  Object.assign(base.rounds[0], outcomes[outcome].result(base.rounds[0].combatants),
    { resolvedAt, serverResolvedAt: resolvedAt })
  for (const id in base.combatants) base.combatants[id].length = roster
  return base
}

// The only place that knows the markup of a resolved round. Its cards and arena are
// the ones matchup-fixtures.js finds in a live round.
export const outcome = page => page.locator('.round-outcome')
export const marks = page => cards(page).evaluateAll(all => all.map(el => el.querySelector('.matchup-result')?.innerText.replace(/^\W+/, '') ?? null))
export const decisions = page => page.getByRole('region', { name: 'Round decisions' })
export const review = page => page.getByRole('dialog', { name: 'Battle review' })
export const pager = page => page.getByRole('region', { name: 'Rounds' })

export async function goHome(page) {
  await page.getByRole('button', { name: /Home/ }).first().click()
  await expect(page.getByRole('button', { name: 'Create a room' })).toBeVisible()
}
// From Home to the same game in The Chronicles.
export async function openChronicle(page) {
  await page.getByRole('button', { name: /The Chronicles/ }).click()
  await page.getByText('MOON', { exact: true }).click()
  await expect(pager(page)).toBeVisible()
}
