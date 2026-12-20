import { test, expect } from '@playwright/test'
import { award, buildBracket, buildDraft, buildOpening, combatant, serveBracket } from './bracket-fixtures.js'

const button = (page, name, exact = true) => page.getByRole('button', { name, exact })
const moved = { refuse: 'stale', message: 'The bracket just changed. Check it and try again.' }
const lobby = { ...buildBracket(), phase: 'lobby', rounds: [], opening: null }

test.describe('Getting ready', () => {
  test('the host changes the settings and the table can see them', async ({ page }) => {
    const table = await serveBracket(page, lobby)
    await button(page, 'Change').click()
    await page.getByRole('radio', { name: /^8/ }).check()
    await page.getByRole('radio', { name: /Reveal opponents as they meet/ }).check()
    await button(page, 'Save settings').click()
    await expect(page.getByText('8 combatants, 7 rounds')).toBeVisible()
    expect(table.asked('lobby_save')[0].payload.settings).toMatchObject({ fieldSize: 8, revealField: 'meet' })
  })

  test('a Playlist that is too small stops the draft and says what to do', async ({ page }) => {
    await serveBracket(page, lobby, { answer: () => ({ refuse: 'playlist_small', message: 'That Playlist has 3 arenas and this bracket needs 8.', hint: { have: 3, need: 8 } }) })
    await button(page, 'Start Draft').click()
    await expect(page.getByRole('alert')).toContainText('needs 8')
    await expect(page.getByRole('alert')).toContainText('Nobody has been dealt anything yet')
    await expect(page.getByRole('heading', { name: 'Room BRKT' })).toBeVisible()
  })
})

