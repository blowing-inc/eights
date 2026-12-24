# ⚔️ Eights

> The game of improbable battles.

Friends draft combatants, argue their case, vote and let the host settle each matchup. The Chronicles keep the results and the story. The Cast tracks the characters that emerge from play.

[Player guide](docs/user-guide.md) · [Glossary](docs/glossary.md) · [Fresh deployment checklist](docs/deployment.md) · [Live checks](docs/revival-remaining-work.md#6-final-verification-and-playthrough)

---

## Stack

- **Vite + React** — frontend
- **Supabase** — persistent storage (Postgres, free tier is plenty)
- **Cloudflare Pages and Workers** — static assets and single-page app routing

---

## Local setup

Use Node 24.22.0 or later in the 24.x line. The tested version is in `.nvmrc`. You also need a running container engine: Docker Desktop on Windows or macOS, or Docker or Podman on Linux.

From the repository root:

```bash
npm ci
npm run dev:setup
npm run dev
```

`dev:setup` starts a local Supabase, applies the migrations and connects the frontend to it. The first run downloads several images. Run it again whenever you need to start the stack. It keeps your data and any admin values you already set, and stops if the frontend points to a hosted project.

Open [http://localhost:5173](http://localhost:5173).

| Command | Effect |
|---|---|
| `npm run dev:seed` | Plays a small scripted set of sample games into the **local** database (players, series, live round, open lobby, draft, Workshop items). Refuses hosted URLs and never overwrites existing data |
| `npm run supabase:stop` | Stops the stack and keeps its data |
| `npm run supabase:reset` | Permanently deletes the **local** database and drawings, then applies the current migrations. Asks first and cannot target a hosted project |

Reset after migrations change, for example when switching branches. An existing local database keeps its old schema.

See [Supabase setup](supabase/README.md#local-development) for the local admin PIN, Podman notes and service checks.

---

## Cloudflare hosting

The shared [team-play-city-infra](https://github.com/blowing-inc/team-play-city-infra) project connects the eights Pages site to main. Cloudflare Pages sets CF_PAGES=1, so npm run build checks the configured Supabase backend and produces static files in dist. See the [deployment checklist](docs/deployment.md) for environment settings and verification.

### Separate Worker build

The Cloudflare Vite plugin builds Eights as a single-page app with static assets. `cloudflare.config.ts` defines the Worker name, compatibility settings and fallback routing. Build output and local state live in the ignored `.cloudflare/` directory.

- Run `npm run preview` to build and serve locally. Open a room link and refresh it to check routing.
- Run `npm run deploy:check` to build and validate the deployment without uploading. CI runs the same check with `--prebuilt` after building.
- For a future release, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in the build environment. Both values ship to browsers. The CI build reads the matching GitHub Actions secrets.
- Before publishing, verify the Cloudflare account, the `eights` Worker name and the intended domain. Check the shared `blowing-inc/team-play-city-infra` configuration for any existing Pages or DNS mapping for `eights.team-play.city`. The local build does not configure the domain.
- Set `EIGHTS_PROJECT_REF` alongside the matching public Vite URL and anon JWT in the release shell. Run `npm run release:check` for a read-only backend check, build and Cloudflare dry run. Once authorized, authenticate with `npx cf login` and run `npm run deploy` to repeat these checks and publish the checked build. CI does not publish.

---

## How to play

### Join and return

Enter a name to play immediately. The browser stores a server-issued guest session for up to 30 days. Register in that browser with a username and five-digit PIN to keep the identity and sign in elsewhere. No email is required. **My open lobbies** also lists active drafts, battles and votes.

The host can privately send a disconnected guest a one-use recovery link. It restores the whole identity across games. Use the spectator link for someone who just wants to watch. See [recovery and revocation](docs/user-guide.md#recovering-a-guest) before sharing.

### Run a game

1. Create a room and share the player code or invite link. Fill the roster and wait for **Draft saved** before leaving.
2. Start a round, hear everyone's case and confirm a winner or draw. The host can write an evolution or merge, or pass the writing to the appropriate player. Published originals and round snapshots preserve the lineage.
3. At game end, run the optional MVP ballot. Complete the game or continue the series with returning champions.

After 60 seconds without a host heartbeat, a participating Super Host can claim temporary assistance. The host keeps the seat and resumes control on return. **Transfer game host** is a confirmed handoff to a human player. Series, season and league ownership stays unchanged. See [host controls](docs/user-guide.md#host-controls-summary).

### Trust and visibility

This is a friends-only sandbox. The PIN and ownership checks protect writes. Room records, drafts, ordinary picks and stashed creations are readable through the public API. Blind voting and draft screens limit what the UI shows. Award choices have separate database protection until resolution. Keep secrets and sensitive personal details out of game content.

### Dev mode

Tap **🧪 Dev mode** on the home screen to run a solo game with two bot players. Bot votes don't count — you confirm winners yourself. Good for testing.

---

## Project structure

```
eights/
├── src/
│   ├── App.jsx           # Router, session management, top-level state
│   ├── gameLogic.js      # Core game logic: rounds, draft, bots, series standings
│   ├── bracketRules.js   # Brackets settings, winning paths and careers
│   ├── bracketStory.js   # Who won a bracket and its headline, small enough for startup
│   ├── deferred.js       # Downloads screens on demand and retries a failed download
│   ├── bracketsApi.js    # Brackets views and actions
│   ├── brackets/         # Brackets table, opening, tree and championship
│   ├── lineage.js        # Combatant ancestry, active-form resolution, evolution story
│   ├── awards.js         # Superlatives and computed achievements (read-only)
│   ├── narrative.js      # Ticker messages and player-facing flavor copy
│   ├── adminLogic.js     # Admin operations (unit-tested)
│   ├── supabase.js       # Supabase client + storage helpers
│   ├── export.js         # Data export utilities
│   ├── main.jsx          # React entry point
│   ├── index.css         # Global styles + CSS variables (light/dark)
│   ├── screens/          # Full-screen React components
│   └── components/       # Shared UI components
├── supabase/
│   ├── functions/        # Admin verification and corrections
│   └── migrations/       # Fresh Supabase installation
├── public/
│   └── sword.svg         # Favicon
├── .env.example          # Copy to .env.local and fill in your Supabase keys
├── index.html
├── cloudflare.config.ts  # Worker and SPA configuration
├── vite.config.js
└── package.json
```

Game logic is split across pure modules with no Supabase imports, no React, no side effects — all unit-testable in isolation. `gameLogic.js` owns core state transitions; `lineage.js` owns evolution and ancestry; `awards.js` computes achievements without mutating; `narrative.js` generates all player-facing copy. The database validates writes, revisions and authority.

---

## Running tests

Run `npm run test:coverage`, `npm run test:review`, `npm run lint`, `npm audit` and `npm run deploy:check`. With Docker running, use `npm run test:schema` and `npm run test:stack` for the [isolated database and service checks](supabase/README.md#verification).

`npm run test:integrity` plays seeded Classic games and compares saved records, awards and account consolidation with a separate tally. `npm run test:brackets` checks Brackets rules, secrecy, concurrent claims, corrections and publication in disposable PostgreSQL. The real API, Realtime and admin checks also run as part of `test:stack`; `test:playthrough -- brackets.live.js` exercises the multiplayer stories. `bracket-recovery.live.js` covers host loss in each phase, host transfer, competing devices, signing in, corrections across generations and resuming on another device.

### Reproducible game simulations

Run `npm test -- simulation` for 500 seeded two-game series. They also run under `npm test` and coverage. To replay a failure, use the seed printed in the test name, for example `npm test -- simulation -t "series seed 42$"`. The final dollar sign matches the end of the seed.

The simulation varies 2–8 players, 3–12 roster slots, rule switches, sitting out, draft retries, traps, round outcomes and undo. It checks the game logic against independently counted results, verifies which fighters and variants should publish, then follows the champions into a second draft and checks series history. These in-memory tests use no accounts or network. The multiplayer rehearsal below exercises the UI and actual database writes.

### Phone performance

Run `npm run test:perf` with Docker Desktop. Open `performance-results/table.md` for a comparison with the original build, or inspect `table.json` for each run's requests, action timings, script time and layout counts. CI saves both files in the **phone-performance** artifact. Run the browser suites one at a time because they share the Playwright output directories.

Each of three fresh Chromium sessions opens an invitation on a 390 x 844 viewport, rejoins Round 7, votes, opens Stats, confirms a winner and reveals Round 8. The fixture includes 40 prior games. Chromium runs with 4x CPU slowdown, 80 ms network latency and 8 Mbps down / 2 Mbps up. The offline Vite production preview shares the Cloudflare build's chunk settings. Simulated REST responses wait 80 ms. Realtime is stubbed. Action times include Playwright interaction overhead, so compare medians on the same machine. The separate multiplayer suite covers actual local Supabase and reconnects.

An invitation downloads only the join screen and what keeps the session, connection and recovery working. The Classic table, its records and its editors follow in the background once the first screen is up, and `sessionGzip` reports all JavaScript downloaded by the end of the run. A table that fails to download offers Try again and Reload without leaving the room.

The checks cap initial gzipped JavaScript at 185,000 bytes, uncompressed REST responses at 60,000 bytes and REST requests at 16 for this scenario. They also reject unfiltered room reads and more than two single-room reads. Payload sizes describe the fixture, not actual on-wire traffic. Keep the original measurements when adjusting budgets and explain the tradeoff in the change.

For a physical phone check, open a fresh invitation, rejoin after backgrounding the browser, vote, open Stats and reveal the next round. Check for missed taps or a long wait on either device. Repeat on a slower connection before publishing.

### Browser and visual checks

Run `npm run test:a11y` with Docker Desktop to scan the small dark phone and wide light desktop fixtures with axe-core. This uses the same interaction paths as the visual suite, including loading, failure and retry on Join, plus guest entry and setup. The Playwright report attaches findings for each state with the rule, target and failure details. CI runs this separately from pixel comparisons. The selected automated WCAG A and AA rules cover only part of accessibility. Check screen reader announcements, zoom, virtual keyboards and real touch input during the group playthrough.

Run `npm run test:browser` with Docker Desktop running. The first run builds a cached Linux image with the project Node version and Playwright's Chromium and fonts. The tests use a separate offline Vite server and simulated Supabase responses. They exercise Workshop navigation and registration on light desktop and dark phone layouts. They do not verify live accounts or multiplayer behavior.

Run `npm run test:playthrough` for the multiplayer rehearsal. It starts an empty, uniquely named local Supabase project, registers test accounts, grants Super Host roles through the admin functions and removes the project on exit. Run it separately from `test:stack` since both need the same local ports. Allow several minutes for startup and real host absence timers.

- `browser/game.live.js` plays a complete game with four independent Chromium sessions.
- `npm run test:playthrough -- mechanics.live.js` checks partial draws, undo and replay, three-parent merges, The Chronicles, The Cast, disabled options and a two-game heritage series with a trap and two generations of evolution. It verifies season standings in the browser and league completion through the owner API.
- `npm run test:playthrough -- resilience.live.js` runs just the recovery scenarios. They seed specific phases through the room RPC. They cover a missing lobby host, conflicting roster locks, four players joining, drafting, chatting and reacting at once, offline guest edits and retry, two helpers racing after 60 seconds, a second disconnect, and a helper save arriving after the host returns. They also exercise skipped evolution and merge requests and a spectator missing Realtime updates.
- The mobile test freezes and resumes a Chromium page. Keep real phone backgrounding, screen lock and switching networks on the manual playthrough checklist.

Run `npm run test:portraits` for drawing and saving portraits against real Storage. It draws with touch events on an emulated phone, submits during a vote, reopens the drawing in a second browser and checks conflicts, lost replies and recovery. It also needs the shared local ports. `browser/portrait-editor.pw.js` tests the [portrait editor](portrait-editor/README.md) on its own.

Open the most recent run with `npx playwright show-report`. The multiplayer report includes captures of changing screens such as the lobby, draft, temporary host, MVP ballot and game history. Stable views use saved reference images, with expected, actual and difference images for mismatches. Traces are enabled only for offline test failures to keep live session tokens out of traces. CI retains the multiplayer report and failed offline reports for seven days.

### Visual review gallery

Run `npm run test:visual`, then open `visual-gallery/index.html` directly in your browser. CI also provides a downloadable `visual-gallery` artifact. Extract the whole directory before opening it. Filter by phase, screen, width, theme or issues. Select a capture to enlarge it and switch between current, expected and difference images when a mismatch occurs. A failed navigation can stop a test before capture. Check the failure list and Playwright report for those cases.

The gallery runs the app against deterministic, offline fixtures. Chromium renders 320 × 568, 390 × 844, 768 × 1024 and 1440 × 900 in light and dark mode. The scenarios in `browser/table.visual.js` cover the lobby, draft, rounds, assistance, history, Workshop and administration. To focus on one scenario, try `npm run test:visual -- --project=small-dark -g "draft"`. Each run replaces the gallery index and Playwright report.

In addition to screenshot comparisons, the suite checks specified inputs, button states, page overflow, control overlap, text crossing controls, and covered control centers in the visible viewport. Editable text may scroll and some labels intentionally use ellipses. Review new baselines for readability, content errors and subtle clipping. Real keyboards, browser zoom, physical touch and different browser engines still need separate testing.

For intentional design changes, inspect the differences first. Append `-- --update-snapshots` to the relevant npm test command locally, review the changed PNGs under `browser/baselines/`, rerun without the flag and commit the accepted images with the change. Keep fixtures free of real credentials and player data.
