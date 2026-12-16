# Supabase

This directory holds the local configuration for your Supabase project, along with the migrations, functions, and seed data you add over time. Commit it to version control, but leave out local CLI state such as `.temp/` and any file with secrets, like `functions/.env`.

The baseline is a reconstruction of the previous database. Later migrations
remove its legacy PIN column, but unsafe legacy write policies remain. This stack
is only for local development and must not be deployed. Earlier migrations are
in `legacy-migrations/` for reference and are not applied by the CLI.

With Docker running, use `npm run supabase:start` and `npm run supabase:stop`.
The CLI prints local-only connection values; put the local API URL and anon key in
`.env.local` to run the frontend locally. The existing admin Edge Functions require
an `ADMIN_PIN` in an untracked functions environment file. `npm run test:schema`
checks a fresh PostgreSQL load; it is not an authorization or Realtime test.

Run `supabase --help` to see what the CLI can do, or read the [local development guide](https://supabase.com/docs/guides/local-development).

[Supabase](https://supabase.com) is an open source Postgres development platform.
