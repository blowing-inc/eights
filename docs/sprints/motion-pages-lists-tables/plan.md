# Plan: motion for pages, lists and the table

**Level 3** under [the testing policy](../../testing.md), because it touches navigation and every live room update. Base: `181-merger-reveal`.

## Approach

An earlier unfinished patch used the browser's View Transitions. This plan does not. There, the browser runs the update a moment later, so a tap or a live room update would wait for the animation. The reveals already update first and then draw each thing from its old place with Motion. This extends that to the rest of the site, so everything shares one way to start, stop and clean up. The cost is that whatever leaves simply disappears, with no exit of its own.

## Tasks

1. **Share the mover.** Move `play`, `endReveal` and the wake check out of `resultReveal.js` into `src/moves.js`, with a general "record places, update, move" step. Add the new timings to `motionPresets.js`. The reveals must not change.
   *Proof:* `result-reveal.pw.js` and `card-motion.pw.js` pass untouched.
2. **Name what changed.** Add `tableChange(before, after)` to `resultEvents.js`. It returns `result`, `step`, `undo`, `seats` or nothing, and is built on `newResult`.
   *Proof:* unit tests for Classic, Brackets, a correction, several changes at once and a first look. Checks 6–8.
3. **Table and seats.** Use it in `setRoom` in `App.jsx`. Mark the seats in `LobbyScreen`, `DraftScreen`, `BracketsLobby` and `BracketsDraft`.
   *Proof:* a new `browser/page-motion.pw.js`. Checks 6–10.
4. **Lists.** Keep the old entries until the new ones arrive and drop stale replies in `ArchiveScreen`, `PlayersScreen`, `PlayerProfile` and `JoinRoom`, then move them.
   *Proof:* browser tests with replies held back and out of order. Check 5.
5. **Pages.** Start the move in `navigation.js`, after its leave checks. Carry the portrait from The Cast. Load Motion once the first page has settled.
   *Proof:* `navigation.pw.js` passes untouched, plus new tests. Checks 1–4 and 12.
6. **Docs.** Add the names to the `eights-motion` skill once PR 190 merges. Until then, list them in the PR.

Each task is one commit, so any of them can be dropped.

## Risks

- A page that is being moved can briefly misplace a bar pinned to the screen. Move the content and never the bar, and check the phone layouts.
- The page scrolls to the top when a round changes. Measure after that, or cards start from the wrong place.
- The four PRs below are still open. A change there has to be merged up into this branch.

## Checks for the finished branch

Lint, `test:coverage`, a build, `test:perf`, and the full `test:browser`, `test:visual` and `test:a11y`. Then `test:stack` and `test:playthrough` if this environment can run them, or record them as not run. Recordings at phone size go in the PR. A real phone, Safari and a screen reader remain the owner's checks.
