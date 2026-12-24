// Validate the reconstructed baseline against an isolated PostgreSQL database.
// Docker must be running and the postgres:17 image must be available.
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { applyDraw, applyMerge, applyWinner, buildEvolutionRound } from '../src/gameLogic.js'

const run = (args, options = {}) => (execFileSync('docker', args, { encoding: 'utf8', ...options }) ?? '').trim()
const migrations = new URL('../supabase/migrations/', import.meta.url)
let container
// Supabase Storage owns this table. Only the columns the migrations fill are needed here.
const storageStub = 'CREATE SCHEMA storage; CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);'

try {
  container = run(['run', '--rm', '-d', '-e', 'POSTGRES_PASSWORD=local-test-only', 'postgres:17', '-c', 'wal_level=logical'])
  let ready = false
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      // The image's temporary initialization server also accepts socket connections.
      run(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { stdio: 'ignore' })
      ready = true
      break
    } catch {
      await delay(1000)
    }
  }
  if (!ready) throw new Error('PostgreSQL did not start within 30 seconds')
  const psql = ['exec', '-i', container, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q']
  run(psql, { input: 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE PUBLICATION supabase_realtime;' + storageStub })
  for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
    run([...psql, '-1', '-f', '-'], { input: readFileSync(new URL(file, migrations), 'utf8') })
  }
  const checks = `
    DO $$
    BEGIN
      IF (SELECT count(*) FROM pg_tables WHERE schemaname = 'public') <> 15 THEN
        RAISE EXCEPTION 'Unexpected table count';
      END IF;
      IF (SELECT count(*) FROM pg_publication_tables WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public' AND tablename IN ('rooms', 'awards', 'votes', 'combatant_portraits')) <> 4 THEN
        RAISE EXCEPTION 'Realtime publication is incomplete';
      END IF;
      IF (SELECT count(*) FROM pg_publication_tables WHERE pubname = 'supabase_realtime') <> 4 THEN
        RAISE EXCEPTION 'Only these tables may be published. Private drawings never are';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'seasons' AND column_name = 'votes') THEN
        RAISE EXCEPTION 'Season votes column is missing';
      END IF;
    END $$;
  `
  run(psql, { input: checks })
  run(psql, { input: `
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
  run(psql, { input: `
    DO $$
    DECLARE host jsonb; guest jsonb; link jsonb; restored jsonb; denied jsonb;
    BEGIN
      host := public.eights_guest_session();
      guest := public.eights_guest_session();
      PERFORM public.save_room('REJOIN', jsonb_build_object('id', 'REJOIN', 'host', host->>'id',
        'players', jsonb_build_array(jsonb_build_object('id', host->>'id'), jsonb_build_object('id', guest->>'id'))), NULL);
      PERFORM set_config('request.headers', json_build_object('x-eights-session',guest->>'token')::text, true);
      PERFORM public.eights_room_heartbeat('REJOIN');
      denied := public.eights_issue_guest_recovery(guest->>'token', 'REJOIN', guest->>'id');
      IF denied->>'error' IS NULL THEN RAISE EXCEPTION 'Non-host issued recovery link'; END IF;
      link := public.eights_issue_guest_recovery(host->>'token', 'REJOIN', guest->>'id');
      restored := public.eights_redeem_guest_recovery('REJOIN', link->>'token');
      IF restored->>'id' IS DISTINCT FROM guest->>'id' OR restored->>'token' IS NULL THEN
        RAISE EXCEPTION 'Guest recovery failed';
      END IF;
      denied := public.eights_redeem_guest_recovery('REJOIN', link->>'token');
      IF denied->>'error' IS NULL THEN RAISE EXCEPTION 'Recovery link was reused'; END IF;
      link := public.eights_issue_guest_recovery(host->>'token', 'REJOIN', guest->>'id');
      IF NOT public.eights_revoke_guest_recovery(host->>'token', 'REJOIN', guest->>'id') THEN
        RAISE EXCEPTION 'Host could not revoke recovery link';
      END IF;
      denied := public.eights_redeem_guest_recovery('REJOIN', link->>'token');
      IF denied->>'error' IS NULL THEN RAISE EXCEPTION 'Revoked recovery link worked'; END IF;
    END $$;
  ` })
  run(psql, { input: `
    SET ROLE anon;
    DO $$
    DECLARE guest jsonb; registered jsonb; logged_in jsonb; result jsonb;
    BEGIN
      guest := public.eights_guest_session();
      registered := public.eights_register(guest->>'token', 'Test Player', '12345');
      IF registered->>'id' IS DISTINCT FROM guest->>'id' THEN
        RAISE EXCEPTION 'Guest registration changed identity';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = guest->>'id') OR EXISTS (
        SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'pin'
      ) THEN
        RAISE EXCEPTION 'Public profile is missing or exposes a PIN column';
      END IF;
      logged_in := public.eights_login('test player', '12345');
      IF logged_in->>'id' IS DISTINCT FROM guest->>'id' OR logged_in->>'token' IS NULL THEN
        RAISE EXCEPTION 'Account login failed';
      END IF;
      IF public.eights_session(logged_in->>'token')->>'id' IS DISTINCT FROM guest->>'id' THEN
        RAISE EXCEPTION 'Session did not verify';
      END IF;
      PERFORM public.eights_revoke_session(logged_in->>'token');
      IF public.eights_session(logged_in->>'token') IS NOT NULL THEN
        RAISE EXCEPTION 'Revoked session still works';
      END IF;
      IF has_schema_privilege('anon', 'eights_private', 'USAGE') THEN
        RAISE EXCEPTION 'Private identity schema is exposed';
      END IF;
      FOR i IN 1..5 LOOP
        result := public.eights_login('Test Player', '00000');
      END LOOP;
      result := public.eights_login('Test Player', '12345');
      IF result->>'error' NOT LIKE 'Too many%' THEN
        RAISE EXCEPTION 'Login rate limit did not persist';
      END IF;
    END $$;
  ` })
  run(psql, { input: `
    SET ROLE anon;
    DO $$
    DECLARE first_actor jsonb; second_actor jsonb;
    BEGIN
      first_actor := public.eights_guest_session();
      second_actor := public.eights_guest_session();
      PERFORM public.eights_register(first_actor->>'token', 'Profile One', '12345');
      PERFORM public.eights_register(second_actor->>'token', 'Profile Two', '12345');
      PERFORM set_config('request.headers', json_build_object('x-eights-session', first_actor->>'token')::text, true);
      UPDATE public.users SET favorite_combatant_name = 'mine' WHERE id = first_actor->>'id';
      IF NOT FOUND THEN RAISE EXCEPTION 'Owner could not update profile'; END IF;
      UPDATE public.users SET favorite_combatant_name = 'theirs' WHERE id = second_actor->>'id';
      IF FOUND THEN RAISE EXCEPTION 'Another profile was updated'; END IF;
      BEGIN
        UPDATE public.users SET is_super_host = true WHERE id = first_actor->>'id';
        RAISE EXCEPTION 'Actor changed privileged role';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
    END $$;
  ` })
  run(psql, { input: `
    SET ROLE anon;
    DO $$
    DECLARE creator jsonb; other_actor jsonb;
    BEGIN
      creator := public.eights_guest_session(); other_actor := public.eights_guest_session();
      PERFORM set_config('request.headers', json_build_object('x-eights-session',creator->>'token')::text, true);
      INSERT INTO public.seasons (id, name, owner_id, owner_name, series_count)
        VALUES ('SEASON-TEST', 'Season', creator->>'id', 'Creator', 2);
      INSERT INTO public.leagues (id, name, owner_id, owner_name, season_count)
        VALUES ('LEAGUE-TEST', 'League', creator->>'id', 'Creator', 2);
      PERFORM set_config('request.headers', json_build_object('x-eights-session',other_actor->>'token')::text, true);
      UPDATE public.seasons SET status = 'ended' WHERE id = 'SEASON-TEST';
      IF FOUND THEN RAISE EXCEPTION 'Non-owner closed season'; END IF;
      UPDATE public.leagues SET status = 'ended' WHERE id = 'LEAGUE-TEST';
      IF FOUND THEN RAISE EXCEPTION 'Non-owner closed league'; END IF;
      PERFORM set_config('request.headers', json_build_object('x-eights-session',creator->>'token')::text, true);
      UPDATE public.seasons SET status = 'ended' WHERE id = 'SEASON-TEST';
      IF NOT FOUND THEN RAISE EXCEPTION 'Owner could not close season'; END IF;
      BEGIN
        UPDATE public.leagues SET owner_id = other_actor->>'id' WHERE id = 'LEAGUE-TEST';
        RAISE EXCEPTION 'League ownership changed';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
    END $$;
  ` })
  run(psql, { input: `
    SET ROLE anon;
    DO $$
    DECLARE creator jsonb; other_actor jsonb; v_playlist uuid;
    BEGIN
      creator := public.eights_guest_session(); other_actor := public.eights_guest_session();
      PERFORM set_config('request.headers', json_build_object('x-eights-session',creator->>'token')::text, true);
      INSERT INTO public.arena_playlists (name,owner_id,owner_name) VALUES ('Playlist',creator->>'id','Creator') RETURNING id INTO v_playlist;
      INSERT INTO public.arena_playlist_slots (playlist_id,arena_id,position) VALUES (v_playlist,'arena',1);
      BEGIN
        PERFORM public.eights_replace_playlist_slots(v_playlist, ARRAY['replacement',NULL]::text[]);
        RAISE EXCEPTION 'Invalid slot replacement succeeded';
      EXCEPTION WHEN not_null_violation THEN NULL;
      END;
      IF (SELECT count(*) FROM public.arena_playlist_slots WHERE playlist_id = v_playlist AND arena_id = 'arena') <> 1 THEN
        RAISE EXCEPTION 'Failed replacement erased playlist slots';
      END IF;
      PERFORM set_config('request.headers', json_build_object('x-eights-session',other_actor->>'token')::text, true);
      BEGIN
        PERFORM public.eights_replace_playlist_slots(v_playlist, ARRAY['other']);
        RAISE EXCEPTION 'Non-owner replaced playlist slots';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
      DELETE FROM public.arena_playlist_slots WHERE playlist_id = v_playlist;
      IF FOUND THEN RAISE EXCEPTION 'Non-owner deleted playlist slot'; END IF;
      UPDATE public.arena_playlists SET name = 'Wrong' WHERE id = v_playlist;
      IF FOUND THEN RAISE EXCEPTION 'Non-owner changed playlist'; END IF;
      PERFORM set_config('request.headers', json_build_object('x-eights-session',creator->>'token')::text, true);
      UPDATE public.arena_playlists SET status = 'published' WHERE id = v_playlist;
      DELETE FROM public.arena_playlists WHERE id = v_playlist;
      IF FOUND THEN RAISE EXCEPTION 'Published playlist was deleted'; END IF;
      IF public.eights_delete_stashed_playlist(v_playlist) THEN RAISE EXCEPTION 'Published playlist deletion succeeded'; END IF;
      IF NOT EXISTS (SELECT 1 FROM public.arena_playlist_slots WHERE playlist_id = v_playlist) THEN
        RAISE EXCEPTION 'Published playlist lost its slots';
      END IF;
    END $$;
  ` })
  run(psql, { input: `
    SET ROLE anon;
    DO $$
    DECLARE creator jsonb; other_actor jsonb;
    BEGIN
      creator := public.eights_guest_session(); other_actor := public.eights_guest_session();
      PERFORM set_config('request.headers', json_build_object('x-eights-session',creator->>'token')::text, true);
      INSERT INTO public.groups (id,name,owner_id,owner_name) VALUES ('ATOMIC-GROUP','Group',creator->>'id','Creator');
      INSERT INTO public.combatants (id,name,owner_id,owner_name) VALUES ('ATOMIC-FIGHTER','Fighter',creator->>'id','Creator');
      PERFORM public.eights_replace_group_combatants('ATOMIC-GROUP', ARRAY['ATOMIC-FIGHTER']);
      BEGIN
        PERFORM public.eights_replace_group_combatants('ATOMIC-GROUP', ARRAY['MISSING']);
        RAISE EXCEPTION 'Missing combatant was accepted';
      EXCEPTION WHEN invalid_parameter_value THEN NULL;
      END;
      IF NOT EXISTS (SELECT 1 FROM public.combatant_groups WHERE group_id = 'ATOMIC-GROUP' AND combatant_id = 'ATOMIC-FIGHTER') THEN
        RAISE EXCEPTION 'Failed group save erased membership';
      END IF;
      UPDATE public.groups SET status = 'published' WHERE id = 'ATOMIC-GROUP';
      IF public.eights_delete_stashed_group('ATOMIC-GROUP') OR NOT EXISTS (
        SELECT 1 FROM public.combatant_groups WHERE group_id = 'ATOMIC-GROUP' AND combatant_id = 'ATOMIC-FIGHTER'
      ) THEN RAISE EXCEPTION 'Published group lost its members'; END IF;
      INSERT INTO public.groups (id,name,owner_id,owner_name) VALUES ('DELETE-GROUP','Group',creator->>'id','Creator');
      PERFORM public.eights_replace_group_combatants('DELETE-GROUP', ARRAY['ATOMIC-FIGHTER']);
      IF NOT public.eights_delete_stashed_group('DELETE-GROUP') THEN RAISE EXCEPTION 'Stashed group deletion failed'; END IF;
      IF EXISTS (SELECT 1 FROM public.combatant_groups WHERE group_id = 'DELETE-GROUP') THEN
        RAISE EXCEPTION 'Deleted group retained its members';
      END IF;
      PERFORM set_config('request.headers', json_build_object('x-eights-session',other_actor->>'token')::text, true);
      BEGIN
        PERFORM public.eights_replace_combatant_groups('ATOMIC-FIGHTER', ARRAY[]::text[]);
        RAISE EXCEPTION 'Non-owner changed memberships';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
    END $$;
  ` })
  run(psql, { input: `
    SET ROLE anon;
    DO $$
    DECLARE creator jsonb; other_actor jsonb;
    BEGIN
      creator := public.eights_guest_session(); other_actor := public.eights_guest_session();
      PERFORM set_config('request.headers', json_build_object('x-eights-session',creator->>'token')::text, true);
      INSERT INTO public.groups (id, name, owner_id, owner_name, tags) VALUES ('GROUP-TEST','Group',creator->>'id','Creator',ARRAY['old']);
      PERFORM set_config('request.headers', json_build_object('x-eights-session',other_actor->>'token')::text, true);
      UPDATE public.groups SET name = 'Changed' WHERE id = 'GROUP-TEST';
      IF FOUND THEN RAISE EXCEPTION 'Non-owner changed group'; END IF;
      DELETE FROM public.groups WHERE id = 'GROUP-TEST';
      IF FOUND THEN RAISE EXCEPTION 'Non-owner deleted group'; END IF;
      BEGIN
        PERFORM public.merge_tags('old','new');
        RAISE EXCEPTION 'Non-Super Host merged tags';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
      PERFORM set_config('request.headers', json_build_object('x-eights-session',creator->>'token')::text, true);
      UPDATE public.groups SET name = 'Edited' WHERE id = 'GROUP-TEST';
      IF NOT FOUND THEN RAISE EXCEPTION 'Owner could not edit group'; END IF;
      UPDATE public.groups SET status = 'published' WHERE id = 'GROUP-TEST';
      DELETE FROM public.groups WHERE id = 'GROUP-TEST';
      IF FOUND THEN RAISE EXCEPTION 'Published group was deleted'; END IF;
      IF public.eights_delete_stashed_group('GROUP-TEST') THEN RAISE EXCEPTION 'Published group deletion succeeded'; END IF;
    END $$;
  ` })
  run(psql, { input: `
    DO $$
    DECLARE curator jsonb; count_changed integer;
    BEGIN
      curator := public.eights_guest_session();
      PERFORM public.eights_register(curator->>'token','Tag Curator','12345');
      UPDATE public.users SET is_super_host = true WHERE id = curator->>'id';
      PERFORM set_config('request.headers', json_build_object('x-eights-session',curator->>'token')::text, true);
      EXECUTE 'SET LOCAL ROLE anon';
      UPDATE public.groups SET tags = ARRAY['old'] WHERE id = 'GROUP-TEST';
      IF NOT FOUND THEN RAISE EXCEPTION 'Super Host could not curate published group'; END IF;
      BEGIN
        UPDATE public.groups SET name = 'Unwanted' WHERE id = 'GROUP-TEST';
        RAISE EXCEPTION 'Super Host changed group name';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
      count_changed := public.merge_tags('old','new');
      IF count_changed < 1 OR (SELECT 'new' = ANY(tags) FROM public.groups WHERE id = 'GROUP-TEST') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Super Host tag merge failed';
      END IF;
      IF has_function_privilege('anon', 'public.eights_admin_merge_tags(text,text)', 'EXECUTE') THEN
        RAISE EXCEPTION 'Admin tag merge exposed to anon';
      END IF;
    END $$;
  ` })
  run(psql, { input: `
    SET ROLE anon;
    DO $$
    DECLARE first_actor jsonb; second_actor jsonb; third_actor jsonb;
    BEGIN
      first_actor := public.eights_guest_session();
      second_actor := public.eights_guest_session();
      third_actor := public.eights_guest_session();
      PERFORM set_config('request.headers', json_build_object('x-eights-session', first_actor->>'token')::text, true);
      INSERT INTO public.arenas (id, name, owner_id, owner_name) VALUES ('REACTION-TEST', 'Arena', first_actor->>'id', 'Guest');
      INSERT INTO public.arena_reactions (arena_id, user_id, reaction) VALUES ('REACTION-TEST', first_actor->>'id', 'like');
      UPDATE public.arena_reactions SET reaction = 'like' WHERE arena_id = 'REACTION-TEST';
      IF (SELECT likes FROM public.arenas WHERE id = 'REACTION-TEST') <> 1 OR
         (SELECT dislikes FROM public.arenas WHERE id = 'REACTION-TEST') <> 0 THEN
        RAISE EXCEPTION 'Repeated reaction changed counters';
      END IF;
      UPDATE public.arena_reactions SET reaction = 'dislike' WHERE arena_id = 'REACTION-TEST';
      IF (SELECT likes FROM public.arenas WHERE id = 'REACTION-TEST') <> 0 OR
         (SELECT dislikes FROM public.arenas WHERE id = 'REACTION-TEST') <> 1 THEN
        RAISE EXCEPTION 'Changed reaction did not update counters';
      END IF;
      PERFORM set_config('request.headers', json_build_object('x-eights-session', second_actor->>'token')::text, true);
      DELETE FROM public.arena_reactions WHERE arena_id = 'REACTION-TEST';
      IF FOUND THEN RAISE EXCEPTION 'Player deleted another player reaction'; END IF;
      BEGIN
        INSERT INTO public.arena_reactions (arena_id, user_id, reaction) VALUES ('REACTION-TEST', third_actor->>'id', 'dislike');
        RAISE EXCEPTION 'Player inserted a reaction for someone else';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
    END $$;
  ` })
  run(psql, { input: `
    DO $$
    DECLARE signed_in jsonb;
    BEGIN
      IF has_function_privilege('anon', 'public.eights_admin_reset_pin(text,text)', 'EXECUTE') THEN
        RAISE EXCEPTION 'PIN reset is exposed to anon';
      END IF;
      IF NOT public.eights_admin_reset_pin('Test Player', '54321') THEN
        RAISE EXCEPTION 'Admin PIN reset failed';
      END IF;
      signed_in := public.eights_login('Test Player', '54321');
      IF signed_in->>'id' IS NULL THEN RAISE EXCEPTION 'Reset PIN does not work'; END IF;
      IF NOT public.eights_admin_reset_pin('Test Player', '67890') THEN RAISE EXCEPTION 'Second PIN reset failed'; END IF;
      IF public.eights_session(signed_in->>'token') IS NOT NULL THEN RAISE EXCEPTION 'PIN reset did not revoke existing sessions'; END IF;
      IF public.eights_login('Test Player', '12345')->>'error' IS NULL THEN
        RAISE EXCEPTION 'Old PIN still works';
      END IF;
    END $$;
  ` })
  run(psql, { input: `
    DO $$
    DECLARE host jsonb; helper jsonb; other jsonb; player jsonb; result jsonb; room_data jsonb;
    BEGIN
      host := public.eights_guest_session(); helper := public.eights_guest_session();
      other := public.eights_guest_session(); player := public.eights_guest_session();
      PERFORM public.eights_register(helper->>'token', 'Helper One', '12345');
      PERFORM public.eights_register(other->>'token', 'Helper Two', '12345');
      UPDATE public.users SET is_super_host = true WHERE id IN (helper->>'id', other->>'id');
      room_data := jsonb_build_object('id','HOSTTEST','host',host->>'id','phase','battle','players',
        jsonb_build_array(jsonb_build_object('id',host->>'id'), jsonb_build_object('id',helper->>'id'),
          jsonb_build_object('id',other->>'id'), jsonb_build_object('id',player->>'id')));
      PERFORM public.save_room('HOSTTEST', room_data, NULL);
      PERFORM set_config('request.headers', json_build_object('x-eights-session',host->>'token')::text, true);
      PERFORM public.eights_room_heartbeat('HOSTTEST');
      PERFORM set_config('request.headers', json_build_object('x-eights-session',helper->>'token')::text, true);
      PERFORM public.eights_room_heartbeat('HOSTTEST');
      result := public.eights_claim_host_assistance('HOSTTEST');
      IF result->>'error' IS NULL THEN RAISE EXCEPTION 'Claim succeeded while host online'; END IF;
      UPDATE eights_private.host_watch SET since = now() - interval '61 seconds' WHERE room_id = 'HOSTTEST';
      UPDATE eights_private.room_presence SET last_seen = now() - interval '61 seconds' WHERE room_id = 'HOSTTEST' AND identity_id = host->>'id';
      PERFORM set_config('request.headers', json_build_object('x-eights-session',player->>'token')::text, true);
      PERFORM public.eights_room_heartbeat('HOSTTEST');
      IF public.eights_claim_host_assistance('HOSTTEST')->>'error' IS NULL THEN RAISE EXCEPTION 'Ordinary player claimed host'; END IF;
      PERFORM set_config('request.headers', json_build_object('x-eights-session',helper->>'token')::text, true);
      IF public.eights_claim_host_assistance('HOSTTEST')->>'acting_host_id' IS DISTINCT FROM helper->>'id' THEN
        RAISE EXCEPTION 'Super Host could not claim';
      END IF;
      PERFORM set_config('request.headers', json_build_object('x-eights-session',other->>'token')::text, true);
      PERFORM public.eights_room_heartbeat('HOSTTEST');
      IF public.eights_claim_host_assistance('HOSTTEST')->>'error' IS NULL THEN RAISE EXCEPTION 'Second Super Host claimed'; END IF;
      UPDATE eights_private.room_presence SET last_seen = now() - interval '31 seconds'
        WHERE room_id = 'HOSTTEST' AND identity_id = helper->>'id';
      IF public.eights_claim_host_assistance('HOSTTEST')->>'acting_host_id' IS DISTINCT FROM other->>'id' THEN
        RAISE EXCEPTION 'Disconnected helper did not release claim';
      END IF;
      IF public.eights_transfer_game_host('HOSTTEST',player->>'id',0)->>'error' IS NULL THEN
        RAISE EXCEPTION 'Temporary helper transferred the host role';
      END IF;
      PERFORM set_config('request.headers', json_build_object('x-eights-session',host->>'token')::text, true);
      PERFORM public.eights_room_heartbeat('HOSTTEST');
      IF EXISTS (SELECT 1 FROM eights_private.host_assists WHERE room_id = 'HOSTTEST') THEN RAISE EXCEPTION 'Host return did not end assistance'; END IF;
      IF public.eights_transfer_game_host('HOSTTEST',player->>'id',99)->>'error' IS NULL THEN RAISE EXCEPTION 'Stale host transfer succeeded'; END IF;
      IF public.eights_transfer_game_host('HOSTTEST',player->>'id',0)->>'ok' <> 'true' THEN RAISE EXCEPTION 'Host transfer failed'; END IF;
      IF (SELECT data->>'host' FROM public.rooms WHERE id = 'HOSTTEST') IS DISTINCT FROM player->>'id' THEN RAISE EXCEPTION 'Host transfer not persisted'; END IF;
    END $$;
  ` })
  run(psql, { input: `
    DO $$
    DECLARE host jsonb; helper jsonb; outsider jsonb; room_data jsonb; changed jsonb; rev bigint;
    BEGIN
      host := public.eights_guest_session(); helper := public.eights_guest_session(); outsider := public.eights_guest_session();
      PERFORM public.eights_register(helper->>'token','Authorized Helper','12345');
      UPDATE public.users SET is_super_host = true WHERE id = helper->>'id';
      room_data := jsonb_build_object('id','AUTHROOM','host',host->>'id','phase','lobby','currentRound',0,
        'settings',jsonb_build_object('rosterSize',1), 'players',jsonb_build_array(jsonb_build_object('id',host->>'id')),
        'combatants','{}'::jsonb,'rounds','[]'::jsonb);
      PERFORM set_config('request.headers', json_build_object('x-eights-session',host->>'token')::text, true);
      rev := public.eights_save_room_authorized('AUTHROOM',room_data,NULL);
      SELECT data INTO room_data FROM public.rooms WHERE id = 'AUTHROOM';
      PERFORM set_config('request.headers', json_build_object('x-eights-session',helper->>'token')::text, true);
      changed := jsonb_set(room_data,'{players}',(room_data->'players') || jsonb_build_array(jsonb_build_object('id',helper->>'id')));
      rev := public.eights_save_room_authorized('AUTHROOM',changed,rev);
      SELECT data INTO room_data FROM public.rooms WHERE id = 'AUTHROOM';
      PERFORM set_config('request.headers', json_build_object('x-eights-session',outsider->>'token')::text, true);
      changed := jsonb_set(room_data,'{host}',to_jsonb(outsider->>'id'));
      BEGIN
        PERFORM public.eights_save_room_authorized('AUTHROOM',changed,rev);
        RAISE EXCEPTION 'Outsider changed host';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      PERFORM set_config('request.headers', json_build_object('x-eights-session',host->>'token')::text, true);
      PERFORM public.eights_room_heartbeat('AUTHROOM');
      PERFORM set_config('request.headers', json_build_object('x-eights-session',helper->>'token')::text, true);
      PERFORM public.eights_room_heartbeat('AUTHROOM');
      UPDATE eights_private.host_watch SET since = now() - interval '61 seconds' WHERE room_id = 'AUTHROOM';
      UPDATE eights_private.room_presence SET last_seen = now() - interval '61 seconds' WHERE room_id = 'AUTHROOM' AND identity_id = host->>'id';
      IF public.eights_claim_host_assistance('AUTHROOM')->>'acting_host_id' IS DISTINCT FROM helper->>'id' THEN RAISE EXCEPTION 'Helper claim failed'; END IF;
      changed := jsonb_set(room_data,'{phase}','"ended"'::jsonb);
      BEGIN
        PERFORM public.eights_save_room_authorized('AUTHROOM',changed,rev);
        RAISE EXCEPTION 'Assistant ended game';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      changed := jsonb_set(room_data,'{phase}','"draft"'::jsonb);
      rev := public.eights_save_room_authorized('AUTHROOM',changed,rev);
      SELECT data INTO room_data FROM public.rooms WHERE id = 'AUTHROOM';
      PERFORM set_config('request.headers', json_build_object('x-eights-session',host->>'token')::text, true);
      changed := jsonb_set(room_data,'{combatants}',jsonb_build_object(host->>'id',jsonb_build_array(jsonb_build_object('id','h','ownerId',host->>'id')),
        helper->>'id',jsonb_build_array(jsonb_build_object('id','a','ownerId',helper->>'id'))));
      rev := public.eights_save_room_authorized('AUTHROOM',changed,rev);
      SELECT data INTO room_data FROM public.rooms WHERE id = 'AUTHROOM';
      PERFORM set_config('request.headers', json_build_object('x-eights-session',helper->>'token')::text, true);
      changed := jsonb_set(room_data,'{phase}','"battle"'::jsonb);
      BEGIN
        PERFORM public.eights_save_room_authorized('AUTHROOM',changed,rev);
        RAISE EXCEPTION 'Former assistant progressed after host return';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    END $$;
  ` })
  run(psql, { input: `
    DO $$
    DECLARE guest jsonb; account jsonb; conflict_guest jsonb; room_data jsonb; updates jsonb;
    BEGIN
      guest := public.eights_guest_session(); account := public.eights_guest_session();
      PERFORM public.eights_register(account->>'token', 'Link Target', '12345');
      room_data := jsonb_build_object('id','LINKTEST','host',guest->>'id','players',jsonb_build_array(jsonb_build_object('id',guest->>'id')));
      PERFORM public.save_room('LINKTEST', room_data, NULL);
      INSERT INTO public.seasons (id,name,owner_id,owner_name,series_count) VALUES ('LINK-SEASON','Season',guest->>'id','Guest',2);
      SELECT data INTO room_data FROM public.rooms WHERE id = 'LINKTEST';
      updates := jsonb_build_array(jsonb_build_object('id','LINKTEST','data',jsonb_set(room_data,'{host}',to_jsonb(account->>'id'))));
      PERFORM public.save_room('LINKTEST', room_data, 0);
      BEGIN
        PERFORM public.eights_admin_link_guest(guest->>'id',account->>'id','Link Target',updates);
        RAISE EXCEPTION 'Stale guest link succeeded';
      EXCEPTION WHEN serialization_failure THEN NULL;
      END;
      IF public.eights_session(guest->>'token') IS NULL OR (SELECT owner_id FROM public.seasons WHERE id = 'LINK-SEASON') IS DISTINCT FROM guest->>'id' THEN
        RAISE EXCEPTION 'Failed link changed data';
      END IF;
      SELECT data INTO room_data FROM public.rooms WHERE id = 'LINKTEST';
      updates := jsonb_build_array(jsonb_build_object('id','LINKTEST','data',jsonb_set(room_data,'{host}',to_jsonb(account->>'id'))));
      PERFORM public.eights_admin_link_guest(guest->>'id',account->>'id','Link Target',updates);
      IF public.eights_session(guest->>'token') IS NOT NULL OR (SELECT owner_id FROM public.seasons WHERE id = 'LINK-SEASON') IS DISTINCT FROM account->>'id' THEN
        RAISE EXCEPTION 'Guest link did not transfer ownership or revoke session';
      END IF;
      IF (SELECT data->>'host' FROM public.rooms WHERE id = 'LINKTEST') IS DISTINCT FROM account->>'id' OR
         (SELECT data->'players'->0->>'id' FROM public.rooms WHERE id = 'LINKTEST') IS DISTINCT FROM account->>'id' THEN
        RAISE EXCEPTION 'Guest room identity was not rebuilt from the stored record';
      END IF;
      IF has_function_privilege('anon', 'public.eights_admin_link_guest(text,text,text,jsonb)', 'EXECUTE') THEN
        RAISE EXCEPTION 'Guest link exposed to anon';
      END IF;
      conflict_guest := public.eights_guest_session();
      room_data := jsonb_build_object('id','COLLISION','host',conflict_guest->>'id','players',jsonb_build_array(
        jsonb_build_object('id',conflict_guest->>'id'), jsonb_build_object('id',account->>'id')));
      PERFORM public.save_room('COLLISION', room_data, NULL);
      SELECT data INTO room_data FROM public.rooms WHERE id = 'COLLISION';
      updates := jsonb_build_array(jsonb_build_object('id','COLLISION','data',room_data));
      BEGIN
        PERFORM public.eights_admin_link_guest(conflict_guest->>'id',account->>'id','Link Target',updates);
        RAISE EXCEPTION 'Overlapping players were merged';
      EXCEPTION WHEN invalid_parameter_value THEN NULL;
      END;
      IF public.eights_session(conflict_guest->>'token') IS NULL THEN RAISE EXCEPTION 'Rejected link revoked guest session'; END IF;
    END $$;
  ` })
  run(psql, { input: `
    DO $$
    DECLARE guest jsonb; account jsonb; outsider jsonb; room_data jsonb; linked jsonb;
    BEGIN
      guest := public.eights_guest_session(); account := public.eights_guest_session(); outsider := public.eights_guest_session();
      PERFORM public.eights_register(account->>'token','Room Link Account','12345');
      room_data := jsonb_build_object('id','VERIFIED-LINK','host',guest->>'id','phase','draft',
        'players',jsonb_build_array(jsonb_build_object('id',guest->>'id','isGuest',true)),
        'drafts',jsonb_build_object(guest->>'id',jsonb_build_object('names',jsonb_build_array(guest->>'id'))),
        'combatants',jsonb_build_object(guest->>'id',jsonb_build_array(jsonb_build_object('id',guest->>'id','ownerId',guest->>'id','bio',guest->>'id'))),
        'rounds',jsonb_build_array(jsonb_build_object('picks',jsonb_build_object(guest->>'id','fighter'),
          'chat',jsonb_build_array(jsonb_build_object('playerId',guest->>'id','text',guest->>'id')))));
      PERFORM public.save_room('VERIFIED-LINK',room_data,NULL);
      PERFORM set_config('request.headers',json_build_object('x-eights-session',account->>'token')::text,true);
      BEGIN
        PERFORM public.eights_link_room_identity('VERIFIED-LINK',outsider->>'token',0);
        RAISE EXCEPTION 'Unrelated guest linked';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      BEGIN
        PERFORM public.eights_link_room_identity('VERIFIED-LINK',guest->>'token',99);
        RAISE EXCEPTION 'Stale identity link succeeded';
      EXCEPTION WHEN serialization_failure THEN NULL; END;
      linked := public.eights_link_room_identity('VERIFIED-LINK',guest->>'token',0);
      IF linked->>'host' IS DISTINCT FROM account->>'id' OR linked->'players'->0->>'id' IS DISTINCT FROM account->>'id' OR
         linked->'players'->0->'isGuest' IS DISTINCT FROM 'false'::jsonb OR linked->'drafts'->(account->>'id') IS NULL OR
         linked->'combatants'->(account->>'id')->0->>'ownerId' IS DISTINCT FROM account->>'id' OR
         linked->'rounds'->0->'chat'->0->>'playerId' IS DISTINCT FROM account->>'id' THEN
        RAISE EXCEPTION 'Room identity references were not linked';
      END IF;
      IF linked->'combatants'->(account->>'id')->0->>'id' IS DISTINCT FROM guest->>'id' OR
         linked->'combatants'->(account->>'id')->0->>'bio' IS DISTINCT FROM guest->>'id' OR
         linked->'rounds'->0->'chat'->0->>'text' IS DISTINCT FROM guest->>'id' THEN
        RAISE EXCEPTION 'Link altered narrative text or a combatant ID';
      END IF;
      guest := public.eights_guest_session();
      room_data := jsonb_build_object('id','REGISTER-LINK','host',guest->>'id','phase','lobby',
        'players',jsonb_build_array(jsonb_build_object('id',guest->>'id','isGuest',true)));
      PERFORM public.save_room('REGISTER-LINK',room_data,NULL);
      PERFORM public.eights_register(guest->>'token','Registered In Game','12345');
      PERFORM set_config('request.headers',json_build_object('x-eights-session',guest->>'token')::text,true);
      linked := public.eights_link_room_identity('REGISTER-LINK',guest->>'token',0);
      IF linked->'players'->0->'isGuest' IS DISTINCT FROM 'false'::jsonb OR linked->'players'->0->>'id' IS DISTINCT FROM guest->>'id' THEN
        RAISE EXCEPTION 'In-game registration did not preserve the player identity';
      END IF;
    END $$;
  ` })
  run(psql, { input: `
    DO $$
    DECLARE old_room jsonb; new_room jsonb; draft jsonb;
    BEGIN
      old_room := '{"id":"VALIDATE","host":"host","phase":"voting","currentRound":1,"players":[{"id":"host"},{"id":"player"}],"spectators":[{"id":"spectator"}],"combatants":{},"rounds":[{"id":"round","winner":null,"picks":{"host":"fighter"},"playerReactions":{},"chat":[]}]}'::jsonb;
      new_room := jsonb_set(old_room, '{rounds,0,picks,player}', '"fighter"'::jsonb, true);
      IF eights_private.player_room_change_allowed(old_room,new_room,'player') IS NOT TRUE THEN RAISE EXCEPTION 'Player vote was rejected'; END IF;
      new_room := jsonb_set(old_room, '{rounds,0,picks,host}', '"other"'::jsonb, true);
      IF eights_private.player_room_change_allowed(old_room,new_room,'player') THEN RAISE EXCEPTION 'Another player vote was changed'; END IF;
      IF eights_private.player_room_change_allowed(old_room,old_room,'outsider') THEN RAISE EXCEPTION 'Outsider was allowed'; END IF;
      new_room := jsonb_set(old_room, '{host}', '"player"'::jsonb, true);
      IF eights_private.player_room_change_allowed(old_room,new_room,'player') THEN RAISE EXCEPTION 'Host was replaced'; END IF;
      new_room := jsonb_set(old_room, '{phase}', '"battle"'::jsonb, true);
      IF eights_private.player_room_change_allowed(old_room,new_room,'player') THEN RAISE EXCEPTION 'Unresolved round was advanced'; END IF;
      new_room := jsonb_set(old_room, '{rounds,0,picks,spectator}', '"fighter"'::jsonb, true);
      IF eights_private.player_room_change_allowed(old_room,new_room,'spectator') THEN RAISE EXCEPTION 'Spectator voted'; END IF;
      new_room := jsonb_set(old_room, '{rounds,0,playerReactions,spectator}', '{"fighter":"heart"}'::jsonb, true);
      IF eights_private.player_room_change_allowed(old_room,new_room,'spectator') IS NOT TRUE THEN RAISE EXCEPTION 'Spectator reaction was rejected'; END IF;
      new_room := jsonb_set(old_room, '{rounds,0,chat}', '[{"playerId":"host","text":"forged"}]'::jsonb, true);
      IF eights_private.player_room_change_allowed(old_room,new_room,'player') THEN RAISE EXCEPTION 'Forged chat was accepted'; END IF;
      new_room := jsonb_set(old_room, '{rounds,0,chat}', '[{"playerId":"player","text":"hello"}]'::jsonb, true);
      IF eights_private.player_room_change_allowed(old_room,new_room,'player') IS NOT TRUE THEN RAISE EXCEPTION 'Player chat was rejected'; END IF;
      draft := '{"id":"DRAFT","host":"host","phase":"draft","currentRound":0,"settings":{"rosterSize":1},"players":[{"id":"host"},{"id":"player"}],"combatants":{"host":[{"ownerId":"host"}]},"rounds":[]}'::jsonb;
      new_room := jsonb_set(draft, '{combatants,player}', '[{"ownerId":"player"}]'::jsonb, true);
      new_room := jsonb_set(new_room, '{phase}', '"battle"'::jsonb, true);
      IF eights_private.player_room_change_allowed(draft,new_room,'player') IS NOT TRUE THEN RAISE EXCEPTION 'Completed draft was rejected'; END IF;
      new_room := jsonb_set(draft, '{phase}', '"battle"'::jsonb, true);
      IF eights_private.player_room_change_allowed(draft,new_room,'player') THEN RAISE EXCEPTION 'Incomplete draft was started'; END IF;
      old_room := '{"id":"LOBBY","host":"host","phase":"lobby","players":[{"id":"host"}],"settings":{"spectatorsAllowed":true}}'::jsonb;
      new_room := jsonb_set(old_room, '{players}', '[{"id":"host"},{"id":"guest","name":"Guest"}]'::jsonb, true);
      IF eights_private.room_join_allowed(old_room,new_room,'guest') IS NOT TRUE THEN RAISE EXCEPTION 'Lobby join was rejected'; END IF;
      IF eights_private.room_join_allowed(old_room,new_room,'other') THEN RAISE EXCEPTION 'Another identity was allowed to join'; END IF;
      new_room := jsonb_set(new_room, '{host}', '"guest"'::jsonb, true);
      IF eights_private.room_join_allowed(old_room,new_room,'guest') THEN RAISE EXCEPTION 'Joining player changed host'; END IF;
      new_room := jsonb_set(old_room, '{spectators}', '[{"id":"guest"}]'::jsonb, true);
      IF eights_private.room_join_allowed(old_room,new_room,'guest') IS NOT TRUE THEN RAISE EXCEPTION 'Spectator join was rejected'; END IF;
      old_room := jsonb_set(old_room, '{settings,spectatorsAllowed}', 'false'::jsonb, true);
      new_room := jsonb_set(old_room, '{spectators}', '[{"id":"guest"}]'::jsonb, true);
      IF eights_private.room_join_allowed(old_room,new_room,'guest') THEN RAISE EXCEPTION 'Spectator joined a closed room'; END IF;
      old_room := '{"id":"HELP","host":"host","phase":"lobby","players":[{"id":"host"},{"id":"helper"}],"settings":{"rosterSize":1},"combatants":{},"currentRound":0,"rounds":[]}'::jsonb;
      new_room := jsonb_set(old_room, '{phase}', '"draft"'::jsonb, true);
      IF eights_private.assistant_room_change_allowed(old_room,new_room) IS NOT TRUE THEN RAISE EXCEPTION 'Assistant could not start draft'; END IF;
      new_room := jsonb_set(new_room, '{players}', '[{"id":"host"}]'::jsonb, true);
      IF eights_private.assistant_room_change_allowed(old_room,new_room) THEN RAISE EXCEPTION 'Assistant removed player'; END IF;
      new_room := jsonb_set(old_room, '{phase}', '"ended"'::jsonb, true);
      IF eights_private.assistant_room_change_allowed(old_room,new_room) THEN RAISE EXCEPTION 'Assistant ended game'; END IF;
      draft := jsonb_set(old_room, '{phase}', '"draft"'::jsonb, true);
      new_room := jsonb_set(draft, '{phase}', '"battle"'::jsonb, true);
      IF eights_private.assistant_room_change_allowed(draft,new_room) THEN RAISE EXCEPTION 'Assistant force-started incomplete draft'; END IF;
      draft := jsonb_set(draft, '{combatants}', '{"host":[{"id":"one","ownerId":"host"}],"helper":[{"id":"two","ownerId":"helper"}]}'::jsonb, true);
      new_room := jsonb_set(draft, '{phase}', '"battle"'::jsonb, true);
      IF eights_private.assistant_room_change_allowed(draft,new_room) IS NOT TRUE THEN RAISE EXCEPTION 'Assistant could not advance complete draft'; END IF;
      old_room := new_room;
      new_room := jsonb_set(old_room, '{phase}', '"voting"'::jsonb, true);
      new_room := jsonb_set(new_room, '{currentRound}', '1'::jsonb, true);
      new_room := jsonb_set(new_room, '{rounds}', '[{"id":"round","number":1,"combatants":[{"id":"one","ownerId":"host"},{"id":"two","ownerId":"helper"}]}]'::jsonb, true);
      IF eights_private.assistant_room_change_allowed(old_room,new_room) IS NOT TRUE THEN RAISE EXCEPTION 'Assistant could not start round'; END IF;
      new_room := jsonb_set(new_room, '{rounds,0,winner}', '{"id":"one"}'::jsonb, true);
      IF eights_private.assistant_room_change_allowed(old_room,new_room) THEN RAISE EXCEPTION 'Assistant started a resolved round'; END IF;
      new_room := new_room #- '{rounds,0,winner}';
      new_room := jsonb_set(new_room, '{rounds,0,combatants,0,id}', '"forged"'::jsonb, true);
      IF eights_private.assistant_room_change_allowed(old_room,new_room) THEN RAISE EXCEPTION 'Assistant started round with altered roster'; END IF;
      old_room := '{"id":"RESULT","host":"host","phase":"voting","currentRound":1,"players":[{"id":"host"},{"id":"helper"}],"settings":{"allowDraws":true},"combatants":{"host":[{"id":"one","name":"One","ownerId":"host","wins":0,"losses":0,"draws":0}],"helper":[{"id":"two","name":"Two","ownerId":"helper","wins":0,"losses":0,"draws":0}]},"rounds":[{"id":"r1","number":1,"combatants":[{"id":"one","name":"One","ownerId":"host","wins":0,"losses":0,"draws":0},{"id":"two","name":"Two","ownerId":"helper","wins":0,"losses":0,"draws":0}],"winner":null,"picks":{}}]}'::jsonb;
      new_room := jsonb_set(old_room,'{phase}','"battle"'::jsonb,true);
      new_room := jsonb_set(new_room,'{rounds,0,winner}',old_room->'rounds'->0->'combatants'->0,true);
      new_room := jsonb_set(new_room,'{rounds,0,resolvedAt}','123'::jsonb,true);
      new_room := jsonb_set(new_room,'{rounds,0,picks,helper}','"one"'::jsonb,true);
      new_room := jsonb_set(new_room,'{combatants}', '{"host":[{"id":"one","name":"One","ownerId":"host","wins":1,"losses":0,"draws":0,"battles":[{"roundId":"r1","opponent":"Two","result":"win"}]}],"helper":[{"id":"two","name":"Two","ownerId":"helper","wins":0,"losses":1,"draws":0,"battles":[{"roundId":"r1","opponent":"One","result":"loss"}]}]}'::jsonb,true);
      IF eights_private.assistant_result_allowed(old_room,new_room,'helper') IS NOT TRUE THEN RAISE EXCEPTION 'Valid assistant winner was rejected'; END IF;
      draft := jsonb_set(new_room,'{combatants,host,0,wins}','99'::jsonb,true);
      IF eights_private.assistant_result_allowed(old_room,draft,'helper') THEN RAISE EXCEPTION 'Forged winner stats were accepted'; END IF;
      draft := jsonb_set(new_room,'{phase}','"ended"'::jsonb,true);
      IF eights_private.assistant_result_allowed(old_room,draft,'helper') THEN RAISE EXCEPTION 'Assistant ended game while resolving'; END IF;
      draft := jsonb_set(new_room,'{rounds,0,winner,id}','"unknown"'::jsonb,true);
      IF eights_private.assistant_result_allowed(old_room,draft,'helper') THEN RAISE EXCEPTION 'Unknown winner was accepted'; END IF;
      draft := jsonb_set(new_room,'{rounds,0,resolvedAt}','null'::jsonb,true);
      IF eights_private.assistant_result_allowed(old_room,draft,'helper') THEN RAISE EXCEPTION 'Missing result time was accepted'; END IF;
      new_room := jsonb_set(old_room,'{phase}','"battle"'::jsonb,true);
      new_room := jsonb_set(new_room,'{rounds,0,draw}','{"combatantIds":["one","two"]}'::jsonb,true);
      new_room := jsonb_set(new_room,'{rounds,0,resolvedAt}','123'::jsonb,true);
      new_room := jsonb_set(new_room,'{combatants}', '{"host":[{"id":"one","name":"One","ownerId":"host","wins":0,"losses":0,"draws":1,"battles":[{"roundId":"r1","opponent":"Two","result":"draw"}]}],"helper":[{"id":"two","name":"Two","ownerId":"helper","wins":0,"losses":0,"draws":1,"battles":[{"roundId":"r1","opponent":"One","result":"draw"}]}]}'::jsonb,true);
      IF eights_private.assistant_result_allowed(old_room,new_room,'helper') IS NOT TRUE THEN RAISE EXCEPTION 'Valid assistant draw was rejected'; END IF;
      draft := jsonb_set(new_room,'{rounds,0,winner}','{"name":"fake"}'::jsonb,true);
      IF eights_private.assistant_result_allowed(old_room,draft,'helper') THEN RAISE EXCEPTION 'A draw with a forged winner was accepted'; END IF;
    END $$;
  ` })
  const hostFighter = { id: 'winner', name: 'Winner', ownerId: 'host', ownerName: 'Host', wins: 0, losses: 0, draws: 0, trapTarget: { targetId: 'loser' } }
  const helperFighter = { id: 'loser', name: 'Loser', ownerId: 'helper', ownerName: 'Helper', wins: 0, losses: 0, draws: 0 }
  const round = { id: 'actual-round', number: 1, combatants: [hostFighter, helperFighter], winner: null, picks: {} }
  const game = { id: 'actual-game', code: 'actual-game', host: 'host', phase: 'voting', currentRound: 1, players: [{ id: 'host' }, { id: 'helper' }], settings: { allowDraws: true }, combatants: { host: [hostFighter], helper: [helperFighter] }, rounds: [round] }
  const winRound = { ...round, winner: hostFighter, resolvedAt: 123, picks: { helper: hostFighter.id } }
  const winGame = { ...game, phase: 'battle', combatants: applyWinner(game, winRound, hostFighter.id), rounds: [winRound] }
  const drawRound = { ...round, draw: { combatantIds: [hostFighter.id, helperFighter.id] }, resolvedAt: 123 }
  const drawGame = { ...game, phase: 'battle', combatants: applyDraw(game, drawRound), rounds: [drawRound] }
  const thirdFighter = { id: 'third', name: 'Third', ownerId: 'third-player', wins: 0, losses: 0, draws: 0 }
  const partialRound = { ...round, combatants: [...round.combatants, thirdFighter], draw: { combatantIds: [hostFighter.id, helperFighter.id] }, drawOutcome: 'all_advance', resolvedAt: 123 }
  const partialGame = { ...game, players: [...game.players, { id: 'third-player' }], combatants: { ...game.combatants, 'third-player': [thirdFighter] }, rounds: [{ ...round, combatants: partialRound.combatants }] }
  const partialResult = { ...partialGame, phase: 'battle', combatants: applyDraw(partialGame, partialRound), rounds: [partialRound] }
  const pendingRound = { ...round, evolutionPending: { winnerId: helperFighter.id, requestedFrom: 'helper' } }
  const pendingGame = { ...game, rounds: [pendingRound] }
  const evolvedRound = buildEvolutionRound(pendingRound, helperFighter.id, 'new-variant', 'Evolved', 'Bio', 'helper')
  const evolvedGame = { ...pendingGame, phase: 'battle', combatants: applyWinner(pendingGame, evolvedRound, helperFighter.id), rounds: [evolvedRound] }
  const atomicRound = buildEvolutionRound(pendingRound, helperFighter.id, 'atomic-variant', 'Evolved', 'Bio', 'helper')
  const atomicRoom = { ...pendingGame, id: 'atomic-game', code: 'atomic-game' }
  const atomicResult = { ...atomicRoom, phase: 'battle', combatants: applyWinner(atomicRoom, atomicRound, helperFighter.id), rounds: [atomicRound] }
  const atomicVariantData = { id: 'atomic-variant', name: 'Evolved', bio: 'Bio', ownerId: 'helper', ownerName: 'Helper', lineage: { parentId: helperFighter.id, bornFrom: { gameCode: 'atomic-game' } } }
  const forgedEvolution = { ...evolvedGame, rounds: [{ ...evolvedRound, evolution: { ...evolvedRound.evolution, ownerId: 'host' } }] }
  const declineWinnerRound = { ...round, winner: helperFighter, resolvedAt: 123, picks: { helper: helperFighter.id } }
  const declinedEvolution = { ...pendingGame, phase: 'battle', combatants: applyWinner(pendingGame, declineWinnerRound, helperFighter.id), rounds: [declineWinnerRound] }
  // The writer voted against their own fighter, which must survive writing or declining.
  const otherVote = { helper: hostFighter.id }
  const withPicks = (room, picks) => ({ ...room, rounds: [{ ...room.rounds[0], picks }] })
  const pendingOtherVote = withPicks(pendingGame, otherVote)
  const pendingMergeRound = { ...round, mergePending: { fromIds: [hostFighter.id, helperFighter.id], primaryOwnerId: 'helper', requestedFrom: 'helper' } }
  const pendingMerge = { ...game, rounds: [pendingMergeRound] }
  const declineMergeRound = { ...round, draw: { combatantIds: [hostFighter.id, helperFighter.id] }, drawOutcome: 'all_advance', resolvedAt: 123 }
  const declinedMerge = { ...pendingMerge, phase: 'battle', combatants: applyDraw(pendingMerge, declineMergeRound), rounds: [declineMergeRound] }
  const mergeRecord = { fromIds: [hostFighter.id, helperFighter.id], fromNames: [hostFighter.name, helperFighter.name], toId: 'merged-form', toName: 'Merged', toBio: '', primaryOwnerId: 'helper', primaryOwnerName: 'Helper', coOwnerIds: ['host'], coOwnerNames: ['Host'], authorId: 'helper', mergeNote: null }
  const completedMergeRound = { ...round, draw: { combatantIds: mergeRecord.fromIds }, drawOutcome: 'all_advance', merge: mergeRecord, winner: null, resolvedAt: 123 }
  const completedMerge = { ...pendingMerge, phase: 'battle', combatants: applyMerge(pendingMerge, completedMergeRound), rounds: [completedMergeRound] }
  const forgedMerge = { ...completedMerge, rounds: [{ ...completedMergeRound, merge: { ...mergeRecord, authorId: 'host' } }] }
  const pendingPartialMerge = { ...partialGame, rounds: [{ ...partialGame.rounds[0], mergePending: pendingMergeRound.mergePending }] }
  const partialMergeRound = { ...completedMergeRound, combatants: partialGame.rounds[0].combatants }
  const completedPartialMerge = { ...pendingPartialMerge, phase: 'battle', combatants: applyMerge(pendingPartialMerge, partialMergeRound), rounds: [partialMergeRound] }
  const forgedPartialMerge = { ...completedPartialMerge, combatants: { ...completedPartialMerge.combatants, 'third-player': [{ ...thirdFighter, wins: 5 }] } }
  const declineRoom = { ...pendingMerge, id: 'decline-game', code: 'decline-game' }
  const declineResult = { ...declinedMerge, id: 'decline-game', code: 'decline-game' }
  const mergeRoom = { ...pendingMerge, id: 'merge-game', code: 'merge-game' }
  const mergeResult = { ...completedMerge, id: 'merge-game', code: 'merge-game' }
  const helperMergeRoom = { ...pendingMerge, id: 'helper-merge', code: 'helper-merge', rounds: [{ ...pendingMergeRound, mergePending: { ...pendingMergeRound.mergePending, requestedFrom: 'host' } }] }
  const helperMergeResult = { ...declinedMerge, id: 'helper-merge', code: 'helper-merge' }
  const editedHelper = { ...helperFighter, name: 'Edited', bio: 'New bio' }
  const editedGame = { ...game, combatants: { ...game.combatants, helper: [editedHelper] }, rounds: [{ ...round, combatants: [hostFighter, editedHelper] }] }
  const forgedEdit = { ...editedGame, combatants: { ...editedGame.combatants, host: [{ ...hostFighter, wins: 99 }] } }
  const editRoom = { ...game, id: 'edit-game', code: 'edit-game' }
  const editResult = { ...editedGame, id: 'edit-game', code: 'edit-game' }
  const badEdit = { ...forgedEdit, id: 'edit-game', code: 'edit-game' }
  const literal = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`
  run(psql, { input: `DO $$ BEGIN
    IF eights_private.assistant_result_allowed(${literal(game)}, ${literal(winGame)}, 'helper') IS NOT TRUE THEN RAISE EXCEPTION 'Actual winner transition rejected'; END IF;
    IF eights_private.assistant_result_allowed(${literal(game)}, ${literal(drawGame)}, 'helper') IS NOT TRUE THEN RAISE EXCEPTION 'Actual draw transition rejected'; END IF;
    IF eights_private.assistant_result_allowed(${literal(partialGame)}, ${literal(partialResult)}, 'helper') IS NOT TRUE THEN RAISE EXCEPTION 'Actual partial draw transition rejected'; END IF;
    IF eights_private.delegated_evolution_allowed(${literal(pendingGame)}, ${literal(evolvedGame)}, 'helper') IS NOT TRUE THEN RAISE EXCEPTION 'Actual delegated evolution rejected'; END IF;
    IF eights_private.delegated_evolution_allowed(${literal(pendingGame)}, ${literal(evolvedGame)}, 'host') THEN RAISE EXCEPTION 'Unrequested actor completed evolution'; END IF;
    IF eights_private.delegated_evolution_allowed(${literal(pendingGame)}, ${literal(forgedEvolution)}, 'helper') THEN RAISE EXCEPTION 'Forged evolution ownership accepted'; END IF;
    IF eights_private.delegated_decline_allowed(${literal(pendingGame)}, ${literal(declinedEvolution)}, 'helper') IS NOT TRUE THEN RAISE EXCEPTION 'Declining delegated evolution rejected'; END IF;
    IF eights_private.delegated_decline_allowed(${literal(pendingOtherVote)}, ${literal(withPicks(declinedEvolution, otherVote))}, 'helper') IS NOT TRUE THEN RAISE EXCEPTION 'Declining with a vote for another fighter rejected'; END IF;
    IF eights_private.delegated_decline_allowed(${literal(pendingGame)}, ${literal(withPicks(declinedEvolution, {}))}, 'helper') IS NOT TRUE THEN RAISE EXCEPTION 'Declining without a vote rejected'; END IF;
    IF eights_private.delegated_decline_allowed(${literal(pendingGame)}, ${literal(withPicks(declinedEvolution, otherVote))}, 'helper') THEN RAISE EXCEPTION 'A result changed the vote to another fighter'; END IF;
    IF eights_private.delegated_evolution_allowed(${literal(pendingOtherVote)}, ${literal(withPicks(evolvedGame, otherVote))}, 'helper') IS NOT TRUE THEN RAISE EXCEPTION 'Evolving with a vote for another fighter rejected'; END IF;
    IF eights_private.delegated_decline_allowed(${literal(pendingMerge)}, ${literal(declinedMerge)}, 'helper') IS NOT TRUE THEN RAISE EXCEPTION 'Declining delegated merge rejected'; END IF;
    IF eights_private.delegated_decline_allowed(${literal(pendingMerge)}, ${literal(declinedMerge)}, 'host') THEN RAISE EXCEPTION 'Unrequested actor declined merge'; END IF;
    IF eights_private.delegated_merge_allowed(${literal(pendingMerge)}, ${literal(completedMerge)}, 'helper') IS NOT TRUE THEN RAISE EXCEPTION 'Actual delegated merge rejected'; END IF;
    IF eights_private.delegated_merge_allowed(${literal(pendingMerge)}, ${literal(forgedMerge)}, 'helper') THEN RAISE EXCEPTION 'Forged merge author accepted'; END IF;
    IF eights_private.delegated_merge_allowed(${literal(pendingPartialMerge)}, ${literal(completedPartialMerge)}, 'helper') IS NOT TRUE THEN RAISE EXCEPTION 'Actual partial merge rejected'; END IF;
    IF eights_private.delegated_merge_allowed(${literal(pendingPartialMerge)}, ${literal(forgedPartialMerge)}, 'helper') THEN RAISE EXCEPTION 'Unselected fighter was changed'; END IF;
    IF eights_private.player_combatant_edit_allowed(${literal(game)}, ${literal(editedGame)}, 'helper') IS NOT TRUE THEN RAISE EXCEPTION 'Owner combatant edit was rejected'; END IF;
    IF eights_private.player_combatant_edit_allowed(${literal(game)}, ${literal(forgedEdit)}, 'helper') THEN RAISE EXCEPTION 'Owner changed another roster'; END IF;
    IF eights_private.player_room_change_allowed(${literal(game)}, ${literal(forgedEdit)}, 'helper') THEN RAISE EXCEPTION 'Forged roster change was accepted'; END IF;
  END $$;` })
  run(psql, { input: `DO $$
    DECLARE token text; rev bigint;
    BEGIN
      INSERT INTO eights_private.identities (id) VALUES ('helper');
      token := eights_private.new_session('helper');
      INSERT INTO public.rooms (id,data) VALUES ('edit-game',${literal(editRoom)});
      PERFORM set_config('request.headers', json_build_object('x-eights-session',token)::text,true);
      BEGIN
        PERFORM public.eights_save_room_authorized('edit-game',${literal(badEdit)},0);
        RAISE EXCEPTION 'Forged combatant edit was saved';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      rev := public.eights_save_room_authorized('edit-game',${literal(editResult)},0);
      IF rev <> 1 THEN RAISE EXCEPTION 'Owner combatant edit did not save'; END IF;
      INSERT INTO public.rooms (id,data) VALUES ('actual-game',${literal(pendingGame)});
      PERFORM set_config('request.headers', json_build_object('x-eights-session',token)::text,true);
      BEGIN
        PERFORM public.eights_save_room_authorized('actual-game',${literal(evolvedGame)},0);
        RAISE EXCEPTION 'Unsaved evolution was accepted';
      EXCEPTION WHEN foreign_key_violation THEN NULL; END;
      INSERT INTO public.combatants (id,name,bio,owner_id,owner_name,lineage) VALUES
        ('new-variant','Evolved','Bio','helper','Helper','{"parentId":"loser","bornFrom":{"gameCode":"actual-game"}}'::jsonb);
      rev := public.eights_save_room_authorized('actual-game',${literal(evolvedGame)},0);
      IF rev <> 1 OR (SELECT data->>'phase' FROM public.rooms WHERE id = 'actual-game') <> 'battle' THEN
        RAISE EXCEPTION 'Delegated evolution did not save';
      END IF;
      INSERT INTO public.rooms (id,data) VALUES ('decline-game',${literal(declineRoom)});
      rev := public.eights_save_room_authorized('decline-game',${literal(declineResult)},0);
      IF rev <> 1 THEN RAISE EXCEPTION 'Delegated decline did not save'; END IF;
      INSERT INTO public.rooms (id,data) VALUES ('merge-game',${literal(mergeRoom)});
      INSERT INTO public.combatants (id,name,bio,owner_id,owner_name,lineage) VALUES
        ('merged-form','Merged','','helper','Helper','{"parentId":"loser","bornFrom":{"gameCode":"merge-game"}}'::jsonb);
      rev := public.eights_save_room_authorized('merge-game',${literal(mergeResult)},0);
      IF rev <> 1 THEN RAISE EXCEPTION 'Delegated merge did not save'; END IF;
    END $$;` })
  run(psql, { input: `DO $$
    DECLARE owner_token text; host_token text; room_data jsonb; rev bigint;
    BEGIN
      INSERT INTO eights_private.identities (id) VALUES ('series-owner'), ('transferred-host');
      owner_token := eights_private.new_session('series-owner');
      host_token := eights_private.new_session('transferred-host');
      INSERT INTO public.rooms (id,data) VALUES
        ('series-old', '{"id":"series-old","phase":"ended","host":"transferred-host","seriesOwnerId":"series-owner","nextRoomId":"series-draft"}'::jsonb),
        ('series-draft', '{"id":"series-draft","phase":"draft","host":"transferred-host","seriesOwnerId":"series-owner","prevRoomId":"series-old"}'::jsonb);
      PERFORM set_config('request.headers',json_build_object('x-eights-session',host_token)::text,true);
      BEGIN
        PERFORM public.eights_end_series_draft('series-draft',0);
        RAISE EXCEPTION 'Game host closed another player series';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      SELECT data INTO room_data FROM public.rooms WHERE id = 'series-draft';
      BEGIN
        PERFORM public.eights_save_room_authorized('series-draft',jsonb_set(room_data,'{seriesOwnerId}','"transferred-host"'),0);
        RAISE EXCEPTION 'Game host changed series ownership';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      PERFORM set_config('request.headers',json_build_object('x-eights-session',owner_token)::text,true);
      BEGIN
        PERFORM public.eights_end_series_draft('series-draft',1);
        RAISE EXCEPTION 'Stale series closure was accepted';
      EXCEPTION WHEN serialization_failure THEN NULL; END;
      IF (SELECT data->>'nextRoomId' FROM public.rooms WHERE id='series-old') <> 'series-draft' THEN RAISE EXCEPTION 'Failed closure changed history'; END IF;
      rev := public.eights_save_room_authorized('series-draft',jsonb_set(room_data,'{seriesVotes}','{}'::jsonb),0);
      PERFORM public.eights_end_series_draft('series-draft',rev);
      IF (SELECT data->>'phase' FROM public.rooms WHERE id='series-draft') <> 'ended' OR
         (SELECT data ? 'nextRoomId' FROM public.rooms WHERE id='series-old') THEN
        RAISE EXCEPTION 'Series closure did not update both games';
      END IF;
      IF eights_private.replace_room_identity('{"seriesOwnerId":"series-owner"}'::jsonb,'series-owner','registered')->>'seriesOwnerId' <> 'registered' THEN
        RAISE EXCEPTION 'Link did not update series owner';
      END IF;
    END $$;` })
  run(psql, { input: `DO $$
    DECLARE host_token text; outsider_token text; new_game jsonb; result jsonb;
    BEGIN
      INSERT INTO eights_private.identities (id) VALUES ('continue-host'), ('continue-outsider');
      host_token := eights_private.new_session('continue-host');
      outsider_token := eights_private.new_session('continue-outsider');
      INSERT INTO public.rooms (id,data) VALUES ('continue-old', '{"id":"continue-old","phase":"battle","host":"continue-host","seriesOwnerId":"series-owner","players":[{"id":"continue-host"}]}'::jsonb);
      new_game := '{"id":"continue-new","phase":"draft","host":"continue-host","seriesOwnerId":"series-owner","players":[{"id":"continue-host"}],"prevRoomId":"continue-old","seriesId":"continue-old","seriesIndex":2}'::jsonb;
      PERFORM set_config('request.headers',json_build_object('x-eights-session',outsider_token)::text,true);
      BEGIN
        PERFORM public.eights_continue_series('continue-old',0,new_game);
        RAISE EXCEPTION 'Non-host continued series';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      PERFORM set_config('request.headers',json_build_object('x-eights-session',host_token)::text,true);
      BEGIN
        PERFORM public.eights_continue_series('continue-old',1,new_game);
        RAISE EXCEPTION 'Stale continuation was accepted';
      EXCEPTION WHEN serialization_failure THEN NULL; END;
      IF EXISTS (SELECT 1 FROM public.rooms WHERE id='continue-new') THEN RAISE EXCEPTION 'Failed continuation created a room'; END IF;
      result := public.eights_continue_series('continue-old',0,new_game);
      IF result->>'seriesOwnerId' <> 'series-owner' OR result->>'_revision' <> '0' OR
         (SELECT data->>'phase' FROM public.rooms WHERE id='continue-old') <> 'ended' OR
         (SELECT data->>'nextRoomId' FROM public.rooms WHERE id='continue-old') <> 'continue-new' THEN
        RAISE EXCEPTION 'Continuation did not atomically create and link games';
      END IF;
    END $$;` })
  run(psql, { input: `DO $$
    DECLARE token text; rev bigint;
    BEGIN
      token := eights_private.new_session('helper');
      INSERT INTO public.rooms (id,data) VALUES ('atomic-game',${literal(atomicRoom)});
      PERFORM set_config('request.headers',json_build_object('x-eights-session',token)::text,true);
      BEGIN
        PERFORM public.eights_save_room_variant('atomic-game',1,${literal(atomicResult)},${literal(atomicVariantData)});
        RAISE EXCEPTION 'Stale variant was accepted';
      EXCEPTION WHEN serialization_failure THEN NULL; END;
      BEGIN
        PERFORM public.eights_save_room_variant('atomic-game',0,${literal(atomicResult)},jsonb_set(${literal(atomicVariantData)},'{ownerId}','"host"'));
        RAISE EXCEPTION 'Forged variant owner was accepted';
      EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
      IF EXISTS (SELECT 1 FROM public.combatants WHERE id='atomic-variant') THEN RAISE EXCEPTION 'Failed variant action left a combatant'; END IF;
      rev := public.eights_save_room_variant('atomic-game',0,${literal(atomicResult)},${literal(atomicVariantData)});
      IF rev <> 1 OR NOT EXISTS (SELECT 1 FROM public.combatants WHERE id='atomic-variant' AND owner_id='helper') OR
         (SELECT data->>'phase' FROM public.rooms WHERE id='atomic-game') <> 'battle' THEN
        RAISE EXCEPTION 'Variant and round were not saved together';
      END IF;
    END $$;` })
  run(psql, { input: `DO $$
    DECLARE guest jsonb; account jsonb; linked jsonb;
    BEGIN
      guest := public.eights_guest_session();
      account := public.eights_guest_session();
      PERFORM public.eights_register(account->>'token','Series Link Account','12345');
      INSERT INTO public.rooms (id,data) VALUES
        ('link-series-first',jsonb_build_object('id','link-series-first','phase','ended','host',guest->>'id','seriesOwnerId',guest->>'id','seriesId','link-series-first','nextRoomId','link-series-current','players',jsonb_build_array(jsonb_build_object('id',guest->>'id')))),
        ('link-series-current',jsonb_build_object('id','link-series-current','phase','draft','host',guest->>'id','seriesOwnerId',guest->>'id','seriesId','link-series-first','prevRoomId','link-series-first','players',jsonb_build_array(jsonb_build_object('id',guest->>'id'))));
      PERFORM set_config('request.headers',json_build_object('x-eights-session',account->>'token')::text,true);
      linked := public.eights_link_room_identity('link-series-current',guest->>'token',0);
      IF linked->>'seriesOwnerId' IS DISTINCT FROM account->>'id' OR
         (SELECT data->>'seriesOwnerId' FROM public.rooms WHERE id='link-series-first') IS DISTINCT FROM account->>'id' OR
         (SELECT data->'players'->0->>'id' FROM public.rooms WHERE id='link-series-first') IS DISTINCT FROM guest->>'id' THEN
        RAISE EXCEPTION 'Guest account link did not preserve series ownership and historical players';
      END IF;
      PERFORM public.eights_end_series_draft('link-series-current',(linked->>'_revision')::bigint);
    END $$;` })
  run(psql, { input: `DO $$
    DECLARE token text; rev bigint;
    BEGIN
      INSERT INTO eights_private.identities (id) VALUES ('host') ON CONFLICT DO NOTHING;
      INSERT INTO public.users (id,username,is_super_host) VALUES ('helper','Helper Assistant',true);
      token := eights_private.new_session('helper');
      INSERT INTO public.rooms (id,data) VALUES ('helper-merge',${literal(helperMergeRoom)});
      INSERT INTO eights_private.room_presence (room_id,identity_id,last_seen) VALUES
        ('helper-merge','host',now() - interval '61 seconds'), ('helper-merge','helper',now());
      UPDATE eights_private.host_watch SET since = now() - interval '61 seconds' WHERE room_id = 'helper-merge';
      INSERT INTO eights_private.host_assists (room_id,identity_id) VALUES ('helper-merge','helper');
      PERFORM set_config('request.headers',json_build_object('x-eights-session',token)::text,true);
      rev := public.eights_save_room_authorized('helper-merge',${literal(helperMergeResult)},0);
      IF rev <> 1 OR (SELECT data->>'phase' FROM public.rooms WHERE id='helper-merge') <> 'battle' THEN
        RAISE EXCEPTION 'Assistant could not decline a stalled merge';
      END IF;
    END $$;` })
  run(psql, { input: `DO $$
    DECLARE helper_token text; outsider_token text;
    BEGIN
      helper_token := eights_private.new_session('helper');
      outsider_token := eights_private.new_session('host');
      INSERT INTO public.combatants (id,name,owner_id,owner_name,status) VALUES ('curated-fighter','Fighter','host','Host','published');
      PERFORM set_config('request.headers',json_build_object('x-eights-session',outsider_token)::text,true);
      BEGIN
        PERFORM public.eights_superhost_combatant_action('curated-fighter','induct',NULL,'note');
        RAISE EXCEPTION 'Non-Super Host curated a combatant';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      PERFORM set_config('request.headers',json_build_object('x-eights-session',helper_token)::text,true);
      PERFORM public.eights_superhost_combatant_action('curated-fighter','tags',ARRAY['legend'],NULL);
      PERFORM public.eights_superhost_combatant_action('curated-fighter','induct',NULL,'great story');
      IF NOT (SELECT hall_of_fame AND inducted_by = 'Helper Assistant' AND induction_note = 'great story' AND owner_id = 'host'
        AND tags = ARRAY['legend'] FROM public.combatants WHERE id='curated-fighter') THEN
        RAISE EXCEPTION 'Super Host curation changed the wrong fields';
      END IF;
      PERFORM public.eights_superhost_combatant_action('curated-fighter','remove');
      IF (SELECT hall_of_fame FROM public.combatants WHERE id='curated-fighter') THEN RAISE EXCEPTION 'Hall of Fame removal failed'; END IF;
    END $$;` })
  run(psql, { input: `
    INSERT INTO public.groups (id,name,owner_id,owner_name,status) VALUES ('curated-group','Group','host','Host','published');
    SELECT set_config('test.helper_token',eights_private.new_session('helper'),false);
    SET ROLE anon;
    DO $$ BEGIN
      PERFORM set_config('request.headers',json_build_object('x-eights-session',current_setting('test.helper_token'))::text,true);
      PERFORM public.eights_replace_combatant_groups('curated-fighter',ARRAY['curated-group']);
      IF NOT EXISTS (SELECT 1 FROM public.combatant_groups WHERE combatant_id = 'curated-fighter' AND group_id = 'curated-group') THEN
        RAISE EXCEPTION 'Super Host could not curate a published combatant group';
      END IF;
    END $$;
  ` })
  run(psql, { input: `DO $$ BEGIN
    IF EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND (p.proname LIKE 'eights_admin_%' OR p.proname ~ '_v[0-9]+$')
        AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))) THEN
      RAISE EXCEPTION 'Internal or admin function exposed';
    END IF;
    IF has_table_privilege('anon','public.awards','INSERT,UPDATE,DELETE') OR
       has_table_privilege('authenticated','public.awards','INSERT,UPDATE,DELETE') OR
       has_table_privilege('anon','public.votes','INSERT,UPDATE,DELETE') OR
       has_table_privilege('authenticated','public.votes','INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'Direct award or vote writes remain available';
    END IF;
    IF has_function_privilege('anon','public.save_room(text,jsonb,bigint)','EXECUTE') OR
       has_table_privilege('anon','public.rooms','INSERT') OR has_table_privilege('anon','public.rooms','UPDATE') OR
       has_table_privilege('authenticated','public.rooms','DELETE') THEN
      RAISE EXCEPTION 'Unrestricted room writes remain available';
    END IF;
    IF EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='eights_private' AND has_function_privilege('service_role', p.oid, 'EXECUTE')) THEN
      RAISE EXCEPTION 'service_role has EXECUTE privilege on an eights_private function';
    END IF;
    IF has_function_privilege('service_role', 'eights_private.bracket_act(text,text,jsonb,uuid,bigint)', 'EXECUTE') OR
       has_function_privilege('service_role', 'eights_private.classic_admin_link_guest(text,text,text,jsonb)', 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role still has EXECUTE privilege on leftover eights_private functions';
    END IF;
  END $$;` })
  // Room invitations: host creates/deletes in lobby, invitee updates status from pending only.
  run(psql, { input: `
    SET ROLE anon;
    DO $$
    DECLARE host jsonb; invitee jsonb; outsider jsonb; inv_delete uuid; inv_accept uuid; inv_decline uuid;
    BEGIN
      host := public.eights_guest_session();
      invitee := public.eights_guest_session();
      outsider := public.eights_guest_session();

      PERFORM set_config('request.headers', json_build_object('x-eights-session', host->>'token')::text, true);
      PERFORM public.eights_save_room_authorized('INV-LOBBY', jsonb_build_object(
        'id', 'INV-LOBBY', 'host', host->>'id', 'phase', 'lobby',
        'players', jsonb_build_array(jsonb_build_object('id', host->>'id'), jsonb_build_object('id', outsider->>'id'))
      ), NULL);
      PERFORM public.eights_save_room_authorized('INV-BATTLE', jsonb_build_object(
        'id', 'INV-BATTLE', 'host', host->>'id', 'phase', 'battle',
        'players', jsonb_build_array(jsonb_build_object('id', host->>'id'), jsonb_build_object('id', outsider->>'id'))
      ), NULL);

      -- Host can insert pending invites in a lobby room.
      INSERT INTO public.room_invitations (room_id, invitee_id, invitee_name, invited_by)
        VALUES ('INV-LOBBY', invitee->>'id', 'Invitee', host->>'id') RETURNING id INTO inv_delete;
      INSERT INTO public.room_invitations (room_id, invitee_id, invitee_name, invited_by)
        VALUES ('INV-LOBBY', invitee->>'id', 'Invitee', host->>'id') RETURNING id INTO inv_accept;
      INSERT INTO public.room_invitations (room_id, invitee_id, invitee_name, invited_by)
        VALUES ('INV-LOBBY', invitee->>'id', 'Invitee', host->>'id') RETURNING id INTO inv_decline;

      -- Unauthenticated INSERT rejected.
      PERFORM set_config('request.headers', '{}', true);
      BEGIN
        INSERT INTO public.room_invitations (room_id, invitee_id, invitee_name, invited_by)
          VALUES ('INV-LOBBY', invitee->>'id', 'Invitee', host->>'id');
        RAISE EXCEPTION 'Unauthenticated caller inserted invitation';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;

      -- Non-host player INSERT rejected.
      PERFORM set_config('request.headers', json_build_object('x-eights-session', outsider->>'token')::text, true);
      BEGIN
        INSERT INTO public.room_invitations (room_id, invitee_id, invitee_name, invited_by)
          VALUES ('INV-LOBBY', invitee->>'id', 'Invitee', outsider->>'id');
        RAISE EXCEPTION 'Non-host inserted invitation';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;

      -- Forged invited_by rejected (even by host).
      PERFORM set_config('request.headers', json_build_object('x-eights-session', host->>'token')::text, true);
      BEGIN
        INSERT INTO public.room_invitations (room_id, invitee_id, invitee_name, invited_by)
          VALUES ('INV-LOBBY', invitee->>'id', 'Invitee', outsider->>'id');
        RAISE EXCEPTION 'Host inserted invitation with forged invited_by';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;

      -- Non-pending initial status rejected.
      BEGIN
        INSERT INTO public.room_invitations (room_id, invitee_id, invitee_name, invited_by, status)
          VALUES ('INV-LOBBY', invitee->>'id', 'Invitee', host->>'id', 'accepted');
        RAISE EXCEPTION 'Invitation inserted with non-pending status';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;

      -- Non-lobby room phase rejected.
      BEGIN
        INSERT INTO public.room_invitations (room_id, invitee_id, invitee_name, invited_by)
          VALUES ('INV-BATTLE', invitee->>'id', 'Invitee', host->>'id');
        RAISE EXCEPTION 'Invitation inserted for non-lobby room';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;

      -- Non-invitee (host and outsider) cannot update status.
      UPDATE public.room_invitations SET status = 'accepted' WHERE id = inv_accept;
      IF FOUND THEN RAISE EXCEPTION 'Host updated invitation status'; END IF;
      PERFORM set_config('request.headers', json_build_object('x-eights-session', outsider->>'token')::text, true);
      UPDATE public.room_invitations SET status = 'accepted' WHERE id = inv_accept;
      IF FOUND THEN RAISE EXCEPTION 'Outsider updated invitation status'; END IF;

      -- Invitee cannot update non-status columns.
      PERFORM set_config('request.headers', json_build_object('x-eights-session', invitee->>'token')::text, true);
      BEGIN
        UPDATE public.room_invitations SET room_id = 'INV-BATTLE' WHERE id = inv_accept;
        RAISE EXCEPTION 'Invitee updated room_id';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
      BEGIN
        UPDATE public.room_invitations SET invitee_id = outsider->>'id' WHERE id = inv_accept;
        RAISE EXCEPTION 'Invitee updated invitee_id';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
      BEGIN
        UPDATE public.room_invitations SET invited_by = outsider->>'id' WHERE id = inv_accept;
        RAISE EXCEPTION 'Invitee updated invited_by';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;

      -- Invitee can accept or decline pending invites.
      UPDATE public.room_invitations SET status = 'accepted' WHERE id = inv_accept;
      IF NOT FOUND THEN RAISE EXCEPTION 'Invitee could not accept pending invitation'; END IF;
      UPDATE public.room_invitations SET status = 'declined' WHERE id = inv_decline;
      IF NOT FOUND THEN RAISE EXCEPTION 'Invitee could not decline pending invitation'; END IF;

      -- Invitee cannot update invites that are no longer pending.
      UPDATE public.room_invitations SET status = 'declined' WHERE id = inv_accept;
      IF FOUND THEN RAISE EXCEPTION 'Invitee updated already-accepted invitation'; END IF;
      UPDATE public.room_invitations SET status = 'accepted' WHERE id = inv_decline;
      IF FOUND THEN RAISE EXCEPTION 'Invitee updated already-declined invitation'; END IF;

      -- Non-host (invitee and outsider) cannot delete an invite.
      DELETE FROM public.room_invitations WHERE id = inv_delete;
      IF FOUND THEN RAISE EXCEPTION 'Invitee deleted invitation'; END IF;
      PERFORM set_config('request.headers', json_build_object('x-eights-session', outsider->>'token')::text, true);
      DELETE FROM public.room_invitations WHERE id = inv_delete;
      IF FOUND THEN RAISE EXCEPTION 'Outsider deleted invitation'; END IF;

      -- Host can delete an invite.
      PERFORM set_config('request.headers', json_build_object('x-eights-session', host->>'token')::text, true);
      DELETE FROM public.room_invitations WHERE id = inv_delete;
      IF NOT FOUND THEN RAISE EXCEPTION 'Host could not delete invitation'; END IF;
    END $$;
  ` })
  // Portraits: only the combatant's own record grants access, whatever a room says.
  run(psql, { input: `
    DO $$
    DECLARE owner jsonb := public.eights_guest_session(); other jsonb := public.eights_guest_session(); account jsonb := public.eights_guest_session();
      save jsonb; again jsonb; first uuid := gen_random_uuid(); request uuid; shown public.combatant_portraits%ROWTYPE; files jsonb; name text;
    BEGIN
      INSERT INTO public.combatants(id, name, owner_id, status) VALUES ('portrait-a', 'Sketchy', owner->>'id', 'stashed'), ('portrait-b', 'Loaned', owner->>'id', 'published');
      -- Another player drafted and hosts with the owner's published combatant.
      INSERT INTO public.rooms(id, data) VALUES ('PORTRAIT', jsonb_build_object('id', 'PORTRAIT', 'host', other->>'id', 'phase', 'draft',
        'players', jsonb_build_array(jsonb_build_object('id', other->>'id')),
        'combatants', jsonb_build_object(other->>'id', jsonb_build_array(jsonb_build_object('id', 'portrait-b', 'ownerId', other->>'id')))));
      FOREACH name IN ARRAY ARRAY['portrait-a', 'portrait-b', 'missing'] LOOP
        IF public.eights_portrait_open(other->>'token', name) <> '{"error":"not_owner"}' OR
           public.eights_portrait_begin(other->>'token', name, gen_random_uuid(), true, 0) <> '{"error":"not_owner"}' THEN
          RAISE EXCEPTION 'Portrait access for % went beyond its owner', name;
        END IF;
      END LOOP;
      IF public.eights_portrait_open(owner->>'id', 'portrait-a') <> '{"error":"session"}' THEN RAISE EXCEPTION 'A public ID opened a drawing'; END IF;
      IF public.eights_portrait_open(owner->>'token', 'portrait-a') <> '{"version":0}' THEN RAISE EXCEPTION 'New drawing version is wrong'; END IF;

      -- Save for later publishes nothing. A repeated request returns the first result.
      IF public.eights_portrait_begin(owner->>'token', 'portrait-a', first, false, 0) <> '{"ready":true}' THEN RAISE EXCEPTION 'Owner could not save'; END IF;
      IF public.eights_portrait_finish(other->>'token', first, 0, 'x.psd', NULL, 512) <> '{"error":"invalid"}' THEN RAISE EXCEPTION 'Another player finished a save'; END IF;
      IF public.eights_portrait_finish(owner->>'token', first, 0, 'x.psd', 'x.png', 512) <> '{"error":"invalid"}' THEN RAISE EXCEPTION 'A private save published an image'; END IF;
      save := public.eights_portrait_finish(owner->>'token', first, 0, 'one.psd', NULL, 512);
      again := public.eights_portrait_finish(owner->>'token', first, 0, 'other.psd', NULL, 512);
      IF save <> '{"version":1}' OR again <> save OR public.eights_portrait_begin(owner->>'token', 'portrait-a', first, false, 0) <> save THEN
        RAISE EXCEPTION 'Save or retry result is wrong';
      END IF;
      IF EXISTS (SELECT 1 FROM public.combatant_portraits) OR
         public.eights_portrait_open(owner->>'token', 'portrait-a') <> '{"version":1,"path":"one.psd"}' THEN
        RAISE EXCEPTION 'A private save is visible or lost';
      END IF;

      -- An older version never replaces a newer one, at the start or at the end.
      request := gen_random_uuid();
      IF public.eights_portrait_begin(owner->>'token', 'portrait-a', request, true, 0)->>'error' <> 'conflict' THEN RAISE EXCEPTION 'A stale save started'; END IF;
      PERFORM public.eights_portrait_begin(owner->>'token', 'portrait-a', request, true, 1);
      first := gen_random_uuid();
      PERFORM public.eights_portrait_begin(owner->>'token', 'portrait-a', first, true, 1);
      PERFORM public.eights_portrait_finish(owner->>'token', request, 1, 'two.psd', 'two.png', 512);
      save := public.eights_portrait_finish(owner->>'token', first, 1, 'late.psd', 'late.png', 512);
      IF save->>'error' <> 'conflict' OR (save->>'version')::int <> 2 THEN RAISE EXCEPTION 'Two devices saved over each other: %', save; END IF;
      save := public.eights_portrait_finish(owner->>'token', request, 1, 'two.psd', 'two.png', 512);
      IF (SELECT count(*) FROM public.combatant_portraits) <> 1 THEN RAISE EXCEPTION 'A retry added an image'; END IF;
      SELECT * INTO shown FROM public.combatant_portraits;
      IF shown.submitted_by <> owner->>'id' OR save->'portrait'->>'image_path' <> 'two.png' THEN RAISE EXCEPTION 'Submission record is wrong'; END IF;
      files := public.eights_portrait_trash('[]');
      IF files <> '[{"bucket":"portrait-drawings","path":"one.psd"}]' THEN RAISE EXCEPTION 'Wrong files queued after a save: %', files; END IF;
      PERFORM public.eights_portrait_discard('[{"bucket":"portrait-drawings","path":"two.psd"},{"bucket":"portraits","path":"two.png"},{"bucket":"portrait-drawings","path":"late.psd"}]');
      IF public.eights_portrait_trash(files) <> '[{"bucket":"portrait-drawings","path":"late.psd"}]' THEN RAISE EXCEPTION 'A file in use was queued'; END IF;

      -- Access follows ownership through registration, account linking and expiry.
      PERFORM public.eights_register(owner->>'token', 'Portrait Owner', '24680');
      IF public.eights_portrait_open(owner->>'token', 'portrait-a')->>'path' <> 'two.psd' THEN RAISE EXCEPTION 'Registration lost the drawing'; END IF;
      INSERT INTO public.combatants(id, name, owner_id) VALUES ('portrait-c', 'Guest made', other->>'id');
      PERFORM public.eights_register(account->>'token', 'Portrait Account', '24680');
      PERFORM public.eights_admin_link_guest_v1(other->>'id', account->>'id', 'Portrait Account', '[]');
      IF public.eights_portrait_open(account->>'token', 'portrait-c') <> '{"version":0}' OR
         public.eights_portrait_open(other->>'token', 'portrait-c') <> '{"error":"session"}' THEN
        RAISE EXCEPTION 'Access did not follow the linked account';
      END IF;

      -- Removing an image keeps its record and brings back the one before it.
      request := gen_random_uuid();
      PERFORM public.eights_portrait_begin(owner->>'token', 'portrait-a', request, true, 2);
      save := public.eights_portrait_finish(owner->>'token', request, 2, 'three.psd', 'three.png', 512);
      IF NOT public.eights_portrait_remove((save->'portrait'->>'id')::uuid) OR public.eights_portrait_remove(gen_random_uuid()) THEN RAISE EXCEPTION 'Removal result is wrong'; END IF;
      IF (SELECT image_path FROM public.combatant_portraits WHERE combatant_id = 'portrait-a' AND removed_at IS NULL ORDER BY submitted_at DESC LIMIT 1) <> 'two.png' THEN
        RAISE EXCEPTION 'The earlier portrait did not return';
      END IF;
      IF NOT public.eights_portrait_trash('[]') @> '[{"bucket":"portraits","path":"three.png"}]' THEN RAISE EXCEPTION 'A removed image was kept'; END IF;

      -- Deleting a stashed combatant takes its files with it.
      PERFORM set_config('request.headers', json_build_object('x-eights-session', owner->>'token')::text, true);
      IF NOT public.eights_delete_stashed_combatant('portrait-a') THEN RAISE EXCEPTION 'Stashed combatant was not deleted'; END IF;
      files := public.eights_portrait_trash('[]');
      IF NOT files @> '[{"path":"two.png"},{"path":"three.psd"}]' OR EXISTS (SELECT 1 FROM public.combatant_portraits WHERE combatant_id = 'portrait-a') THEN
        RAISE EXCEPTION 'Deleted combatant left files behind: %', files;
      END IF;

      -- Abandoned uploads are swept once and cannot be finished later.
      request := gen_random_uuid();
      PERFORM public.eights_portrait_begin(owner->>'token', 'portrait-b', request, true, 0);
      IF NOT public.eights_portrait_trash(files, '-1 minute') @> jsonb_build_array(jsonb_build_object('path', 'incoming/' || request || '.psd')) OR
         public.eights_portrait_finish(owner->>'token', request, 0, 'x.psd', 'x.png', 512) <> '{"error":"invalid"}' THEN
        RAISE EXCEPTION 'Abandoned upload was not cleaned up';
      END IF;

      FOR i IN 1..20 LOOP save := public.eights_portrait_begin(owner->>'token', 'portrait-b', gen_random_uuid(), false, 0); END LOOP;
      IF save <> '{"error":"rate_limit"}' THEN RAISE EXCEPTION 'Saves are not limited'; END IF;

      FOREACH name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF has_table_privilege(name, 'public.combatant_portraits', 'INSERT,UPDATE,DELETE,TRUNCATE') OR
           has_table_privilege(name, 'eights_private.portrait_drawings', 'SELECT') OR
           EXISTS (SELECT 1 FROM pg_proc WHERE proname LIKE 'eights_portrait_%' AND has_function_privilege(name, oid, 'EXECUTE')) THEN
          RAISE EXCEPTION 'Portrait data is open to %', name;
        END IF;
      END LOOP;
      -- Leave a drawing and an image for the restore rehearsal.
      INSERT INTO eights_private.portrait_drawings VALUES ('portrait-b', 'kept.psd', 1);
      INSERT INTO public.combatant_portraits(combatant_id, image_path, width, height, submitted_by) VALUES ('portrait-b', 'kept.png', 512, 512, owner->>'id');
    END $$;
  ` })
  // A result gets the database's time, whatever the resolving device's clock says.
  run(psql, { input: `
    DO $$
    DECLARE host jsonb := public.eights_guest_session(); game jsonb; done jsonb; saved jsonb; stale jsonb; outcome jsonb; device bigint;
      began bigint; stamp bigint; rev bigint; old_round jsonb := '{"id":"old","number":1,"winner":{"id":"a"},"resolvedAt":4102444800000}';
    BEGIN
      PERFORM set_config('request.headers', json_build_object('x-eights-session', host->>'token')::text, true);
      game := jsonb_build_object('id', 'CLOCK', 'host', host->>'id', 'phase', 'voting', 'currentRound', 2,
        'players', jsonb_build_array(jsonb_build_object('id', host->>'id')), 'combatants', '{}'::jsonb,
        'rounds', jsonb_build_array(old_round, '{"id":"new","number":2,"winner":null,"picks":{}}'::jsonb));
      INSERT INTO public.rooms(id, data) VALUES ('CLOCK', game);
      rev := 0;
      FOREACH outcome IN ARRAY ARRAY['{"winner":{"id":"a"}}', '{"winner":null,"draw":{"combatantIds":["a","b"]}}',
        '{"winner":null,"draw":{"combatantIds":["a","b"]},"drawOutcome":"all_advance","merge":{"toId":"c"}}']::jsonb[] LOOP
        FOREACH device IN ARRAY ARRAY[1, 4102444800000] LOOP
          began := floor(extract(epoch FROM clock_timestamp()) * 1000);
          -- A time sent by the device is ignored too.
          done := jsonb_set(game, '{rounds,1}', game->'rounds'->1 || outcome || jsonb_build_object('resolvedAt', device, 'serverResolvedAt', device));
          rev := public.eights_save_room_authorized('CLOCK', jsonb_set(done, '{phase}', '"battle"'), rev);
          SELECT data INTO saved FROM public.rooms WHERE id = 'CLOCK';
          stamp := (saved->'rounds'->1->>'serverResolvedAt')::bigint;
          IF stamp IS NULL OR stamp < began OR stamp > extract(epoch FROM clock_timestamp()) * 1000 THEN RAISE EXCEPTION 'Result time followed the device: %', saved; END IF;
          IF (saved->'rounds'->1) - 'serverResolvedAt' <> (done->'rounds'->1) - 'serverResolvedAt' THEN RAISE EXCEPTION 'Stamping changed the round: %', saved; END IF;
          -- The resolving device may save again before it has read the time back.
          PERFORM pg_sleep(.005);
          stale := jsonb_set(saved #- '{rounds,1,serverResolvedAt}', '{rounds,1,chat}', '["Good fight"]');
          rev := public.eights_save_room_authorized('CLOCK', stale, rev);
          SELECT data INTO saved FROM public.rooms WHERE id = 'CLOCK';
          IF (saved->'rounds'->1->>'serverResolvedAt')::bigint IS DISTINCT FROM stamp OR saved->'rounds'->1->'chat' IS NULL THEN RAISE EXCEPTION 'An older copy changed the result time'; END IF;
          -- Rounds resolved before this existed are history and stay untouched.
          IF saved->'rounds'->0 <> old_round THEN RAISE EXCEPTION 'An earlier result was changed: %', saved->'rounds'->0; END IF;
          -- Undone, even from a copy holding the old time, the round has no result time.
          rev := public.eights_save_room_authorized('CLOCK', jsonb_set(game, '{rounds,1,serverResolvedAt}', to_jsonb(stamp)), rev);
          IF (SELECT data->'rounds'->1 ? 'serverResolvedAt' FROM public.rooms WHERE id = 'CLOCK') THEN RAISE EXCEPTION 'An undone result kept its time'; END IF;
        END LOOP;
      END LOOP;
      -- Delegated evolutions and merges take the same path.
      IF EXISTS (SELECT 1 FROM public.rooms WHERE id IN ('actual-game', 'decline-game', 'merge-game') AND NOT data->'rounds'->0 ? 'serverResolvedAt') THEN
        RAISE EXCEPTION 'A delegated result has no server time';
      END IF;
      DELETE FROM public.rooms WHERE id = 'CLOCK';
    END $$;
  ` })
  process.stdout.write('Portrait ownership, conflicts, retries, removal, cleanup and result times passed.\n')
  process.stdout.write('Fresh schema loaded and structural checks passed.\n')
  // Rehearse a data-only restore on a second database. Keep the dump inside
  // this disposable container and never connect to the developer's stack.
  run(psql, { input: `
    DO $$ DECLARE guest jsonb := public.eights_guest_session();
    BEGIN
      PERFORM public.eights_register(guest->>'token', 'Restore Player', '24680');
      INSERT INTO public.combatants(id, name, owner_id, lineage)
        VALUES ('restore-fox', 'Lantern Fox', guest->>'id', '{"rootId":"restore-fox"}');
    END $$;
    -- A bracket lives mostly outside the rooms table, so restore one that is mid-draft.
    DO $$ DECLARE host jsonb := public.eights_guest_session(); slot jsonb; view jsonb;
    BEGIN
      PERFORM public.eights_register(host->>'token', 'Restore Keeper', '24680');
      PERFORM set_config('request.headers', json_build_object('x-eights-session', host->>'token')::text, true);
      PERFORM public.eights_save_room_authorized('RESTOREBRACKET', jsonb_build_object('id', 'RESTOREBRACKET', 'code', 'RESTOREBRACKET', 'mode', 'brackets',
        'phase', 'lobby', 'host', host->'id', 'rounds', '[]'::jsonb, 'combatants', '{}'::jsonb, 'settings', '{"fieldSize":4,"arenaCount":2}'::jsonb,
        'players', jsonb_build_array(jsonb_build_object('id', host->'id', 'name', 'Keeper'))), NULL);
      view := public.eights_bracket_act('RESTOREBRACKET', 'start_draft', '{}', gen_random_uuid(), 0);
      FOR slot IN SELECT value FROM jsonb_array_elements(view#>'{draft,mine}') LOOP
        PERFORM public.eights_bracket_act('RESTOREBRACKET', 'submit_slot',
          jsonb_build_object('slotId', slot->'slotId', 'work', jsonb_build_object('name', 'Kept ' || (slot->>'kind') || (slot->>'number'))), gen_random_uuid(), NULL);
      END LOOP;
      IF (SELECT count(*) FROM eights_private.bracket_slots WHERE status = 'submitted') <> 6 THEN RAISE EXCEPTION 'The bracket to restore is incomplete'; END IF;
      PERFORM public.eights_bracket_act('RESTOREBRACKET', 'reopen_slot', jsonb_build_object('slotId', slot->'slotId'), gen_random_uuid(), NULL);
      PERFORM public.eights_bracket_act('RESTOREBRACKET', 'save_work', jsonb_build_object('slotId', slot->'slotId', 'work', '{"name":"Unfinished private idea","bio":"Keep this draft"}'::jsonb), gen_random_uuid(), NULL);
      PERFORM public.eights_bracket_act('RESTOREBRACKET', 'pass_off', jsonb_build_object('slotId', slot->'slotId'), gen_random_uuid(), NULL);

    END $$;
    CREATE DATABASE rehearsal;
  ` })
  const target = [...psql, '-d', 'rehearsal']
  run(target, { input: 'CREATE PUBLICATION supabase_realtime;' + storageStub })
  for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
    run([...target, '-1', '-f', '-'], { input: readFileSync(new URL(file, migrations), 'utf8') })
  }
  run(['exec', container, 'pg_dump', '-U', 'postgres', '-d', 'postgres', '-n', 'public',
    '-n', 'eights_private', '--data-only', '--disable-triggers', '-f', '/tmp/game.sql'])
  run([...target, '-1', '-f', '/tmp/game.sql'])
  // Compare every row, including award history and private identity mappings,
  // without printing game records or credential material to CI logs.
  const fingerprint = `
    SELECT format('SELECT %L, count(*), md5(string_agg(to_jsonb(r)::text, chr(10) ORDER BY to_jsonb(r)::text)) FROM %I.%I r',
      schemaname || '.' || tablename, schemaname, tablename)
    FROM pg_tables WHERE schemaname IN ('public','eights_private') ORDER BY schemaname, tablename
    \\gexec
  `
  const source = run([...psql, '-At'], { input: fingerprint })
  if (!source || source !== run([...target, '-At'], { input: fingerprint })) {
    throw new Error('Restored data differs from source')
  }
  run(target, { input: checks })
  run(target, { input: `
    TRUNCATE eights_private.sessions, eights_private.guest_recovery,
      eights_private.host_assists, eights_private.host_watch,
      eights_private.room_presence, eights_private.round_writers;
    SET ROLE anon;
    DO $$ DECLARE actor jsonb := public.eights_login('Restore Player', '24680');
    BEGIN
      IF actor->>'token' IS NULL OR NOT EXISTS (
        SELECT FROM public.combatants WHERE id = 'restore-fox'
          AND owner_id = actor->>'id' AND lineage->>'rootId' = 'restore-fox'
      ) THEN RAISE EXCEPTION 'Restored sign-in, ownership or lineage failed'; END IF;
    END $$;
  ` })
  run(target, { input: `
    SET ROLE anon;
    DO $$ DECLARE actor jsonb := public.eights_login('Restore Keeper', '24680'); view jsonb; kept jsonb;
    BEGIN
      PERFORM set_config('request.headers', json_build_object('x-eights-session', actor->>'token')::text, true);
      view := public.eights_bracket_view('RESTOREBRACKET');
      kept := view#>'{draft,kept,0}';
      IF kept#>>'{work,name}' IS DISTINCT FROM 'Unfinished private idea' THEN RAISE EXCEPTION 'Restored private work missing'; END IF;
      PERFORM set_config('request.headers', '{}', true);
      IF public.eights_bracket_view('RESTOREBRACKET')::text LIKE '%Unfinished private idea%' THEN RAISE EXCEPTION 'Restored work leaked'; END IF;
      PERFORM set_config('request.headers', json_build_object('x-eights-session', actor->>'token')::text, true);
      view := public.eights_bracket_act('RESTOREBRACKET', 'take_on', jsonb_build_object('slotId', kept->'slotId'), gen_random_uuid(), NULL);
      IF NOT EXISTS (SELECT FROM jsonb_array_elements(view#>'{draft,mine}') s WHERE s->>'slotId' = kept->>'slotId' AND s#>>'{work,bio}' = 'Keep this draft') THEN
        RAISE EXCEPTION 'Restored Block work could not be reclaimed';
      END IF;
    END $$;
  ` })
  process.stdout.write('Isolated restore, data comparison and fresh sign-in passed.\n')
} finally {
  if (container) run(['rm', '-f', container], { stdio: 'ignore' })
}
