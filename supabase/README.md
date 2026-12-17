# Eights database

Use Node 24.22.0 or later in the 24.x line, `npm ci` and Docker. The active migrations start with [the PostgreSQL 17 baseline](migrations/20261217000000_fresh_install.sql). Apply it once to an empty Supabase project. The previous 61 steps remain in Git history. Files in `legacy-migrations/` are historical references only. Future changes should add timestamped migrations.

For hosted setup, see the [fresh deployment checklist](../docs/deployment.md). Keep the admin secret and service role out of the frontend.

## Local development

Run `npm run supabase:start` and use the local API URL and anon key in the frontend's `.env.local`. Set a separate five-digit `ADMIN_PIN` in `supabase/functions/.env` for local admin actions. Use `npm run supabase:stop` when finished. An existing Docker volume keeps its old schema. Use an empty project for a fresh installation. No data migration is provided.

## Verification

- `npm run test:schema` applies all active migrations in order to a temporary PostgreSQL 17 container. It exercises game rules, ownership, permission checks and publication membership.
- `npm run test:stack` starts an isolated local Supabase project on ports 55320–55329 and 8183. It supplies a temporary admin PIN, runs the API and authority suites, and discards that test project. Allow time for Docker downloads and real host and helper absence intervals.
- To run the suites separately against an existing **local test database**, set `SUPABASE_URL` and `SUPABASE_ANON_KEY` from local status. Match `EIGHTS_TEST_ADMIN_PIN` to the admin functions' `ADMIN_PIN`. Run `npm run test:supabase` and `npm run test:authority`. These create test records. Without the admin PIN, the first suite skips admin checks and the second refuses to run.

Eights uses its own verified sessions for guests and PIN accounts. The Auth test checks that a Supabase anonymous sign-in cannot impersonate a player or grant administrative access. Room updates, votes and awards use the Realtime publication. Live multi-device testing remains in the [revival checklist](../docs/revival-remaining-work.md).