test.describe('The draft', () => {
  const submitted = (view, slotId, entry) => { Object.assign(view.draft.mine.find(s => s.slotId === slotId), { status: 'submitted', entry }); return view }

  test('a lost reply keeps the words and asks again without submitting twice', async ({ page }) => {
    let isLost = true
    const table = await serveBracket(page, buildDraft({ as: 'p1' }), { answer(action, payload, view) {
      if (action !== 'submit_slot') return view
      if (isLost) { isLost = false; return 'lost' }
      return submitted(view, payload.slotId, { ...combatant(1), name: payload.work.name })
    } })
    const slot = page.getByRole('region', { name: 'Combatant 3' })
    await slot.getByRole('combobox').or(slot.getByPlaceholder(/Name someone/)).first().fill('A Whole Idea')
    await slot.getByRole('button', { name: 'Submit', exact: true }).click()
    await expect(slot.getByRole('alert')).toContainText('Could not confirm that')
    await expect(slot.getByPlaceholder(/Name someone/)).toHaveValue('A Whole Idea')
    await slot.getByRole('button', { name: 'Submit', exact: true }).click()
    await expect.poll(() => table.asked('submit_slot').length).toBe(2)
    const [first, second] = table.asked('submit_slot')
    expect(second.requestId).toBe(first.requestId)
    expect(first.payload.work).toMatchObject({ name: 'A Whole Idea', bio: 'The other half is worse.' })
  })

  test('someone typing is not interrupted when the table changes', async ({ page }) => {
    const table = await serveBracket(page, buildDraft({ as: 'p1' }))
    const bio = page.getByRole('region', { name: 'Combatant 3' }).getByLabel('Bio (optional)')
    await bio.fill('Still thinking about')
    await table.update(view => { view.draft.submitted++; view.draft.block = []; return view })
    await expect(page.getByText('16 of 24 submitted')).toBeVisible()
    await expect(bio).toBeFocused()
    await expect(bio).toHaveValue('Still thinking about')
  })

  test('the Block shows only a type and a claim starts blank', async ({ page }) => {
    const table = await serveBracket(page, buildDraft({ as: 'p1' }), { answer(action, payload, view) {
      view.draft.block = view.draft.block.filter(b => b.slotId !== payload.slotId)
      view.draft.mine.push({ slotId: payload.slotId, kind: 'combatant', number: 4, status: 'open', work: null, entry: null })
      return view
    } })
    const block = page.getByRole('region', { name: 'The Block' })
    await expect(block.getByRole('listitem')).toHaveText([/^A combatantTake on$/, /^An arenaTake on$/])
    await button(page, 'Take on a combatant').click()
    await expect(page.getByRole('region', { name: 'Combatant 4' }).getByPlaceholder(/Name someone/)).toHaveValue('')
    expect(table.asked('take_on')[0].payload).toEqual({ slotId: 'b1' })
  })

  test('losing a race for the Block is explained and leaves the rest alone', async ({ page }) => {
    await serveBracket(page, buildDraft({ as: 'p1' }), { answer: (_a, _p, view) => ({ refuse: 'taken', message: 'Taken.', next: { ...view, draft: { ...view.draft, block: view.draft.block.slice(1) } } }) })
    await button(page, 'Take on a combatant').click()
    await expect(page.getByText('Someone else got to that one first.')).toBeVisible()
    await expect(button(page, 'Take on a combatant')).toHaveCount(0)
    await expect(button(page, 'Take on an arena')).toBeVisible()
  })

  test('the host vetoes with a reason while their own writing stays put', async ({ page }) => {
    const table = await serveBracket(page, buildDraft(), { answer(action, payload, view) {
      if (action === 'veto_slot') view.draft.review = view.draft.review.filter(i => i.slotId !== payload.slotId)
      return view
    } })
    const bio = page.getByRole('region', { name: 'Combatant 3' }).getByLabel('Bio (optional)')
    await bio.fill('Mine, unfinished.')
    await button(page, 'Review the field', false).click()
    await button(page, 'Veto Tuesday').click()
    await page.getByLabel('Reason (optional)').fill('We have a Tuesday at home')
    await button(page, 'Ask June for another').click()
    await expect(page.getByRole('listitem', { name: 'Tuesday' })).toHaveCount(0)
    expect(table.asked('veto_slot')[0].payload).toEqual({ slotId: 'v3', note: 'We have a Tuesday at home' })
    await button(page, 'Your assignments', false).click()
    await expect(bio).toHaveValue('Mine, unfinished.')
  })

  test('a player with nothing to write is still part of the table', async ({ page }) => {
    await serveBracket(page, buildDraft({ as: 'p5', draft: { mine: [] } }))
    await expect(page.getByRole('heading', { name: 'Nothing to write this time' })).toBeVisible()
    await expect(button(page, 'Take on an arena')).toBeVisible()
  })
})

test.describe('The opening', () => {
  test('skipping is private and the bracket still arrives with everyone', async ({ page }) => {
    const table = await serveBracket(page, buildOpening({ as: 'p1' }))
    await button(page, 'Skip for me').click()
    await expect(page.getByRole('status').filter({ hasText: 'sitting out' })).toBeVisible()
    expect(table.actions).toEqual([])
    await table.update(buildOpening({ step: 'bracket', index: 1, as: 'p1' }))
    await expect(page.getByRole('region', { name: 'Bracket' }).getByText('Quarterfinal 1')).toBeVisible()
  })

  test('only the host moves the table, one introduction at a time', async ({ page }) => {
    const table = await serveBracket(page, buildOpening(), { answer: (_a, payload) => buildOpening(payload) })
    await button(page, 'Next combatant').click()
    await expect(page.getByRole('heading', { name: 'Tuesday' })).toBeVisible()
    expect(table.asked('advance_opening')[0].payload).toEqual({ step: 'combatants', index: 4 })
    await button(page, 'Skip the opening for everyone').click()
    expect(table.asked('skip_opening')).toHaveLength(0)
    await button(page, 'Never mind').click()
    await expect(button(page, 'Next combatant')).toBeVisible()
  })

  test('a late replay holds its place, ends at what was shown and never moves the table', async ({ page }) => {
    const table = await serveBracket(page, buildOpening({ as: 'p1' }))
    await button(page, 'Replay from the start').click()
    const replay = page.getByRole('dialog', { name: 'Replay the opening' })
    await expect(replay.getByRole('heading', { name: 'Moss' })).toBeVisible()
    await button(page, 'Next').click()
    await table.update(buildOpening({ index: 6, as: 'p1' }))
    await expect(page.locator('.bk-page').getByText('Combatant 6 of 16')).toHaveCount(1)
    await expect(replay.getByRole('heading', { name: 'Nova' })).toBeVisible()
    await expect(replay.getByText('2 of 3')).toBeVisible()
    await button(page, 'Next').click()
    await button(page, 'Back to the table').click()
    await expect(page.getByRole('heading', { name: 'The Moon' })).toBeVisible()
    expect(table.actions).toEqual([])
  })

  test('opponents stay hidden in the tree until they meet', async ({ page }) => {
    await serveBracket(page, buildBracket({ decided: 1, live: true, as: 'p1', settings: { revealField: 'meet' } }))
    await button(page, 'View Bracket').click()
    const tree = page.getByRole('region', { name: 'Bracket' })
    await expect(tree.getByText('Hidden until they meet')).toHaveCount(12)
    await expect(tree.getByText('Gerald')).toHaveCount(0)
  })
})

