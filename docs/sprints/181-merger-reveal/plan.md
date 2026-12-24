# Plan: merger reveal

Level 2 under [the testing policy](../../testing.md).

1. **Card** — `mergedCombatant` and `matchupDepth` in `matchup.js`, drawn by `MatchupGrid.jsx`. `RoundRecord.jsx` opens it and stops repeating its bio in the story.
2. **Reveal** — `mergeCards` in `resultReveal.js`, with timings in `motionPresets.js`.
3. **Prove** — unit tests for the card's rules, `browser/result-reveal.pw.js` for the movement, and new reference screenshots.
