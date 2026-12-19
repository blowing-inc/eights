# Eights database

Use Node 24.22.0 or later in the 24.x line, `npm ci` and Docker. The active migrations start with [the PostgreSQL 17 baseline](migrations/20261217000000_fresh_install.sql). Apply the migrations in order to an empty Supabase project. The previous 61 steps remain in Git history. Files in `legacy-migrations/` are historical references only. Future changes should add timestamped migrations.

For a local project already on the December 17 baseline, apply pending migrations with `npx supabase migration up --local` while the stack is running. The [resolved round stats migration](migrations/20261218000000_resolved_round_stats.sql) changes future scoring without rewriting saved rooms. Use the matching `admin-action` Edge Function and client together.

## Checking combatant stats

Between games, open **Admin > Stats > Scan for discrepancies**. Review changes before applying. The scan compares The Cast with retained game history and skips Dev mode and unresolved rounds. Deleted game history cannot contribute to the totals. Back up the database before correcting a hosted game.

Repairs apply one combatant at a time. The client checks the preview again before applying and rescans afterward. If an update fails or a count changes during repair, earlier confirmed corrections remain in place. Scan again to review the remainder.

For hosted setup, see the [fresh deployment checklist](../docs/deployment.md). Keep the admin secret and service role out of the frontend.

## Portraits

The [portraits migration](migrations/20261218020000_combatant_portraits.sql) adds a public list of submitted images, private tables for editable drawings and two Storage buckets. It also adds `serverResolvedAt` to each round as its result is saved, so a past round is matched to its portrait on the database clock and not on a player's device. It needs no backfill: rounds resolved earlier are left unchanged and count as older than every portrait. Deploy the `portraits` and `admin-action` functions with it.

- Every read or save of a drawing goes through the `portraits` function. It checks the Eights session and the owner on the combatant's own record each time. Room roles grant nothing.
- `portrait-drawings` is private and has no Storage policies. Only the function can issue links to it, and they expire. `portraits` is public, with random file names and no listing. Files never change.
- Files no longer in use are queued in the same transaction that replaces them, then deleted. Each save also clears uploads abandoned for a day. A failed deletion stays queued for the next one.
- A player can start 20 saves in 10 minutes and 150 in a day.
- To remove an image, open **Admin > Combatants**, search, and choose **Remove portrait**. The previous image returns. Browsers and the CDN may keep a copy for a while.

## Local development

Run `npm run supabase:start` and use the local API URL and anon key in the frontend's `.env.local`. Set a separate five-digit `ADMIN_PIN` and a random `ADMIN_SIGNING_SECRET` (32 bytes encoded as hex) in `supabase/functions/.env` for local admin actions. Use `npm run supabase:stop` when finished. An existing Docker volume keeps its old schema. Use an empty project for a fresh installation. No data migration is provided.

## Verification

- `npm run test:schema` applies all active migrations in order to a temporary PostgreSQL 17 container. It exercises game rules, ownership, permission checks and publication membership.
- `npm run test:stack` starts an isolated local Supabase project on ports 55320–55329 and 8183. It supplies a temporary admin PIN, runs the API and authority suites, and discards that test project. Allow time for Docker downloads and real host and helper absence intervals.
- `npm run test:portraits` starts the same isolated project with Storage included. It runs the portrait API checks in `scripts/test-portraits.js` and the live drawing tests in `browser/portraits.storage.js`. It uses the same ports, so run one stack at a time.
- To run the suites separately against an existing **local test database**, set `SUPABASE_URL` and `SUPABASE_ANON_KEY` from local status. Match `EIGHTS_TEST_ADMIN_PIN` to the admin functions' `ADMIN_PIN`. Run `npm run test:supabase` and `npm run test:authority`. These create test records. Without the admin PIN, the first suite skips admin checks and the second refuses to run.

Eights uses its own verified sessions for guests and PIN accounts. The Auth test checks that a Supabase anonymous sign-in cannot impersonate a player or grant administrative access. Room updates, votes, awards and submitted portraits use the Realtime publication. Private drawings must never be added to it. Live multi-device testing remains in the [revival checklist](../docs/revival-remaining-work.md).
