# Plan

**Level 2** in `docs/testing.md`: new behavior on one page, from data already read. No schema, dependency or saved data.

**Base:** `main`. The open UI pass, PR 192, also changes `GlobalCombatantDetail.jsx`. This branch changes only its import, its one record read and one line of markup, so whichever merges second has a small conflict.

## 1. Work out the story

- **Files:** `src/gameLogic.js`, `src/gameLogic.test.js`
- Move the "does this game count" test out of `computeCombatantRivalries` into a small shared helper.
- Add `computeCombatantStory(rooms, combatantId)` beside it. It returns null with no resolved rounds, else `{ debut, best, end, current }`. Each moment holds its room and round, and a run also holds its length and last round.
- **Tests:** checks 1 to 8, missing times, side-by-side games and a round with a null result.

## 2. Read it once

- **Files:** `src/supabase.js`, `src/supabase.test.js`
- Add `getCombatantRecord(id)`. One read returns head-to-head and the story, or null when it fails. `getCombatantRoundHistory` calls it and keeps its current result, so the in-game sheet is untouched.
- **Tests:** checks 11 and 12.

## 3. Show it

- **Files:** new `src/components/CombatantStory.jsx` and its smoke test, `src/screens/GlobalCombatantDetail.jsx`, the smoke test list in `CLAUDE.md`
- Place it after the heritage sections. Rows open the existing game summary at that round.
- **Tests:** each ending in the spec's table, no section for null, debut only, no button on "Still going".

## 4. Prove it in a browser

- **Files:** new `browser/career-story.pw.js`
- Phone and desktop, with mocked reads. Open a Classic round and a Brackets round, go Back, fail the read, and check a guest and a long name at 320px.
- **Tests:** checks 9, 10, 12 and 13.

## 5. Words

- **Files:** `docs/glossary.md`, `docs/user-guide.md` if it describes the page, `docs/backlog.md`
- Define debut, run and Story. Trim the backlog note that this answers.

## Finished branch

- Lint, unit tests with coverage and a build
- `career-story.pw.js`, `navigation.pw.js` and `results.pw.js`
- An accessibility scan of the page in both themes
- Before and after pictures at 390px and 1440px
- Independent review of the whole diff

Live Supabase suites are not needed, because nothing is saved and no permission changes.
