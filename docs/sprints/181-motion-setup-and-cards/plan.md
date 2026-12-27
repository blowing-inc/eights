# Plan: motion setup and expanding cards

**Level 3**, because it adds a dependency and changes how the build splits files. It also changes a shared round component and the account menu. It touches no saves, sessions, permissions or schema.

Read with the [spec](spec.md) and [notes](notes.md). Checks are the numbered acceptance checks in the spec.

## Loading Motion

**Chosen: `animate` from `motion/mini`, in its own file, requested once a matchup is on screen.**

Sizes are from a minified Vite build of each import alone, gzipped, with React excluded:

| Option (`motion` 15.0.3) | Gzip bytes | Fit |
|---|---:|---|
| **`animate` from `motion/mini`** | **3,186** | Drives `--open`. Used in this stage. |
| The same with `animateSequence` and `spring` | 6,508 | Enough for stages 2 and 3 |
| `animate` from `motion` | 29,313 | Works the same here |
| `LazyMotion` with one `m` element | 5,842 | Must be in the table's own file, and does nothing until its features load |
| `domAnimation` alone | 30,704 | The features `LazyMotion` would load |
| `LazyMotion`, `m` and `domAnimation` | 33,557 | |
| `domMax` alone | 46,998 | Only for `layout` and drag, which the design rejects |
| The ordinary `motion` component | 56,132 | |

`LazyMotion` loses because Eights needs none of what it adds: exit, layout, gestures or variants. It would also put `m` elements inside the cards. The design expected `domAnimation`, but something smaller works. The later reveals run on elements that stay mounted, so a mini sequence with `translate`, `scale`, `rotate`, `opacity` and `spring` covers them. If a later stage does need `m` elements, only `motionEngine.js` and that component change.

**In the build.** A trial build of this app with the full stage 2 and 3 set, 6,508 bytes:

| | `runtime` chunk | Motion |
|---|---:|---|
| Today's `vite.build.js` | 132,542 | Inside `runtime`, so it loads at startup |
| Split as below | 126,192 | Its own file, not preloaded by `index.html` |

So startup should stay near 167,570 of 185,000 bytes, and a session should grow from 199,494 by about 3,200 plus this stage's own code. Report the real `test:perf` figures in the PR.

- `src/motionEngine.js` is the only file that imports the package. It re-exports `animate`.
- `vite.build.js` leaves `motion`, `framer-motion`, `motion-dom` and `motion-utils` out of the `runtime` group:

  ```js
  test: /[\\/]node_modules[\\/](?!(?:motion|framer-motion|motion-dom|motion-utils)[\\/])/
  ```

- `onDemand(() => import('./motionEngine.js'))` runs after a `MatchupGrid` mounts, unless the choice is Off. It is not part of `classicTable.js`. The table never waits for it, a failure is caught, and the next grid tries again. Until it resolves, cards open immediately.

**Tried in Chromium, Firefox and WebKit** on a throwaway page with today's CSS:

- `--open` needs `@property --open { syntax: '<number>'; inherits: true; initial-value: 0 }` in `Round.css`. Without it the browser flips the value halfway instead of moving it. A browser that lacks `@property` gets that snap and the same final card.
- A second `animate` call starts from the current value with no jump (0.584 before and after). A replaced animation does not report that it finished. Ten quick calls end at the last target with no animations left.
- The value runs on the browser's own clock, so a busy phone drops frames rather than running late.
- **One correction to the design's CSS.** The details' padding and border cannot shrink below 13px, and their margin adds 12px, so the row would jump by 25px at the first and last frame. While moving, take the margin, padding and border off `.matchup-details` and put the padding and border on `.matchup-details-row`. The surface and grid heights then matched today's closed and open cards exactly in all three browsers, beside a closed, shorter or taller neighbor.

## Settling motion in the suites

Off is the switch, so no test-only code ships. `browser/motion.js` exports a helper that builds a Playwright `storageState` holding a motion choice, and `playwright.config.js` uses it to choose **Off** for every suite except `test:perf`. A trial confirmed that `page` and `browser.newContext()` both inherit it.

- Contexts that set their own `storageState` do not inherit it: `live-fixtures.js` and one page in `portraits.storage.js`. Add the choice there.
- Tests of movement opt in with `test.use({ storageState: motion('full') })`.
- `test:perf` stays on the default, so its session size includes Motion. Its `stats` time may rise by up to 280 ms, because Playwright waits for the card to stop moving before it presses a button inside it.
- `mini` uses the browser's own animations, so a test can pause one through `getAnimations()` and set its time. That checks a halfway state without a delay.

