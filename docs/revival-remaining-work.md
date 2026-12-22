# Eights revival: remaining work

This is the handoff for the friends-only revival. No deployment or deletion of hosted services is authorized by this plan. The five-digit PIN is a convenience safeguard for a private group. See the [current priorities](mvp-roadmap.md#current-priorities) for ongoing playtesting and feature design.

## 1. Finish combatant ownership

Implemented locally. See the [checkpoint](#checkpoint) for test coverage and the original scope below.

- Restrict personal combatant creation, editing, and deletion to the verified owner, while retaining verified admin corrections and scoped Super Host curation.
- Preserve host-led play: the host may do the typing or delegate an evolution or merge to an eligible player. A merge can involve multiple users' creations; record the participating owners and designated author. Enforce these game actions on the server rather than treating them as unrestricted workshop edits.
- Prepare safe shared paths for round statistics and undo, MVP records, Hall of Fame actions, and restoring submitted combatants when a player is removed. Make related writes atomic or retry-safe, and surface failures.
- Test owner and non-owner sessions, host-authored and delegated outcomes, merges, guest creations, kicked players, and concurrent or failed writes before removing the old permissive paths.

## 2. Make awards and voting reliable

Implemented locally. The database opens room ballots with a revision check, opens season ballots on closure, and derives automatic awards from completed games. Verified participants can lock one pick or abstention per phase. The last submission or an authorized early close resolves the phase in the same transaction. Game hosts and active assistants manage MVP ballots. Series and season votes stay with the corresponding owner. Opening the Chronicles only reads awards.

Live check with two devices

- Link a guest who has voted to an existing account. Check that the lock follows the guest and prevents another pick. A later game must not add voters to an open season ballot.
- Pick different fighters simultaneously and confirm both choices survive. Resolve a draw and try a delegated evolution or merge.
- Tie an MVP nomination, reconnect during the runoff, and check that only lock status and your own choice appear. Tie again and check both winners in The Cast. Undo the round and confirm both MVP credits disappear.
- Try an early close and an all-abstention ballot. Transfer game host and verify that series and season controls stay with their owners. Check that repeat visits to the Chronicles show the same awards.
- Interrupt a submission, restore connectivity and refresh. Verify the saved lock status before retrying. Ordinary blind round picks remain hidden in the UI only. Individual award picks are protected by database policies until resolution.

## 3. Complete authority and recovery review

Implemented and checked locally. Run `npm run test:supabase` and `npm run test:authority` against local Supabase with the admin Edge Functions running. Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` from local status and match `EIGHTS_TEST_ADMIN_PIN` to the functions' local `ADMIN_PIN`. The authority test waits through real 60-second host and 30-second helper timeouts.

The checks cover guest recovery and linking, competing claims, restricted actions, host return, spectator status, Realtime handoff, series continuation, PIN reset and unchanged ownership. Host-issued links restore a full guest identity. [Room-scoped recovery](backlog.md#future-upgrade--room-scoped-guest-recovery) remains a future upgrade.

For the live playthrough in item 6:

- Rejoin during voting. Drop the host, race two Super Hosts after a minute and check the spectator notice. Resolve a round, then return the host and verify the helper loses controls.
- Transfer to a guest, register and resume on another device. Continue the series and check the original owners retain their controls.
- With a separate guest, redeem a link on a second device. Revoke it and check that only the original browser can still write from those two devices.

## 4. Finish fresh installation and upgrades

Verified locally on Node 24. The [fresh migration](../supabase/migrations/20261217000000_fresh_install.sql) replaces 61 steps. See [database setup](../supabase/README.md) for the isolated PostgreSQL and Supabase checks. CI runs the game, database and offline review checks separately. Hosted CI and actual PR commenting remain unverified.

`npm run test:review` uses a mocked SDK response. The PR workflow checks out the base commit for its script and lockfile, limits the diff to frontend code in `src/` and skips API calls without `OPENAI_API_KEY`. Set the optional repository variable `REVIEW_MODEL` to select a different model.

ESLint 10 uses `eslint-plugin-react-x`, `eslint-plugin-react-dom` and `eslint-plugin-jsx-a11y-x`. The missing-key rule now catches unkeyed fragments but may skip elements with spread props. Give mapped elements an explicit key even when spreading props.

Cloudflare Vite plugin 2 uses `cloudflare.config.ts` and the `cf` CLI. Run `npm run deploy:check` for a dry run. Confirm the account and custom domain before publishing. The production build still warns about the main bundle size.

## 5. Update documentation and operational handoff

Documentation updated. The [player guide](user-guide.md), in-game help and [glossary](glossary.md) describe the current rules. The [design backlog](backlog.md) preserves the draw and merge proposals and roadmap. The [deployment checklist](deployment.md) covers fresh setup, admin operations, backups and release verification. Hosted deployment and a recovery rehearsal remain operator tasks. No hosted services were changed.

## 6. Final verification and playthrough

See the [MVP roadmap](mvp-roadmap.md) for navigation, unsaved work and the remaining readiness checks.

**Live playtesting is underway.** At the Node 24.22.3 `mvp-precheck` checkpoint (off `e70aa2e`): lint, `test:coverage` (35 files, 1,295 tests, 99.66% line coverage on the configured pure modules), `test:review` (4/4), `npm audit` (0 vulnerabilities), and `npm run build` passed. Isolated PostgreSQL checks passed `test:schema` and `test:integrity` (38/38); `test:brackets` passed 87/88 with one pre-existing random-shuffle flake in `a host’s bracket-only bio does not get in its owner’s way` (`scripts/test-brackets.js:1647` when Round 1 of a 2-player 4-entry bracket pairs both host entries). Offline browser checks passed `test:browser` (390 passed, 6 skipped), `test:visual` (280 passed + 8/8 re-run after reverting a 1-char capitalization change in `WorkshopScreen.jsx:79`), `test:a11y` (74/74), and `test:perf` (6/6: `startupGzip` 167,570 / 185,000; `responseBytes` 41,016 / 60,000; `requests` 15 / 16). Isolated Supabase checks passed `test:stack` and `test:portraits` (API + 11/11 browser Storage tests); `test:playthrough` passed 25/26 with one pre-existing stale baseline (`browser/baselines/multiplayer/spectator.png`, 17-pixel diff on Lucide icons from `0ff7f22`). No hosted CI, backup restoration, or Cloudflare deployment was performed in this check.

### Automated browser rehearsal

See [browser and visual checks](../README.md#browser-and-visual-checks) for commands and screenshot review. The multiplayer run uses real local sessions in four Chromium profiles. It exercises three roster slots, spectator reactions, simultaneous picks, a host-written evolution, a delegated merge, temporary assistance, host return, MVP voting and completed-game history. The host leaves the room by returning to Home. Keep the physical network interruption, backgrounded phones, competing helpers, guest recovery, host transfer and series continuation in the human playthrough.

### Set up the table

Use separate browser profiles for the local rehearsal. Tabs in one profile share a seat. For separate devices, both the frontend and the Supabase API must be reachable from each device. A loopback address only works on the computer running Eights.

- **A** registers and hosts. Choose three slots, spectators, blind voting, draws, merges and evolutions.
- **B** registers. In **Admin → Users → Super Hosts**, grant B the role before joining. **C** joins as a guest. Use another registered Super Host to race B if available. Use a separate spectator profile.
- Keep an unused browser profile for recovery. See the [operator checklist](deployment.md#admin-quick-reference) for account tasks and [deployment prerequisites](deployment.md) before going online.

### Live playthrough

- [ ] Have B and C join at the same time. If a conflict appears, retry with the same code. Check one seat per person. Draft simultaneously, refresh after **Draft saved**, then lock in. Distinguish an autosave from a successful lock.
- [ ] In round one, vote together and let the spectator react. Interrupt one device's connection during a save. Confirm the warning, reconnect and check the saved state before retrying. Have A delegate a winning evolution.
- [ ] In round two, close all of A's game tabs. Before 60 seconds from the last heartbeat no helper should be able to act. After the next status refresh B chooses **Assist absent host**. Check that only one helper wins, the spectator sees the notice and the helper cannot end or transfer. Let B resolve the round.
- [ ] Return A through **My open lobbies**. Verify B loses control. Have C go offline. A sends C a private **Copy rejoin link**. Redeem once in the unused profile, try reuse, then revoke access. Check the recovered profile loses writes and C's original browser still works.
- [ ] A confirms **Transfer game host** to C. C starts round three. Select advancing combatants for a merge, choose a primary owner and delegate the writing. Register C in the same browser. Verify the host seat and the new form survive reconnect.
- [ ] Run the MVP vote. Check simultaneous picks, a runoff and undo as described in item 2. Finish the round again if undone. Choose **Next Game**, verify the completed game in The Chronicles and the lineage in The Cast, then check that A retains series controls in the next draft. Verify season and league ownership if used.
- [ ] With separate test identities, exercise PIN reset and admin guest consolidation. Record the room code, role, phase and expected versus observed behavior for any failure. Leave PINs, tokens and recovery links out of reports.

## Checkpoint

Room saves use verified sessions and revision checks. Temporary assistance, series ownership, atomic series transitions, arena ownership, and atomic evolution/merge saves have initial implementations and tests. Combatant ownership and award write restrictions are enforced. The multi-device playthrough still precedes deployment. Coverage measures the configured game-logic files.

Draft-player removal verifies the host and room revision and saves eligible registered players' submitted combatants in the same transaction. Existing combatants belonging to another player are not reattributed by this recovery operation.

Draft submission uses a verified owner-aware upsert: selecting another player's published combatant leaves its global owner and details unchanged.

MVP history is recorded during ballot resolution, including co-winners and final-phase vote shares. Undoing the final round removes that game's ballot and MVP credits. Round picks merge into the current matchup under a row lock.

Super Host combatant tags and Hall of Fame curation now use scoped, server-verified actions; they do not require unrestricted editing of someone else's combatant.

Round result statistics and undo update in the same database transaction as the room. The old public arbitrary-increment RPC is revoked. Integration tests cover wins, reactions, partial draws, merges, stale saves, and undo. Combatant inserts and personal edits now require the verified owner, sensitive game/curator fields cannot be changed through personal edits, and stashed deletion and membership cleanup are atomic. Integration tests cover a host-authored evolution and a merge delegated between players. Verify the remaining player-facing failure and concurrency scenarios in the live playthrough.

Workshop combatant creation and edits now save the combatant and its group memberships in one owner-verified transaction. Tests cover inaccessible or missing groups and confirm a failed save leaves the existing combatant and memberships intact. Separate-session API checks also exercise an owner accepting a delegated evolution after owner-only write policies are active. A simultaneous delegated-evolution test confirms one save succeeds, the other leaves no orphaned variant, and statistics update once. Local Edge Function tests verify that a valid admin can correct a combatant and an invalid admin token cannot.

Variant resolution now checks that the round is still awaiting a result, including when the host submits it. The merge and evolution buttons stay busy until their save finishes; a repeated resolution cannot create another variant.

When a guest links to an existing account in a game, the verified link now also transfers that guest's combatants and arenas referenced by that game, including evolutions and merges. It leaves other players' creations and unrelated guest creations alone; the admin history-link workflow remains available for the rest.
