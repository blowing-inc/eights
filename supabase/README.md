# Eights database

Use Node 24.22.0 or later in the 24.x line, `npm ci` and Docker. The active schema starts with a single [PostgreSQL 17 MVP baseline](migrations/20261222000000_mvp_baseline.sql) consolidating all pre-MVP migrations. Apply it once to an empty Supabase project. Previous migrations remain in Git history, and files in `legacy-migrations/` are historical references only. Future changes should add timestamped migrations after the baseline.

Use the matching `admin-action` and `portraits` Edge Functions with the client.

## Checking combatant stats

Between games, open **Admin > Stats > Scan for discrepancies**. Review changes before applying. The scan compares The Cast with retained game history and skips Dev mode and unresolved rounds. Deleted game history cannot contribute to the totals. Back up the database before correcting a hosted game.

Repairs apply one combatant at a time. The client checks the preview again before applying and rescans afterward. If an update fails or a count changes during repair, earlier confirmed corrections remain in place. Scan again to review the remainder.

For hosted setup, see the [fresh deployment checklist](../docs/deployment.md). Keep the admin secret and service role out of the frontend.

## Portraits

The MVP baseline includes the portraits schema: a public list of submitted images, private tables for editable drawings and two Storage buckets. It also stamps `serverResolvedAt` on each round as its result is saved, so a past round is matched to its portrait on the database clock and not on a player's device. Deploy the `portraits` and `admin-action` functions with it.

- Every read or save of a drawing goes through the `portraits` function. It checks the Eights session and the owner on the combatant's own record each time. Room roles grant nothing.
- `portrait-drawings` is private and has no Storage policies. Only the function can issue links to it, and they expire. `portraits` is public, with random file names and no listing. Files never change.
- Files no longer in use are queued in the same transaction that replaces them, then deleted. Each save also clears uploads abandoned for a day. A failed deletion stays queued for the next one.
- A player can start 20 saves in 10 minutes and 150 in a day.
- To remove an image, open **Admin > Combatants**, search, and choose **Remove portrait**. The previous image returns. Browsers and the CDN may keep a copy for a while.

## Local development

Run `npm run dev:setup` from the repository root. See [Local setup](../README.md#local-setup) for the everyday commands, including the reset that applies changed migrations.

### Local admin PIN

Setup writes a random `ADMIN_PIN` and `ADMIN_SIGNING_SECRET` to `supabase/functions/.env`. Open that file to find the PIN. Git ignores it, and setup never prints the values or gives them to the frontend.

These values are only for your computer. Never put hosted values in that file, reuse the local ones in a hosted project or upload it with `supabase secrets set --env-file`. Hosted secrets are set separately in the [deployment checklist](../docs/deployment.md#3-configure-secrets-and-admin-functions).

After editing the file, run `npm run supabase:stop`, then `npm run dev:setup`.

### Docker and Podman

- Setup uses Docker when the `docker` command exists, and otherwise uses Podman. Podman needs no socket, alias or extra package. Use the npm commands rather than `npx supabase start`, because they work around two Podman problems described in `scripts/podman/`.
- The test runners below call `docker` directly. To run them on Podman, first run this in the same shell from the repository root:

  ```bash
  export PATH="$PWD/scripts/podman:$PATH" CONTAINERS_CONF_OVERRIDE="$PWD/scripts/podman/containers.conf"
  ```

- The containers listen on every network interface with well-known development keys. Use a trusted network or a firewall, and keep real data out of the local stack.

## Verification

- `npm run test:schema` applies all active migrations in order to a temporary PostgreSQL 17 container. It exercises game rules, ownership, permission checks and publication membership.
- `npm run test:stack` starts an isolated local Supabase project on ports 55320–55329 and 8183. It supplies a temporary admin PIN, runs the API and authority suites, and discards that test project. Allow time for Docker downloads and real host and helper absence intervals.
- `npm run test:portraits` starts the same isolated project with Storage included. It runs the portrait API checks in `scripts/test-portraits.js` and the live drawing tests in `browser/portraits.storage.js`. It uses the same ports, so run one stack at a time.
- To run the suites separately against an existing **local test database**, set `SUPABASE_URL` and `SUPABASE_ANON_KEY` from local status. Match `EIGHTS_TEST_ADMIN_PIN` to the admin functions' `ADMIN_PIN`. Run `npm run test:supabase` and `npm run test:authority`. These create test records. Without the admin PIN, the first suite skips admin checks and the second refuses to run.

Eights uses its own verified sessions for guests and PIN accounts. The Auth test checks that a Supabase anonymous sign-in cannot impersonate a player or grant administrative access. Room updates, votes, awards and submitted portraits use the Realtime publication. Private drawings must never be added to it. Live multi-device testing remains in the [revival checklist](../docs/revival-remaining-work.md).
