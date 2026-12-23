# Eights fresh deployment checklist

For the operator of a private friends-only game. Use an empty Supabase project for first installation. Any static SPA host (such as Vercel, configured with `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and SPA fallback to `index.html`) can serve the frontend. The shared Cloudflare Pages project and a separate Worker build are also documented below.

## 1. Before going online

- [ ] Record the release commit, operator, intended Supabase project reference, Cloudflare account, Worker name and domain. Keep secrets out of this record.
- [ ] Use the Node version in [the runtime pin](../.nvmrc), Docker and a clean checkout. Run the following from the repository root. `npm run deploy:check` is a Cloudflare dry run; run `test:stack`, `test:playthrough` and `test:portraits` one at a time, and run `test:perf` alone.

```sh
npm ci
npm run lint
npm run test:coverage
npm run test:review
npm audit --audit-level=high
npm run build
npm run test:schema
npm run test:integrity
npm run test:brackets
npm run test:browser
npm run test:visual
npm run test:a11y
npm run test:perf
npm run test:stack
npm run test:playthrough
npm run test:portraits
npm run deploy:check
```

- [ ] Complete the [multi-device playthrough](revival-remaining-work.md#6-final-verification-and-playthrough) with test identities. The automated stack is disposable. Use the [persistent local stack](../supabase/README.md#local-development) for manual play.
- [ ] Review the access model with the group. Links are for trusted friends. Room codes and an unlisted URL do not restrict API reads. Drafts, chat, profiles, ordinary round picks and stashed items are readable. Award picks are protected until resolution. Keep sensitive information out of game content.

## 2. Prepare an empty Supabase project

- [ ] Create a fresh PostgreSQL 17 project. Record the project URL and reference. Check the reference against the dashboard before each remote operation. Replace `NEW_PROJECT_REF` below with that reference. These examples use the repository's Supabase CLI 3.x.
- [ ] Enable the Data API for `public`. Keep `eights_private` out of the exposed schemas. The baseline expects the standard Supabase roles, the `supabase_realtime` publication and `pgcrypto` in `extensions`. It creates the extension if absent.
- [ ] Authenticate the operator and preview the migration list.

```sh
npx supabase login
npx supabase db push --remote=NEW_PROJECT_REF --dry-run
```

- [ ] Expect [the MVP baseline](../supabase/migrations/20261222000000_mvp_baseline.sql) followed by any later reviewed timestamped migrations in `supabase/migrations/` (applied in order). Stop if the target has existing game objects, conflicting history or unexpected changes. Leave `legacy-migrations/` alone. For the approved empty project, apply the reviewed list once.

```sh
npx supabase db push --remote=NEW_PROJECT_REF
```

- [ ] Run these read-only checks in that project's SQL editor. Expect four published tables, no public game tables with RLS disabled and two false privilege results. The migration already adds the tables. Avoid adding them a second time.

```sql
select tablename from pg_publication_tables
where pubname = 'supabase_realtime' and schemaname = 'public'
  and tablename in ('rooms', 'awards', 'votes', 'combatant_portraits') order by tablename;

select tablename from pg_tables where schemaname = 'public' and not rowsecurity;

select has_table_privilege('anon', 'public.rooms', 'INSERT,UPDATE,DELETE'),
       has_function_privilege('authenticated', 'public.eights_admin_reset_pin(text,text)', 'EXECUTE');
```

- [ ] In Storage, confirm `portraits` is public, `portrait-drawings` is private, and neither has any policies. The migration creates both. Check that the project's upload limit is at least 40 MB.
- [ ] Confirm guest sessions, registration and PIN login work with the app. Eights uses the server-issued session in `x-eights-session` on database requests. Player PINs are salted hashes. Login attempts persist per normalized username with a five-attempt, 15-minute window. Supabase Auth anonymous sign-in is exercised separately by local tests. A Supabase Auth identity alone grants no game seat.

## 3. Configure secrets and admin functions

| Value | Where it belongs | Check |
|---|---|---|
| `VITE_SUPABASE_URL` | Frontend build environment | HTTPS URL of the new project |
| `VITE_SUPABASE_ANON_KEY` | Frontend build environment | Public anon key for that same project, as tested locally |
| `ADMIN_SIGNING_SECRET` | Supabase Edge Function secrets | Generate 32 random bytes encoded as hex. Use a different secret per project. |
| `ADMIN_PIN` | Supabase Edge Function secrets | Unique five-digit value for the admin keypad. Preserve leading zeros. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Edge runtime only | Confirm the project provides both to `admin-action` and `portraits` |
| `EIGHTS_TEST_ADMIN_PIN` | Local test process only | Only needed for running the separate local suites manually |

- [ ] Set `ADMIN_PIN` and `ADMIN_SIGNING_SECRET` through the new project's Edge Function secrets dashboard. Store both in the operator's password manager. Never put them, the service role key, session tokens or recovery URLs in frontend variables, tickets, logs or Git. The two Vite values are public in the bundle. Configure the matching GitHub Actions secrets for CI as needed.
- [ ] Deploy all three functions to the same project. Keep the gateway JWT check used by the local setup. The app also verifies the admin PIN and signed token. A public API key alone grants no admin action. See [Supabase function headers](https://supabase.com/docs/guides/functions/auth-headers) and [function secrets](https://supabase.com/docs/guides/functions/secrets).

```sh
npx supabase functions deploy verify-admin-pin --remote=NEW_PROJECT_REF
npx supabase functions deploy admin-action --remote=NEW_PROJECT_REF
npx supabase functions deploy portraits --remote=NEW_PROJECT_REF
```

- [ ] Test a wrong PIN, a successful admin login and a reversible Super Host grant and revocation on a test account. For a gateway rejection, check the project URL, client key and function logs before changing authentication settings.
- [ ] Record the admin limitation. Admin sessions last eight hours. Rotating either admin secret invalidates existing tokens. Admin throttling is per IP in a warm function instance and can reset on restart. This is a weak safeguard for privileged operations. Keep the audience small. Rotate the secret if access is in doubt and verify old tokens fail. Before wider use, add durable admin throttling.

## 4. Protect future history

- [ ] Assign a backup owner. Check the project's actual [backup retention and recovery options](https://supabase.com/docs/guides/platform/backups). Schedule a backup after each play night and before schema or bulk identity changes. Keep an encrypted off-site copy. Record the date, release commit and last successful restore.
- [ ] Include both `public` and `eights_private` in the same data export. Store the matching Git revision, function sources and secret recovery instructions separately. A frontend export cannot restore ownership and credentials. Example for an encrypted destination outside this repository, using a new filename each time:

```sh
npx supabase db dump --remote=NEW_PROJECT_REF --schema public,eights_private --data-only --use-copy --file BACKUP_PATH
```

- [ ] Back up the files in the `portraits` and `portrait-drawings` buckets at the same time. A database dump holds only their paths. Without the files, restored combatants show the placeholder and their drawings cannot be opened. Treat the private drawings as sensitive.

The automated rehearsal in `npm run test:schema` dumps both schemas from a populated disposable PostgreSQL 17 database into a second fresh database. It compares every table, clears restored sessions, guest links, presence, assistance and editor holds, then checks login, ownership, lineage and Realtime publication. This validates the local PostgreSQL procedure. Managed Supabase restore privileges and off-site backup retention still need verification.

- [ ] Rehearse a restore into a separate restricted project before relying on the backup. Apply the matching schema, then restore data with a PostgreSQL operator who can manage triggers and foreign keys. Check row counts, lineage, ownership, award history, Realtime membership and sign-in. A data-only dump can fire game triggers during restore. Validate the restored state before opening access.
- [ ] Treat backups as sensitive. Restoring can revive previously revoked sessions and pending guest links. Invalidate restored session and recovery records before reopening, rotate the admin secret and plan for guest access recovery. Preserve identities and game history. Keep the original database intact until the replacement is verified.

## 5. Publish through Cloudflare Pages

- [ ] Check the existing eights project in the account linked from the GitHub Pages check. The [shared Terraform configuration](https://github.com/blowing-inc/team-play-city-infra/blob/main/infra/terraform/terraform.tfvars.json) uses main, npm run build and dist. Review the shared plan before applying any infrastructure changes.
- [ ] Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY for Eights in the infrastructure repository secrets and verify the corresponding Pages environment after applying. The app repository CI secrets are separate. Only the public anon JWT belongs in the browser.
- [ ] Rehearse with CF_PAGES=1 and both public variables exported. Run npm run build and verify dist/index.html and its referenced assets. [Pages supplies CF_PAGES](https://developers.cloudflare.com/pages/configuration/build-configuration/) automatically. Unset it after local testing.
- [ ] Verify the production build on eights.pages.dev after a main push. Check DNS and TLS separately before using eights.team-play.city. Terraform leaves DNS for this application unmanaged.
- [ ] Check guest reconnect, a second device joining, live updates, a submitted portrait and admin access. Record the deployment ID and backup location. If needed, roll back to a compatible Pages deployment. A build referencing a deleted database cannot restore service.

## Alternative Worker deployment

- [ ] Review [the Worker configuration](../cloudflare.config.ts). Confirm `eights`, SPA fallback, observability, `nodejs_compat` and the compatibility date. Check the shared infrastructure repository for existing Pages builds or DNS routes. Confirm the intended account and domain independently. The app does not provision DNS. The [shared Terraform configuration](https://github.com/blowing-inc/team-play-city-infra/blob/main/infra/terraform/terraform.tfvars.json) lists `eights.team-play.city` as a Pages domain built from `main` with output `dist`. The Worker build writes `.cloudflare/output`. Verify the live Pages settings before pushing. Use the Worker URL for the first smoke test and coordinate any domain change with Terraform.
- [ ] Set `EIGHTS_PROJECT_REF`, `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` explicitly in the release shell. Use the public anon JWT for the selected project. Run `npm run release:check`. It checks the URL and key against the reference, probes the session RPC without creating a player, builds, verifies the output and runs a Cloudflare dry run. Check that the Worker has static assets and no unexpected bindings. Use `npm run preview` to verify the home page, room refresh and spectator link. Preview rebuilds, so repeat the prebuilt check after any changes.
- [ ] Authenticate the intended Cloudflare account. Only for an approved release, run `npm run deploy` with the same environment. It repeats the checks and deploys that same prebuilt output. Direct CLI deployment bypasses these checks. See [Cloudflare Vite v2 deployment](https://developers.cloudflare.com/workers/vite-plugin/v2-beta/).
- [ ] Verify HTTPS, the intended Supabase target, live room updates between two devices, a saved draft, an award ballot and admin access. Confirm a refresh restores the right seat. Record the Worker version and backup location before sharing invitations.
- [ ] If verification fails, pause invitations. For a frontend-only regression, restore the last compatible Worker version if one exists. On a first release, withdraw access until corrected. For data issues, preserve a fresh snapshot and investigate on a restore copy. Do not reset the live database or replay the baseline over it.

## Admin quick reference

- **Super Host** — In Admin → Users → Super Hosts, grant a trusted registered player the role. Have them join as a player. A spectator cannot claim assistance. Grant at least one backup before the host-drop test.
- **Forgotten PIN** — Confirm the player's identity privately. In Admin → Users choose Reset PIN, enter a replacement and choose Set PIN. Deliver it privately. Old sessions stop working. Check that the player can sign back in.
- **Guest consolidation** — Verify the person and destination account first. Find the guest ID in Inspector. In Users → Re-attribute guest history, preview rooms and combatants, verify ownership and confirm one guest at a time. This retires the source guest and can also move arenas, groups, playlists, seasons and leagues. Stop on overlapping seats or a stale preview. Reload and review before retrying.
- **Lost connection** — Prefer [guest recovery and temporary host assistance](user-guide.md#recovering-a-guest). If a guest host loses their only session, a helper cannot issue recovery links for them. Use admin review for history correction or ending a stranded game. A public ID cannot sign anyone in.
