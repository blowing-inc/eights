import { readFile } from 'node:fs/promises'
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

  for (const as of ['p0', 'p1']) test('canceling the room takes ' + (as === 'p0' ? 'the host' : 'a player') + ' home', async ({ page }) => {
    // A room canceled in the lobby never got the bracket that an ended game shows.
    const table = await serveBracket(page, { ...lobby, stages: undefined, championship: undefined, you: { ...lobby.you, id: as, isHost: as === 'p0', canHost: as === 'p0' } })
    // Nothing lies behind the room, so going home replaces it.
    await page.evaluate(() => history.replaceState({ eights: { page: 'game', id: 'BRKT', index: 0 } }, ''))
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Room BRKT' })).toBeVisible()
    if (as === 'p0') {
      await button(page, 'Cancel room').click()
      await button(page, 'Yes, cancel it').click()
    } else await table.update(view => ({ ...view, phase: 'ended', cancelledAt: 1 }))
    await expect(button(page, 'Create a room')).toBeVisible()
    await expect(page.getByText('Something went wrong')).toHaveCount(0)
  })
})

test.describe('The draft', () => {
  const submitted = (view, slotId, entry) => { Object.assign(view.draft.mine.find(s => s.slotId === slotId), { status: 'submitted', entry }); return view }

  test('a lost reply keeps the words and asks again without submitting twice', { tag: '@once' }, async ({ page }) => {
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

  test('Submit all sends only ready assignments and leads the host to review', async ({ page }) => {
    const table = await serveBracket(page, buildDraft(), { answer(action, payload, view) {
      if (action !== 'submit_slot') return view
      return submitted(view, payload.slotId, { id: payload.slotId, ...payload.work })
    } })
    const all = button(page, 'Submit all')
    await expect(all).toBeDisabled()
    await page.getByPlaceholder(/Name a place/).fill('Ice rink')
    await all.click()
    await button(page, 'Review submissions', false).click()
    expect(table.asked('submit_slot').map(a => a.payload.work.name)).toEqual(['Half an Idea', 'Ice rink'])
    await expect(button(page, 'Review the field', false)).toHaveAttribute('aria-pressed', 'true')
  })

  test('Submit all retries only the unfinished slot after a lost reply', { tag: '@once' }, async ({ page }) => {
    const table = await serveBracket(page, buildDraft({ as: 'p1' }), { answer(action, payload, view) {
      if (action !== 'submit_slot') return view
      const next = submitted(view, payload.slotId, { id: payload.slotId, ...payload.work })
      if (payload.slotId !== 's4') return next
      // The server committed before the connection dropped. Repeating the ID reads that view.
      table.view = { ...next, _revision: next._revision + 1 }
      return 'lost'
    } })
    await page.getByPlaceholder(/Name a place/).fill('Ice rink')
    await button(page, 'Submit all').click()
    await expect(page.getByRole('alert')).toContainText('Could not confirm')
    await button(page, 'Submit all').click()
    await expect(page.getByText(/The host will review/)).toBeVisible()
    const requests = table.asked('submit_slot')
    expect(requests.map(a => a.payload.slotId)).toEqual(['s3', 's4', 's4'])
    expect(requests[2].requestId).toBe(requests[1].requestId)
  })

  test('someone typing is not interrupted when the table changes', { tag: '@once' }, async ({ page }) => {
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

  test('losing a race for the Block is explained and leaves the rest alone', { tag: '@once' }, async ({ page }) => {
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

  test('the host puts an entry, a sent back slot or a stalled one on the Block', async ({ page }) => {
    const table = await serveBracket(page, buildDraft(), { answer(_a, { slotId }, view) {
      const { kind } = view.draft.review.find(i => i.slotId === slotId)
      view.draft.review = view.draft.review.map(i => i.slotId === slotId ? { slotId, kind, status: 'open', approved: false } : i)
      view.draft.block.push({ slotId, kind })
      return view
    } })
    await button(page, 'Review the field', false).click()
    await button(page, 'Veto Tuesday').click()
    await button(page, 'Put the slot on the Block').click()
    await expect(page.getByRole('listitem', { name: 'Tuesday' })).toHaveCount(0)
    const waiting = page.getByRole('region', { name: 'Not in yet' })
    await expect(waiting.getByRole('listitem')).toHaveCount(2)
    await button(waiting, 'Put on the Block: Morgan’s combatant').click()
    await expect(waiting.getByRole('listitem')).toHaveCount(1)
    await expect(waiting).toContainText('Sent back')
    await button(waiting, 'Put on the Block: TheInfiniteStoryteller’s arena').click()
    await expect(waiting).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'The Block' }).getByRole('listitem')).toHaveCount(5)
    expect(table.asked('block_slot').map(a => a.payload)).toEqual([{ slotId: 'v3' }, { slotId: 'o1' }, { slotId: 'o2' }])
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
    const table = await serveBracket(page, buildOpening(), { answer: (_a, payload) => {
      const next = buildOpening(payload)
      next.opening.combatants.at(-1).bio = 'Long story. '.repeat(200)
      return next
    } })
    const before = await button(page, 'Next combatant').boundingBox()
    await button(page, 'Next combatant').click()
    await expect(page.getByRole('heading', { name: 'Tuesday' })).toBeVisible()
    expect(await button(page, 'Next combatant').boundingBox()).toEqual(before)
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

const STEVE = 'Grows on the north side of every argument.'
test.describe('A round', () => {
  const live = change => buildBracket({ decided: 4, live: true, ...change })

  test('live portrait drawing is offered to the owner', async ({ page }) => {
    await serveBracket(page, live({ as: 'p2' }))
    await button(page, 'More about Steve').click()
    await button(page, 'Draw Steve').click()
    await expect(page.locator('iframe[title="Eights Portrait Editor"]')).toBeVisible()
  })

  test('an owner rewrites a bio during the round and can back out', async ({ page }) => {
    const table = await serveBracket(page, live({ as: 'p2', you: { bios: { c8: { reach: 'original', version: 3, isPublished: false, bio: STEVE } } } }), { answer(_action, { combatantId, bio }, view) {
      view.rounds.find(r => r.id === 'r5').combatants.find(c => c.id === combatantId).bio = bio
      return view
    } })
    await button(page, 'More about Greg').click()
    await expect(button(page, 'Edit Greg')).toHaveCount(0)
    await button(page, 'More about Steve').click()
    await button(page, 'Edit Steve').click()
    const editor = page.getByRole('dialog', { name: 'Edit the bio of Steve' })
    await expect(editor.getByText(/updates your original/)).toBeVisible()
    await expect(button(editor, 'Save bio')).toBeDisabled()
    await editor.getByLabel('Bio').fill('Never mind this')
    page.once('dialog', dialog => dialog.accept())
    await button(editor, 'Cancel').click()
    await expect(editor).toHaveCount(0)
    expect(table.actions).toEqual([])
    await button(page, 'Edit Steve').click()
    await editor.getByLabel('Bio').fill('Learned to swim.')
    await button(editor, 'Save bio').click()
    await expect(editor).toHaveCount(0)
    await expect(page.getByText('Learned to swim.')).toBeVisible()
    expect(table.asked('edit_bio')[0].payload).toEqual({ roundId: 'r5', combatantId: 'c8', bio: 'Learned to swim.', from: STEVE, originalVersion: 3 })
  })

  test('a published original asks once, and cancelling keeps the words', async ({ page }) => {
    const table = await serveBracket(page, live({ as: 'p2', you: { bios: { c8: { reach: 'original', version: 3, isPublished: true, bio: 'Something newer.' } } } }))
    await button(page, 'More about Steve').click()
    await button(page, 'Edit Steve').click()
    const editor = page.getByRole('dialog', { name: 'Edit the bio of Steve' })
    await expect(editor.getByText(/saving replaces it: “Something newer.”/)).toBeVisible()
    await editor.getByLabel('Bio').fill('For everyone.')
    await button(editor, 'Save bio').click()
    await expect(editor.getByText(/your edit will be public/)).toBeVisible()
    await button(editor, 'Keep editing').click()
    await expect(editor.getByLabel('Bio')).toHaveValue('For everyone.')
    expect(table.actions).toEqual([])
    await button(editor, 'Save bio').click()
    await button(editor, 'Yes, save').click()
    await expect(editor).toHaveCount(0)
    expect(table.asked('edit_bio').map(a => a.payload)).toEqual([{ roundId: 'r5', combatantId: 'c8', bio: 'For everyone.', from: STEVE, originalVersion: 3, confirmed: true }])
  })

  test('an original changed elsewhere is not overwritten and the words stay', { tag: '@once' }, async ({ page }) => {
    await serveBracket(page, live({ as: 'p2', you: { bios: { c8: { reach: 'original', version: 3, isPublished: false, bio: STEVE } } } }), { answer(_action, _payload, view) {
      view.you.bios.c8 = { reach: 'original', version: 4, isPublished: false, bio: 'From the Workshop.' }
      return { refuse: 'stale', message: 'Your original changed while you were writing.', next: view }
    } })
    await button(page, 'More about Steve').click()
    await button(page, 'Edit Steve').click()
    const editor = page.getByRole('dialog', { name: 'Edit the bio of Steve' })
    await editor.getByLabel('Bio').fill('Written blind')
    await button(editor, 'Save bio').click()
    await expect(editor.getByRole('status')).toContainText('Your original changed')
    await expect(editor.getByLabel('Bio')).toHaveValue('Written blind')
    await expect(button(editor, 'Save bio')).toBeDisabled()
    page.once('dialog', dialog => dialog.accept())
    await button(editor, 'Cancel').click()
    await button(page, 'Edit Steve').click()
    await expect(editor.getByText(/From the Workshop/)).toBeVisible()
  })

  test('words written while the round ended stay on screen to copy', { tag: '@once' }, async ({ page }) => {
    const table = await serveBracket(page, live({ as: 'p2', you: { bios: { c8: { reach: 'original', version: 3, isPublished: false, bio: STEVE } } } }))
    await button(page, 'More about Steve').click()
    await button(page, 'Edit Steve').click()
    const editor = page.getByRole('dialog', { name: 'Edit the bio of Steve' })
    await editor.getByLabel('Bio').fill('Almost made it')
    await table.update({ ...buildBracket({ decided: 5, as: 'p2' }) })
    await expect(editor.getByText(/This round is over/)).toBeVisible()
    await expect(editor.getByLabel('Bio')).toHaveValue('Almost made it')
    await expect(button(editor, 'Save bio')).toBeDisabled()
  })

  test('a player votes, changes their mind and withdraws', async ({ page }) => {
    const table = await serveBracket(page, live({ as: 'p1' }), { answer: (_a, { combatantId }, view) => ({ ...view, you: { ...view.you, pick: combatantId } }) })
    await button(page, 'Vote for Steve').click()
    await expect(page.getByText('Your pick is in.', { exact: false })).toBeVisible()
    await button(page, 'Your pick: Steve').click()
    await expect(page.getByText('Your pick is in.', { exact: false })).toHaveCount(0)
    expect(table.asked('pick').map(a => a.payload)).toEqual([
      { roundId: 'r5', voteNumber: 1, combatantId: 'c8' }, { roundId: 'r5', voteNumber: 1, combatantId: null }])
  })

  test('a vote for a round that has moved on is refused in words', { tag: '@once' }, async ({ page }) => {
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

  test('changing back after a lost reply sends a new vote', { tag: '@once' }, async ({ page }) => {
    let isLost = true
    const table = await serveBracket(page, live({ as: 'p1' }), { answer(_a, { combatantId }, view) {
      if (isLost) { isLost = false; return 'lost' }
      return { ...view, you: { ...view.you, pick: combatantId } }
    } })
    await button(page, 'Vote for Steve').click()
    await expect(page.getByRole('alert')).toContainText('Could not confirm that')
    await button(page, 'Vote for Greg').click()
    await expect(button(page, 'Your pick: Greg')).toBeVisible()
    await button(page, 'Vote for Steve').click()
    await expect(button(page, 'Your pick: Steve')).toBeVisible()
    expect(table.asked('pick').some(a => a.isRepeat)).toBe(false)
  })

  test('a slow reaction does not swallow a vote', { tag: '@once' }, async ({ page }) => {
    const table = await serveBracket(page, live({ as: 'p1' }))
    let release
    const held = new Promise(resolve => { release = resolve })
    await page.route('**/rpc/eights_bracket_act', async route => {
      if (route.request().postDataJSON().p_action === 'react') await held
      await route.fallback()
    })
    await page.locator('.matchup').getByRole('button', { name: 'More about Steve' }).click()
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

  test('a preview that has gone stale must be read again', { tag: '@once' }, async ({ page }) => {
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

  for (const [who, as] of [['the host takes it back', 'p0'], ['the writer finishes it', 'p3'], ['the writer passes it back', 'p3']]) test('arena writing still open after the final: ' + who, { tag: '@once' }, async ({ page }) => {
    const view = review([])
    view.you = { ...view.you, id: as, isHost: as === 'p0', canHost: as === 'p0', writing: as === 'p3' ? [{ roundId: 'r15', kind: 'arena' }] : [] }
    view.rounds[14].arenaEvolutionPending = { writerId: 'p3' }
    const table = await serveBracket(page, view, { answer(_a, _p, next) { delete next.rounds[14].arenaEvolutionPending; next.you.writing = []; return next } })
    if (as === 'p0') {
      await expect(page.getByText(/June is writing what .* became/)).toBeVisible()
      await expect(button(page, 'Publish championship')).toBeDisabled()
      await button(page, 'Take it back').click()
      await expect(button(page, 'Publish championship')).toBeEnabled()
      expect(table.asked('take_back')[0].payload).toEqual({ roundId: 'r15', kind: 'arena' })
      return
    }
    await page.getByLabel('New name').fill('Somewhere Else Entirely')
    if (who.includes('finishes')) await button(page, 'Confirm arena evolution').click()
    else { page.on('dialog', dialog => dialog.accept()); await button(page, 'Pass it back').click() }
    await expect(page.getByLabel('New name')).toHaveCount(0)
    expect(table.actions.map(a => a.action)).toEqual([who.includes('finishes') ? 'write_arena_evolution' : 'decline_writing'])
  })

  test('the host can leave out an award a correction changed', { tag: '@once' }, async ({ page }) => {
    const table = await serveBracket(page, review([{ type: 'memorable_combatant', awardId: 'w1', flagged: true }]), {
      awards: { w1: award('w1', { result: [{ id: 'c0', name: 'Moss' }] }) }, answer(_a, _p, view) { view.championship.awards = []; return view } })
    await expect(button(page, 'Publish championship')).toBeDisabled()
    await button(page, 'Leave this award out').click()
    await expect(button(page, 'Publish championship')).toBeEnabled()
    await expect(button(page, 'Open the vote for Most memorable combatant')).toBeVisible()
    expect(table.asked('clear_flag')[0].payload).toEqual({ type: 'memorable_combatant', discard: true })
  })

  test('publishing asks once and lands on the championship', async ({ page }) => {
    const table = await serveBracket(page, review([]), { answer: (_a, _p, view) => ({ ...view, phase: 'ended', endedReason: 'published' }) })
    await button(page, 'Publish championship').click()
    await expect(page.getByRole('dialog', { name: 'Publish this championship?' })).toBeVisible()
    await button(page, 'Never mind').click()
    await button(page, 'Publish championship').click()
    expect(table.actions).toEqual([])
    await button(page, 'Publish').click()
    await expect(page.getByRole('region', { name: 'Champion', exact: true })).toContainText('The Big Moss, Again')
    await expect(button(page, 'Correct a round')).toHaveCount(0)
  })

  test('Go to publishing scrolls to the host actions without sending anything', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const table = await serveBracket(page, review([]))
    await button(page, 'Go to publishing').click()
    await expect(button(page, 'Publish championship')).toBeInViewport()
    await expect(page.getByRole('group', { name: 'Publishing' })).toBeFocused()
    expect(table.actions).toEqual([])
  })

  test('a player reads the result but cannot change or publish it', async ({ page }) => {
    await serveBracket(page, { ...review([]), you: { id: 'p1', role: 'player', isHost: false, canHost: false, pick: null, writing: [] } })
    await expect(page.getByText('Waiting for the host to publish.')).toBeVisible()
    for (const name of ['Go to publishing', 'Publish championship', 'Correct a round', 'Open the vote']) await expect(button(page, name, false)).toHaveCount(0)
  })

  test('an early end is kept and the host can pick it up again', async ({ page }) => {
    await serveBracket(page, { ...buildBracket({ decided: 5 }), phase: 'ended', endedReason: 'early' }, { answer: () => buildBracket({ decided: 5 }) })
    await expect(page.getByText('5 of 15 rounds were decided.', { exact: false })).toBeVisible()
    await button(page, 'Reopen this bracket').click()
    await button(page, 'Reopen it').click()
    await expect(button(page, 'Start Opening round 6')).toBeVisible()
  })

  test('a lobby an admin closed has nothing to reopen', { tag: '@once' }, async ({ page }) => {
    await serveBracket(page, { ...lobby, phase: 'ended', endedEarly: true, endedByAdmin: true })
    await expect(page.getByRole('heading', { name: 'Ended early' })).toBeVisible()
    await expect(button(page, 'Reopen this bracket')).toHaveCount(0)
  })

  test('the host’s JSON copy of an unfinished draft holds only the public record', { tag: '@once' }, async ({ page }) => {
    await serveBracket(page, { ...buildDraft(), phase: 'ended', endedReason: 'early', stoppedIn: 'draft' })
    await page.evaluate(() => history.replaceState({ eights: { page: 'history-room', id: 'BRKT', index: 1 } }, ''))
    await page.reload()
    const download = page.waitForEvent('download')
    await button(page, 'JSON').click()
    const text = await readFile(await (await download).path(), 'utf8')
    expect(JSON.parse(text)).toMatchObject({ code: 'BRKT', endedReason: 'early', settings: { fieldSize: 16 } })
    for (const secret of ['Tuesday', 'The Laundromat', 'Half an Idea', '"review"', '"you"']) expect(text).not.toContain(secret)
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
