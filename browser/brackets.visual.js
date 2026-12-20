import { test } from '@playwright/test'
import { award, buildBracket, buildDraft, buildOpening, serveBracket } from './bracket-fixtures.js'
import { inspect } from './visual-checks.js'

// Brackets in the real app, at the sizes and themes in playwright.config.js.
const button = (page, name) => page.getByRole('button', { name }).first()
const done = { decided: 15, evolve: [2, 9, 15] }
const awards = { w1: award('w1'), w2: award('w2', { result: [{ id: 'a0', name: 'The Laundromat' }] }) }
const review = buildBracket({ ...done, phase: 'review', championship: { champions: [], runnerUp: null,
  awards: [{ type: 'memorable_combatant', awardId: 'w1' }, { type: 'favorite_arena', awardId: 'w2', flagged: true }] } })
const published = { ...buildBracket(done), phase: 'ended', endedReason: 'published', championship: { champions: [], runnerUp: null,
  publishedAt: Date.UTC(2026, 1, 20, 12), awards: [{ type: 'favorite_arena', awardId: 'w2' }] } }
const lobby = { ...buildBracket(), phase: 'lobby', rounds: [], opening: null }
const preview = { spelling: false, previewToken: 't', affected: [{ roundId: 'r1', reason: 'result' }, { roundId: 'r9', reason: 'entrants' }, { roundId: 'r12', reason: 'arena' }], kept: ['r2', 'r3', 'r10'], awards: ['memorable_combatant'] }
const repair = buildBracket({ decided: 9 })
Object.assign(repair.rounds[8], { status: 'affected', winner: undefined, evolution: undefined })
repair.repair = { path: 'replay', roundIds: ['r9'] }
const tree = async page => { await button(page, 'View Bracket').click(); await page.getByRole('dialog', { name: 'Bracket' }).waitFor() }

const scenes = [
  ['Lobby', 'brackets-settings', lobby, page => button(page, 'Change').click()],
  ['Draft', 'brackets-draft', buildDraft({ as: 'p1' })],
  ['Draft', 'brackets-review', buildDraft(), page => button(page, /Review the field/).click()],
  ['Opening', 'brackets-opening', buildOpening({ index: 2 })],
  ['Opening', 'brackets-tree', buildOpening({ step: 'bracket', index: 1 })],
  ['Round', 'brackets-live', buildBracket({ decided: 4, live: true })],
  ['Round', 'brackets-decided', buildBracket({ decided: 9 }), tree],
  ['Round', 'brackets-32', buildBracket({ decided: 20, settings: { fieldSize: 32 } }), tree],
  ['Correction', 'brackets-correction', buildBracket({ decided: 11 }), async page => {
    await button(page, 'Correct an earlier round').click()
    await button(page, 'Correct Opening round 1').click()
    await page.getByRole('radio', { name: /Nova won/ }).check()
    await button(page, 'See what changes').click()
    await page.getByText('2 later rounds depend on this').waitFor()
  }],
  ['Correction', 'brackets-repair', repair],
  ['Championship', 'brackets-championship', review, page => page.getByText('1 of 6 locked in').waitFor()],
  ['History', 'brackets-published', published, page => page.getByText('The Laundromat').last().waitFor()],
]

for (const [phase, name, view, arrange] of scenes) test(name, async ({ page }) => {
  await serveBracket(page, view, { awards, preview })
  await page.locator('.bk-page, .round-layout').first().waitFor()
  await arrange?.(page)
  await inspect(page, phase, name)
})