test.describe('A round', () => {
  const live = change => buildBracket({ decided: 4, live: true, ...change })

  test('a player votes, changes their mind and withdraws', async ({ page }) => {
    const table = await serveBracket(page, live({ as: 'p1' }), { answer: (_a, { combatantId }, view) => ({ ...view, you: { ...view.you, pick: combatantId } }) })
    await button(page, 'Vote for Steve').click()
    await expect(page.getByText('Your pick is in.', { exact: false })).toBeVisible()
    await button(page, 'Your pick: Steve').click()
    await expect(page.getByText('Your pick is in.', { exact: false })).toHaveCount(0)
    expect(table.asked('pick').map(a => a.payload)).toEqual([
      { roundId: 'r5', voteNumber: 1, combatantId: 'c8' }, { roundId: 'r5', voteNumber: 1, combatantId: null }])
  })

  test('a vote for a round that has moved on is refused in words', async ({ page }) => {
    await serveBracket(page, live({ as: 'p1' }), { answer: (_a, _p, view) => ({ refuse: 'stale_round', message: 'A new vote was called. Pick again.', next: view }) })
    await button(page, 'Vote for Steve').click()
    await expect(page.getByRole('alert')).toContainText('Pick again')
  })

  test('a spectator watches without voting or host controls', async ({ page }) => {
    await serveBracket(page, live({ role: 'spectator' }))
    await expect(page.getByRole('heading', { name: 'Opening round 5' })).toBeVisible()
    for (const name of [/^Vote/, /wins/, /Evolve/, /End early/, /Correct/]) await expect(button(page, name, false)).toHaveCount(0)
    await button(page, 'View Bracket').click()
    await expect(page.getByRole('dialog', { name: 'Bracket' })).toBeVisible()
  })

  test('the host advances a winner and starts the next matchup', async ({ page }) => {
    const table = await serveBracket(page, live(), { answer: action => action === 'resolve' ? buildBracket({ decided: 5 }) : buildBracket({ decided: 5, live: true }) })
    await button(page, 'Steve wins').click()
    expect(table.asked('resolve')).toHaveLength(0)
    await button(page, 'Advance unchanged').click()
    await button(page, 'Start Opening round 6').click()
    await expect(page.getByRole('heading', { name: 'Opening round 6' })).toBeVisible()
    expect(table.asked('resolve')[0].payload).toEqual({ roundId: 'r5', winnerId: 'c8' })
    expect(table.asked('start_round')[0].payload).toEqual({ roundId: 'r6' })
  })

  test('the host asks someone to write and can take it back', async ({ page }) => {
    const table = await serveBracket(page, live(), { answer(action, payload, view) {
      view.rounds[4].evolutionPending = action === 'request_evolution' ? { winnerId: payload.winnerId, writerId: payload.writerId } : undefined
      return view
    } })
    await button(page, 'Steve wins').click()
    await button(page, 'Evolve Steve…').click()
    await page.getByLabel('Or ask').selectOption({ label: 'June' })
    await button(page, 'Ask them').click()
    await expect(page.getByText('June is writing what Steve became.')).toBeVisible()
    await expect(button(page, 'Greg wins')).toHaveCount(0)
    await button(page, 'Take it back').click()
    await expect(button(page, 'Greg wins')).toBeVisible()
    expect(table.asked('take_back')[0].payload).toEqual({ roundId: 'r5', kind: 'evolution' })
  })

  test('a writer keeps their words through a reload and can pass it back', async ({ page }) => {
    const view = live({ as: 'p3', you: { writing: [{ roundId: 'r5', kind: 'evolution' }] } })
    view.rounds[4].evolutionPending = { winnerId: 'c8', writerId: 'p3' }
    const table = await serveBracket(page, view, { answer: (_a, _p, current) => { delete current.rounds[4].evolutionPending; current.you.writing = []; return current } })
    await page.getByLabel('New name').fill('Steve, Who Knows')
    page.on('dialog', dialog => dialog.accept())
    await page.reload()
    await expect(page.getByLabel('New name')).toHaveValue('Steve, Who Knows')
    await button(page, 'Pass it back').click()
    await expect(page.getByLabel('New name')).toHaveCount(0)
    expect(table.asked('decline_writing')[0].payload).toEqual({ roundId: 'r5', kind: 'evolution' })
  })

  test('a slow reaction does not swallow a vote', async ({ page }) => {
    const table = await serveBracket(page, live({ as: 'p1' }))
    let release
    const held = new Promise(resolve => { release = resolve })
    await page.route('**/rpc/eights_bracket_act', async route => {
      if (route.request().postDataJSON().p_action === 'react') await held
      await route.fallback()
    })
    await page.locator('.matchup').getByRole('button', { name: /Show|details|Steve/ }).first().click()
    await page.getByRole('button', { name: /❤️|love|heart/i }).first().click()
    await button(page, 'Vote for Steve').click()
    await expect.poll(() => table.asked('pick').length).toBe(1)
    expect(table.asked('react')).toHaveLength(0)
    release()
    await expect.poll(() => table.asked('react').length).toBe(1)
  })
})

