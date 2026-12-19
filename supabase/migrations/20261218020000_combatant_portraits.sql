-- Optional combatant portraits. See docs/eights-klecks-portrait-plan.txt.
-- No backfill: combatants without a portrait keep working as they do today.

-- Every submitted image. Readable like the combatant's name and bio, written only by the server.
CREATE TABLE public.combatant_portraits (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    combatant_id text NOT NULL REFERENCES public.combatants(id) ON DELETE CASCADE,
    image_path text NOT NULL UNIQUE,
    width integer NOT NULL,
    height integer NOT NULL,
    submitted_by text NOT NULL,
    submitted_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    removed_at timestamp with time zone
);
CREATE INDEX combatant_portraits_latest ON public.combatant_portraits (combatant_id, submitted_at DESC);
ALTER TABLE public.combatant_portraits ENABLE ROW LEVEL SECURITY;
CREATE POLICY "public read portraits" ON public.combatant_portraits FOR SELECT USING (true);
REVOKE ALL ON TABLE public.combatant_portraits FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.combatant_portraits TO anon, authenticated, service_role;
ALTER PUBLICATION supabase_realtime ADD TABLE public.combatant_portraits;

-- The one editable drawing per combatant. Its existence is private too, so it must never
-- be exposed through the API or added to the Realtime publication.
CREATE TABLE eights_private.portrait_drawings (
    combatant_id text PRIMARY KEY REFERENCES public.combatants(id) ON DELETE CASCADE,
    psd_path text NOT NULL,
    version bigint NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

-- One row per save attempt. The request ID makes a retry return the first result.
CREATE TABLE eights_private.portrait_saves (
    request_id uuid PRIMARY KEY,
    actor_id text NOT NULL,
    combatant_id text NOT NULL,
    is_submission boolean NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    result jsonb,
    is_swept boolean DEFAULT false NOT NULL
);
CREATE INDEX portrait_saves_actor ON eights_private.portrait_saves (actor_id, created_at DESC);

-- Files to delete. Filled inside the transaction that stops using them and emptied afterwards.
CREATE TABLE eights_private.portrait_trash (
    bucket text NOT NULL,
    path text NOT NULL,
    PRIMARY KEY (bucket, path)
);

ALTER TABLE eights_private.portrait_drawings ENABLE ROW LEVEL SECURITY;
ALTER TABLE eights_private.portrait_saves ENABLE ROW LEVEL SECURITY;
ALTER TABLE eights_private.portrait_trash ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE eights_private.portrait_drawings, eights_private.portrait_saves, eights_private.portrait_trash
  FROM PUBLIC, anon, authenticated, service_role;

-- However a combatant is deleted, its files follow.
CREATE FUNCTION eights_private.trash_portrait_file() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  INSERT INTO eights_private.portrait_trash (bucket, path)
    VALUES (TG_ARGV[0], to_jsonb(OLD)->>TG_ARGV[1]) ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER trash_image AFTER DELETE ON public.combatant_portraits
  FOR EACH ROW EXECUTE FUNCTION eights_private.trash_portrait_file('portraits', 'image_path');
CREATE TRIGGER trash_psd AFTER DELETE ON eights_private.portrait_drawings
  FOR EACH ROW EXECUTE FUNCTION eights_private.trash_portrait_file('portrait-drawings', 'psd_path');
CREATE TRIGGER trash_old_psd AFTER UPDATE OF psd_path ON eights_private.portrait_drawings
  FOR EACH ROW WHEN (OLD.psd_path IS DISTINCT FROM NEW.psd_path)
  EXECUTE FUNCTION eights_private.trash_portrait_file('portrait-drawings', 'psd_path');

-- Who is asking, and do they own this combatant right now? The combatant's own record is the
-- only thing that grants access. A room's ownerId, host and helper never do.
CREATE FUNCTION eights_private.portrait_access_error(p_token text, p_combatant_id text) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT CASE
    WHEN eights_private.session_identity(p_token) IS NULL THEN 'session'
    WHEN NOT EXISTS (SELECT 1 FROM public.combatants
      WHERE id = p_combatant_id AND owner_id = eights_private.session_identity(p_token)) THEN 'not_owner'
  END
$$;

CREATE FUNCTION eights_private.portrait_conflict(p_combatant_id text, p_expected_version bigint) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT jsonb_build_object('error', 'conflict', 'version', version, 'updatedAt', updated_at)
  FROM (SELECT 1) one LEFT JOIN eights_private.portrait_drawings ON combatant_id = p_combatant_id
  WHERE COALESCE(version, 0) IS DISTINCT FROM p_expected_version
$$;

CREATE FUNCTION public.eights_portrait_open(p_token text, p_combatant_id text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COALESCE(
    (SELECT jsonb_build_object('error', problem) FROM eights_private.portrait_access_error(p_token, p_combatant_id) problem
      WHERE problem IS NOT NULL),
    (SELECT jsonb_build_object('version', version, 'path', psd_path) FROM eights_private.portrait_drawings
      WHERE combatant_id = p_combatant_id),
    '{"version":0}'::jsonb)
$$;

CREATE FUNCTION public.eights_portrait_begin(p_token text, p_combatant_id text, p_request_id uuid, p_submit boolean, p_expected_version bigint) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := eights_private.session_identity(p_token);
DECLARE problem text := eights_private.portrait_access_error(p_token, p_combatant_id);
DECLARE existing eights_private.portrait_saves%ROWTYPE; conflict jsonb;
BEGIN
  IF problem IS NOT NULL THEN RETURN jsonb_build_object('error', problem); END IF;
  IF p_request_id IS NULL OR p_submit IS NULL OR p_expected_version IS NULL THEN RETURN '{"error":"invalid"}'; END IF;
  -- One save at a time for each player keeps the limits below exact.
  PERFORM pg_advisory_xact_lock(hashtextextended('portrait:' || actor, 0));
  SELECT * INTO existing FROM eights_private.portrait_saves WHERE request_id = p_request_id FOR UPDATE;
  IF FOUND THEN
    IF existing.combatant_id <> p_combatant_id OR existing.is_submission <> p_submit OR
       (existing.is_swept AND existing.result IS NULL) THEN
      RETURN '{"error":"invalid"}';
    END IF;
    -- The combatant changed owner mid-save, as when a guest's seat is linked to an account.
    -- Access was checked above, so its owner now may continue the save or collect its result.
    IF existing.actor_id <> actor THEN
      UPDATE eights_private.portrait_saves SET actor_id = actor WHERE request_id = p_request_id;
    END IF;
    IF existing.result IS NOT NULL THEN RETURN existing.result; END IF;
  END IF;
  conflict := eights_private.portrait_conflict(p_combatant_id, p_expected_version);
  IF conflict IS NOT NULL THEN RETURN conflict; END IF;
  IF existing.request_id IS NULL THEN
    IF (SELECT count(*) FILTER (WHERE created_at > now() - interval '10 minutes') >= 20 OR count(*) >= 150
        FROM eights_private.portrait_saves WHERE actor_id = actor AND created_at > now() - interval '1 day') THEN
      RETURN '{"error":"rate_limit"}';
    END IF;
    INSERT INTO eights_private.portrait_saves (request_id, actor_id, combatant_id, is_submission)
      VALUES (p_request_id, actor, p_combatant_id, p_submit);
  END IF;
  RETURN '{"ready":true}';
END;
$$;

-- The second call runs after the function has checked the files. Everything changes together or not at all.
CREATE FUNCTION public.eights_portrait_finish(p_token text, p_request_id uuid, p_expected_version bigint, p_psd_path text, p_image_path text, p_size integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := eights_private.session_identity(p_token);
DECLARE save eights_private.portrait_saves%ROWTYPE; conflict jsonb; outcome jsonb; portrait public.combatant_portraits%ROWTYPE;
BEGIN
  IF actor IS NULL THEN RETURN '{"error":"session"}'; END IF;
  SELECT * INTO save FROM eights_private.portrait_saves WHERE request_id = p_request_id AND actor_id = actor FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"invalid"}'; END IF;
  -- Serializes saves from other devices, transfers and deletion.
  PERFORM 1 FROM public.combatants WHERE id = save.combatant_id AND owner_id = actor FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"not_owner"}'; END IF;
  IF save.result IS NOT NULL THEN RETURN save.result; END IF;
  IF save.is_swept OR p_expected_version IS NULL THEN RETURN '{"error":"invalid"}'; END IF;
  conflict := eights_private.portrait_conflict(save.combatant_id, p_expected_version);
  IF conflict IS NOT NULL THEN RETURN conflict; END IF;
  -- The first call comes before any file work, to see whether the save may go ahead.
  IF p_psd_path IS NULL THEN RETURN jsonb_build_object('ready', true, 'submit', save.is_submission); END IF;
  IF (p_image_path IS NOT NULL) <> save.is_submission THEN RETURN '{"error":"invalid"}'; END IF;

  INSERT INTO eights_private.portrait_drawings (combatant_id, psd_path, version) VALUES (save.combatant_id, p_psd_path, 1)
    ON CONFLICT (combatant_id) DO UPDATE SET psd_path = EXCLUDED.psd_path, version = eights_private.portrait_drawings.version + 1, updated_at = now();
  outcome := jsonb_build_object('version', p_expected_version + 1);
  IF save.is_submission THEN
    INSERT INTO public.combatant_portraits (combatant_id, image_path, width, height, submitted_by)
      VALUES (save.combatant_id, p_image_path, p_size, p_size, actor) RETURNING * INTO portrait;
    outcome := outcome || jsonb_build_object('portrait', to_jsonb(portrait));
  END IF;
  UPDATE eights_private.portrait_saves SET result = outcome WHERE request_id = p_request_id;
  RETURN outcome;
END;
$$;

CREATE FUNCTION public.eights_portrait_remove(p_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE removed_path text;
BEGIN
  UPDATE public.combatant_portraits SET removed_at = now() WHERE id = p_id AND removed_at IS NULL RETURNING image_path INTO removed_path;
  IF NOT FOUND THEN RETURN EXISTS (SELECT 1 FROM public.combatant_portraits WHERE id = p_id); END IF;
  INSERT INTO eights_private.portrait_trash (bucket, path) VALUES ('portraits', removed_path) ON CONFLICT DO NOTHING;
  RETURN true;
END;
$$;

-- Returns files that nothing uses. Passing back the ones already deleted clears them.
-- Upload links last two hours, so a day is long enough to call an upload abandoned.
CREATE FUNCTION public.eights_portrait_trash(p_deleted jsonb, p_abandoned_after interval DEFAULT '1 day') RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  DELETE FROM eights_private.portrait_trash t USING jsonb_array_elements(COALESCE(p_deleted, '[]')) d
    WHERE t.bucket = d->>'bucket' AND t.path = d->>'path';
  WITH old AS (
    UPDATE eights_private.portrait_saves SET is_swept = true
      WHERE NOT is_swept AND created_at < now() - p_abandoned_after RETURNING request_id
  )
  INSERT INTO eights_private.portrait_trash (bucket, path)
    SELECT 'portrait-drawings', 'incoming/' || request_id || extension FROM old, unnest(ARRAY['.psd', '.png']) extension
    ON CONFLICT DO NOTHING;
  -- Keep results long enough for any realistic retry.
  DELETE FROM eights_private.portrait_saves WHERE created_at < now() - interval '30 days' AND is_swept;
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('bucket', bucket, 'path', path)), '[]')
    FROM (SELECT * FROM eights_private.portrait_trash LIMIT 100) batch);
