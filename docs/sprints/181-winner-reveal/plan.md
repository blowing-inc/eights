# Plan: winner reveal

Level 2 under [the testing policy](../../testing.md): a shared component changes, with no new dependency or schema.

1. **Detect** — `resultEvents.js` (pure, unit tested), `catchUp.js` marks reads made on connecting, `App.jsx` compares rooms and announces the result.
2. **Lay out** — `matchupDepth`, `coverflowOrder` and `coverflowPlace` in `matchup.js`, drawn by `MatchupGrid.jsx` and `Round.css`.
3. **Move** — `resultReveal.js` measures each card before and after the page changes, and Motion draws it from the first place to the second. `motionPresets.js` holds the timings.
4. **Prove** — `browser/result-reveal.pw.js`, updated result tests and reference screenshots.

**Why the page changes first.** Classic replaces the whole voting screen when a round resolves, so no component lives long enough to animate itself across. Updating first also means that an interrupted or missing reveal is already on the right screen.