test.describe('Putting it right', () => {
  const preview = { spelling: false, previewToken: 'seen', affected: [{ roundId: 'r1', reason: 'result' }, { roundId: 'r9', reason: 'entrants' }], kept: ['r2'], awards: [] }
  const toPreview = async page => {
    await button(page, 'Correct an earlier round').click()
    await button(page, 'Correct Opening round 1').click()
    await page.getByRole('radio', { name: /Nova won/ }).check()
    await button(page, 'See what changes').click()
    await expect(page.getByText('1 later round depends on this')).toBeVisible()
  }

  test('nothing changes until the host has seen what depends on it', async ({ page }) => {
    const table = await serveBracket(page, buildBracket({ decided: 9 }), { preview })
    await toPreview(page)
    await button(page, 'Close').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(table.actions.map(a => a.action)).toEqual(['preview'])
  })

  test('the host chooses to replay and the affected round says so', async ({ page }) => {
    const table = await serveBracket(page, buildBracket({ decided: 9 }), { preview, answer(_a, _p, view) {
      view.repair = { path: 'replay', roundIds: ['r9'] }
      Object.assign(view.rounds[8], { status: 'affected', winner: undefined, picks: {} })
      return view
    } })
    await toPreview(page)
    await page.getByRole('radio', { name: /Replay rounds/ }).check()
    await button(page, 'Correct and replay').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(button(page, 'Replay Quarterfinal 1')).toBeVisible()
    await expect(button(page, 'Record the result')).toBeVisible()
    await expect(page.getByRole('button', { name: /^Vote for|wins/ })).toHaveCount(0)
    expect(table.asked('apply_correction')[0].payload).toEqual({ roundId: 'r1', change: { winnerId: 'c1' }, previewToken: 'seen', path: 'replay' })
  })

  test('a preview that has gone stale must be read again', async ({ page }) => {
    await serveBracket(page, buildBracket({ decided: 9 }), { preview, answer: () => moved })
    await toPreview(page)
    await button(page, 'Correct and revise').click()
    await expect(page.getByRole('alert')).toContainText('Check the consequences again')
    await expect(button(page, 'See what changes')).toBeVisible()
  })

  test('the latest result is undone only after a second tap', async ({ page }) => {
    const table = await serveBracket(page, buildBracket({ decided: 5 }), { answer: () => buildBracket({ decided: 4, live: true }) })
    await button(page, 'Undo the latest result').click()
    expect(table.actions).toEqual([])
    await button(page, 'Undo it').click()
    await expect(button(page, 'Steve wins')).toBeVisible()
  })
})