END;
$$;

-- A checked file that a failed save leaves behind.
CREATE FUNCTION public.eights_portrait_discard(p_files jsonb) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  INSERT INTO eights_private.portrait_trash (bucket, path)
    SELECT f->>'bucket', f->>'path' FROM jsonb_array_elements(p_files) f
    WHERE NOT EXISTS (SELECT 1 FROM public.combatant_portraits WHERE image_path = f->>'path' AND removed_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM eights_private.portrait_drawings WHERE psd_path = f->>'path')
    ON CONFLICT DO NOTHING
$$;

-- A finished round shows the portrait from that time. Portraits carry the database clock, so a
-- round needs a time from the same clock: resolvedAt comes from the resolving device. The time
-- belongs to the result. Later saves from an older copy of the game cannot drop or change it.
-- Rounds resolved before this migration stay exactly as they are. Having no such time, they
-- are known to be older than every portrait.
CREATE FUNCTION eights_private.round_resolved(p_round jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT COALESCE(p_round->'winner', 'null') <> 'null' OR COALESCE(p_round->'draw', 'null') NOT IN ('null', 'false')
$$;
CREATE FUNCTION eights_private.stamp_round_results() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE stamp jsonb := jsonb_build_object('serverResolvedAt', floor(extract(epoch FROM clock_timestamp()) * 1000));
DECLARE rounds jsonb;
BEGIN
  IF jsonb_typeof(NEW.data->'rounds') IS DISTINCT FROM 'array' THEN RETURN NEW; END IF;
  SELECT jsonb_agg((r.round - 'serverResolvedAt') || CASE
      WHEN NOT eights_private.round_resolved(r.round) THEN '{}'
      WHEN NOT eights_private.round_resolved(before.round) THEN stamp
      WHEN before.round ? 'serverResolvedAt' THEN jsonb_build_object('serverResolvedAt', before.round->'serverResolvedAt')
      ELSE '{}' END ORDER BY r.n)
    INTO rounds
    FROM jsonb_array_elements(NEW.data->'rounds') WITH ORDINALITY r(round, n)
    LEFT JOIN LATERAL (
      SELECT o.round FROM jsonb_array_elements(CASE jsonb_typeof(OLD.data->'rounds') WHEN 'array' THEN OLD.data->'rounds' ELSE '[]' END)
        WITH ORDINALITY o(round, n)
      WHERE COALESCE(o.round->>'id', o.n::text) = COALESCE(r.round->>'id', r.n::text) LIMIT 1
    ) before ON true;
  NEW.data := jsonb_set(NEW.data, '{rounds}', COALESCE(rounds, '[]'));
  RETURN NEW;
END;
$$;
CREATE TRIGGER stamp_round_results BEFORE UPDATE OF data ON public.rooms
  FOR EACH ROW WHEN (OLD.data->'rounds' IS DISTINCT FROM NEW.data->'rounds')
  EXECUTE FUNCTION eights_private.stamp_round_results();

-- Only the Edge Functions may call these. They verify the session or the admin token first.
DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['eights_portrait_open(text,text)', 'eights_portrait_begin(text,text,uuid,boolean,bigint)',
    'eights_portrait_finish(text,uuid,bigint,text,text,integer)', 'eights_portrait_remove(uuid)',
    'eights_portrait_trash(jsonb,interval)', 'eights_portrait_discard(jsonb)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION public.' || name || ' FROM PUBLIC, anon, authenticated, service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.' || name || ' TO service_role';
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION eights_private.round_resolved(jsonb), eights_private.stamp_round_results(),
  eights_private.trash_portrait_file(), eights_private.portrait_access_error(text, text),
  eights_private.portrait_conflict(text, bigint) FROM PUBLIC, anon, authenticated, service_role;

-- No storage policies are added, so nobody can list, upload or read through the API.
-- Public images are reachable only by their long random path.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES
  ('portraits', 'portraits', true, 2097152, ARRAY['image/png']),
  ('portrait-drawings', 'portrait-drawings', false, 41943040, ARRAY['image/vnd.adobe.photoshop', 'image/png'])
  ON CONFLICT (id) DO UPDATE SET public = EXCLUDED.public, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;