**Specs that open cards today:** `matchup.pw.js`, `results.pw.js`, `portraits.pw.js`, `brackets.pw.js`, `table.visual.js`, `table.perf.js`, `game.live.js`, `resilience.live.js` and `portraits.storage.js`. They should pass on Off without edits to their steps.

**Specs that use the account menu:** `navigation.pw.js` expects Tab to reach Log in first, which now comes after the Motion group. `workshop.pw.js`, `draw-first.pw.js`, `table.visual.js`, `bracket-recovery.live.js` and `portraits.storage.js` press Log in and should not change.

## Tasks

### 1. `motion-setting` — The Motion choice, the ticker and the test switch

**Files:** `src/motionPreference.js` and its test, `src/hooks/useMotionSetting.js` and its test, `src/components/MotionSetting.jsx`, `src/App.jsx`, `src/screens/HomeScreen.jsx`, `src/index.css`, `vite.config.js`, `CLAUDE.md`, `browser/motion.js`, `playwright.config.js`, `browser/live-fixtures.js`, `browser/portraits.storage.js`, `browser/navigation.pw.js`, `browser/table.visual.js` and new baselines.

- `resolveMotion(saved, deviceReduces)` is pure and returns the level and whether it follows the device. Add its file to the coverage list in `vite.config.js` and to the matching list in `CLAUDE.md`.
- The hook wraps one shared store over `localStorage` (`eights_motion`) and `matchMedia`. A choice stays in memory when storage throws. Give `useSyncExternalStore` a server snapshot and touch no browser API on import, or today's smoke tests fail.
- `MotionSetting` follows the design. `UserPill` renders it above Log in / Log out.
- The ticker scrolls on Full only. Replace the `prefers-reduced-motion` rule with one driven by the setting.
- **A still ticker must be reachable by keyboard.** Its overflow scrolls sideways, and `test:a11y` fails the Home screen with `scrollable-region-focusable`. This gap exists today for anyone with reduced motion on. When still, give it `tabIndex={0}`, `role="region"` and a label. A trial with that passed.
- The menu baseline is taken with no saved choice, so it shows Full and `Following your device`.

**Tests:** unit tests for no value, each valid value, an unknown value, both device preferences and throwing storage. `navigation.pw.js` for keyboard and touch, tapping the followed option, Escape, a tap inside the group, reload, login and logout, a device change through `emulateMedia`, no request, and the ticker at each level. `test:visual` and `test:a11y` for the open menu, and the existing Home and Workshop screenshots unchanged.

**Covers:** 18–22, 25 and the setting's part of 17.

### 2. `motion-loading` — Add Motion outside the first download

**Files:** `package.json`, `package-lock.json`, `src/motionEngine.js`, `vite.build.js`, `src/hooks/useCardMotion.js` (loading only), `src/components/MatchupGrid.jsx`, `browser/table.perf.js`, `browser/matchup.pw.js`.

- Install `motion@^15.0.3`. Only `motion` is a new direct dependency. It brings `framer-motion`, `motion-dom` and `motion-utils`.
- The grid requests the engine on mount and carries `data-motion="full"` or `"reduced"` once it can move. Tests wait for that.
- `table.perf.js` fails if a script loaded before Join contains Motion, and if none has loaded by the end of the session. Look for text from Motion's code as well as the file name, so a chunking change cannot hide it.

**Tests:** `test:perf`. A `matchup.pw.js` test on Full blocks `**/src/motionEngine.js*`, then joins, opens a card and votes. `npm audit --audit-level=high`, `npm run test:coverage` and a build.

**Covers:** 1, 2, 4, 5 and the figures for 3.

### 3. `card-motion` — Cards that open, close and reverse

**Files:** `src/hooks/useCardMotion.js`, `src/components/MatchupGrid.jsx`, `src/components/MatchupGrid.test.jsx`, `src/components/Round.css`, `src/motionPresets.js`, `browser/card-motion.pw.js`.