test.describe('The end', () => {
  const done = { decided: 15, evolve: [2, 9, 15] }
  const review = awards => buildBracket({ ...done, phase: 'review', championship: { champions: [], runnerUp: null, awards } })

  test('an open vote holds back publishing and a finished one does not', async ({ page }) => {
    const table = await serveBracket(page, review([{ type: 'memorable_combatant', awardId: 'w1' }]), { awards: { w1: award('w1') } })
    await expect(page.getByText('Finish or close the open vote first.')).toBeVisible()
    await expect(button(page, 'Publish championship')).toBeDisabled()
    table.awards.w1 = award('w1', { result: [{ id: 'c0', name: 'Moss' }] })
    await page.reload()
    await expect(button(page, 'Publish championship')).toBeEnabled()
  })

  test('publishing asks once and lands on the championship', async ({ page }) => {
    const table = await serveBracket(page, review([]), { answer: (_a, _p, view) => ({ ...view, phase: 'ended', endedReason: 'published' }) })
    await button(page, 'Publish championship').click()
    expect(table.actions).toEqual([])
    await button(page, 'Publish').click()
    await expect(page.getByRole('region', { name: 'Champion', exact: true })).toContainText('The Big Moss, Again')
    await expect(button(page, 'Correct a round')).toHaveCount(0)
  })

  test('a player reads the result but cannot change or publish it', async ({ page }) => {
    await serveBracket(page, { ...review([]), you: { id: 'p1', role: 'player', isHost: false, canHost: false, pick: null, writing: [] } })
    await expect(page.getByText('Waiting for the host to publish.')).toBeVisible()
    for (const name of ['Publish championship', 'Correct a round', 'Open the vote']) await expect(button(page, name, false)).toHaveCount(0)
  })

  test('an early end is kept and the host can pick it up again', async ({ page }) => {
    await serveBracket(page, { ...buildBracket({ decided: 5 }), phase: 'ended', endedReason: 'early' }, { answer: () => buildBracket({ decided: 5 }) })
    await expect(page.getByText('5 of 15 rounds were decided.', { exact: false })).toBeVisible()
    await button(page, 'Reopen this bracket').click()
    await button(page, 'Reopen it').click()
    await expect(button(page, 'Start Opening round 6')).toBeVisible()
  })

  test('the keyboard opens a round from the tree and comes back', async ({ page }) => {
    await serveBracket(page, buildBracket({ decided: 9 }))
    await button(page, 'View Bracket').focus()
    await page.keyboard.press('Enter')
    const tree = page.getByRole('region', { name: 'Bracket' })
    await tree.getByRole('button', { name: /^Opening round 2/ }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog', { name: 'Opening round 2' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Opening round 2' })).toHaveCount(0)
  })
})
