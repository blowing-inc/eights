// Validate the reconstructed baseline against an isolated PostgreSQL database.
// Docker must be running and the postgres:17 image must be available.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

const run = (args, options = {}) => (execFileSync('docker', args, { encoding: 'utf8', ...options }) ?? '').trim()
const sql = readFileSync(new URL('../supabase/migrations/20261216000000_baseline.sql', import.meta.url), 'utf8')
const revisions = readFileSync(new URL('../supabase/migrations/20261216000001_room_revisions.sql', import.meta.url), 'utf8')
let container

try {
  container = run(['run', '--rm', '-d', '-e', 'POSTGRES_PASSWORD=local-test-only', 'postgres:17'])
  let ready = false
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      run(['exec', container, 'pg_isready', '-U', 'postgres'], { stdio: 'ignore' })
      ready = true
      break
    } catch {
      await delay(1000)
    }
  }
  if (!ready) throw new Error('PostgreSQL did not start within 30 seconds')
  const psql = ['exec', '-i', container, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q']
  run(psql, { input: 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE PUBLICATION supabase_realtime;' })
  run(psql, { input: sql })
  run(psql, { input: revisions })
  const checks = `
    DO $$
    BEGIN
      IF (SELECT count(*) FROM pg_tables WHERE schemaname = 'public') <> 14 THEN
        RAISE EXCEPTION 'Unexpected table count';
      END IF;
      IF (SELECT count(*) FROM pg_publication_tables WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public' AND tablename IN ('rooms', 'awards', 'votes')) <> 3 THEN
        RAISE EXCEPTION 'Realtime publication is incomplete';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'seasons' AND column_name = 'votes') THEN
        RAISE EXCEPTION 'Season votes column is missing';
      END IF;
    END $$;
  `
  run(psql, { input: checks })
  run(psql, { input: `
    SET ROLE anon;
    DO $$
    BEGIN
      IF public.save_room('TEST', '{"id":"TEST","value":1}'::jsonb, NULL) <> 0 THEN
        RAISE EXCEPTION 'Initial revision is wrong';
      END IF;
      IF public.save_room('TEST', '{"id":"TEST","value":2}'::jsonb, 0) <> 1 THEN
        RAISE EXCEPTION 'Updated revision is wrong';
      END IF;
      BEGIN
        PERFORM public.save_room('TEST', '{"id":"TEST","value":3}'::jsonb, 0);
        RAISE EXCEPTION 'Stale write was accepted';
      EXCEPTION WHEN serialization_failure THEN NULL;
      END;
      IF (SELECT data->>'value' FROM public.rooms WHERE id = 'TEST') <> '2' THEN
        RAISE EXCEPTION 'Stale write overwrote the room';
      END IF;
    END $$;
  ` })
  process.stdout.write('Fresh schema loaded and structural checks passed.\n')
} finally {
  if (container) run(['rm', '-f', container], { stdio: 'ignore' })
}