- `openIds` stays the only source of truth and changes on the tap. `useCardMotion(open)` decides whether to move, and whether a closing card keeps its details mounted.
- Set "closing" during the same render that `open` turns false. In an effect it would be too late, because the details would already have unmounted.
- Start in a layout effect, so no frame shows the final size first. Compare with the last `open` value rather than a "has mounted" flag, so a first mount and `StrictMode` both settle.
- One `settle()` ends everything: cancel the animation and remove `data-moving`, `--open`, `--closed` and `--natural`. Finishing, unmounting, resizing and changing the setting all call it. A superseded animation must not.
- Measure again after any render while moving, which covers a late portrait, without calling `animate`.
- Closing details are `inert` from the tap and `hidden` after settling. On Reduced, only an opening card's details fade.
- `motionPresets.js` holds `cardOpen` and the reduced fade.

**Tests:** smoke tests that a starting-open card renders its details with no `data-moving`, and a closed one stays `hidden`. `card-motion.pw.js` on Full: a state between closed and open in each direction, the same resting box as on Off, reversing from a paused halfway point, ten quick taps, and `inert` at once. Then no intermediate box on Reduced and none at all on Off. `matchup.pw.js`, `results.pw.js` and `portraits.pw.js` still pass, and matchup baselines are unchanged.

**Covers:** 6, 7, 12, 13, 15, 17 and 26.

### 4. `card-motion-cases` — The table around a moving card

**Files:** `browser/card-motion.pw.js`, plus fixes in the task 3 files. Expect mostly tests.

- *Neighbors:* opening beside a closed, a shorter and a taller open card. Vote buttons stay level, the tapped card's top edge and the scroll position stay put, and nothing scrolls sideways or overlaps in any sampled frame.
- *Content:* none, some and all portraits, no bio, very long names and bios, two to six combatants, and 320px with a result, a `Then` label and three counts.
- *During the movement:* a vote and a reaction each register once, opening and closing cast none, and focus stays on the card's button. A room update and a late portrait do not restart it.
- *Leaving:* a new round, leaving the screen, resizing and changing the setting halfway. No console error, and no `data-moving` or inline values left.
- *Arriving:* a live result, reload, Review, history and a new Brackets vote start settled.
- *Hidden information:* repeat the leak check from `matchup.pw.js` on every sampled frame, with blind voting and anonymous combatants on.
- Results are announced as they are today.

**Tests:** `card-motion.pw.js` on `desktop` and `phone`, `matchup.pw.js`, `results.pw.js` and `brackets.pw.js`.

**Covers:** 8–11, 14, 16, 23 and 24, and completes 7 and 15.

### 5. `guide-and-demo` — Player guide, glossary and the recording

**Files:** `docs/user-guide.md`, `docs/glossary.md`. The recordings sit in this folder so the PR can show them, and go when the folder does.

- The guide gains the Motion setting and its three choices beside the keyboard controls. The glossary gains the setting and says it is per device, not a room setting.
- Record at 390px from fixtures: opening, closing and reversing a card, several open, with and without portraits, on Full, Reduced and Off, and changing the setting.
- Draft the PR's loading section from this plan and the measured figures, with the [detection write-up](notes.md#detecting-a-new-result-stages-2-and-3).

**Tests:** links, facts and copy checked against the app.

**Covers:** 3, 28 and 29.

## Final checks

Run once on the finished commit, one heavy suite at a time.

| Check | Why |
|---|---|
| `npm ci`, `npm audit --audit-level=high` | New dependency |
| `npm run lint`, `npm run test:coverage` | |
| `npm run deploy:check` | Builds, then does the dry run |
| `node scripts/check-release.js` | Dependency and build change |
| `npm run test:browser`, `test:visual`, `test:a11y`, all in full | Shared switch, shared CSS and build change |
| `npm run test:perf`, alone | Startup and session sizes |
| `npm run test:playthrough`, `npm run test:portraits` | Their fixtures change, and they open cards against a real server |
| `card-motion.pw.js` once in WebKit and Firefox | Both are in the browser image. Use a temporary config and do not commit it. Not a substitute for an iPhone. |
| `git diff --stat origin/main...HEAD` | Nothing in `supabase/` (check 27), and `CombatantCard.jsx` cannot reach Motion (check 5) |

**Skipped:** `test:stack`, `test:schema`, `test:brackets`, `test:integrity` and `test:authority`. No rule, save or permission changes.

**Left for the owner:** a real iPhone and a slower Android phone, with a short recording (check 30). If the slower phone stutters, shorten the movement before considering `layout`.

## Questions for the owner

None block the build. Two things to look at in the PR:

- The Home ticker follows the setting. When still, it becomes one extra Tab stop, which keyboard users need to read all of it.
- `CLAUDE.md` gains one file name in its list of covered modules.
