-- The new write path is tested alongside the legacy save_room endpoint. It is
-- not the default until delegated evolution, guest linking, and admin actions
-- have compatible server-validated paths.
CREATE FUNCTION eights_private.current_assistant(p_room_id text, p_actor text, p_host_id text)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_actor IS NOT NULL AND EXISTS (
    SELECT 1 FROM eights_private.host_assists a
    JOIN eights_private.room_presence helper ON helper.room_id = a.room_id AND helper.identity_id = a.identity_id
    JOIN eights_private.room_presence host ON host.room_id = a.room_id AND host.identity_id = p_host_id
    JOIN public.users u ON u.id = a.identity_id AND u.is_super_host
    WHERE a.room_id = p_room_id AND a.identity_id = p_actor
      AND helper.last_seen > now() - interval '30 seconds'
      AND host.last_seen <= now() - interval '60 seconds'
  )
$$;
REVOKE ALL ON FUNCTION eights_private.current_assistant(text,text,text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.eights_save_room_authorized(p_id text, p_data jsonb, p_expected_revision bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor();
DECLARE existing public.rooms%ROWTYPE;
DECLARE revision_out bigint;
DECLARE allowed boolean := false;
BEGIN
  IF actor IS NULL OR p_id IS NULL OR p_id = '' OR p_data IS NULL OR p_data->>'id' IS DISTINCT FROM p_id THEN
    RAISE EXCEPTION 'Invalid session or room data' USING ERRCODE = '42501';
  END IF;
  IF p_expected_revision IS NULL THEN
    IF p_data->>'host' IS DISTINCT FROM actor OR NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(p_data->'players','[]'::jsonb)) p
      WHERE p->>'id' = actor AND COALESCE((p->>'isBot')::boolean,false) = false
    ) THEN RAISE EXCEPTION 'Only the host may create a game' USING ERRCODE = '42501'; END IF;
    INSERT INTO public.rooms (id, data, revision, updated_at)
      VALUES (p_id, jsonb_set(p_data,'{_revision}','0'::jsonb,true), 0, now())
      ON CONFLICT (id) DO NOTHING RETURNING revision INTO revision_out;
  ELSE
    SELECT * INTO existing FROM public.rooms WHERE id = p_id FOR UPDATE;
    IF existing.id IS NULL OR existing.revision IS DISTINCT FROM p_expected_revision THEN
      RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
    END IF;
    IF existing.data->>'host' = actor THEN
      IF existing.data->>'host' IS DISTINCT FROM p_data->>'host' THEN
        RAISE EXCEPTION 'Use the host transfer control' USING ERRCODE = '42501';
      END IF;
      INSERT INTO eights_private.room_presence (room_id, identity_id, last_seen) VALUES (p_id, actor, now())
        ON CONFLICT (room_id, identity_id) DO UPDATE SET last_seen = EXCLUDED.last_seen;
      DELETE FROM eights_private.host_assists WHERE room_id = p_id;
      IF existing.data->>'phase' = 'ended' THEN
        allowed := COALESCE(existing.data->'nextRoomId','null'::jsonb) = 'null'::jsonb AND
          (existing.data - ARRAY['_revision','nextRoomId','seriesId','seriesIndex']) = (p_data - ARRAY['_revision','nextRoomId','seriesId','seriesIndex']);
      ELSE allowed := true; END IF;
    ELSE
      allowed := eights_private.player_room_change_allowed(existing.data,p_data,actor) OR
        eights_private.room_join_allowed(existing.data,p_data,actor) OR
        (eights_private.current_assistant(p_id,actor,existing.data->>'host') AND
          (eights_private.assistant_room_change_allowed(existing.data,p_data) OR
           eights_private.assistant_result_allowed(existing.data,p_data,actor)));
    END IF;
    IF NOT COALESCE(allowed,false) THEN RAISE EXCEPTION 'This game action is not permitted' USING ERRCODE = '42501'; END IF;
    UPDATE public.rooms SET data = p_data, updated_at = now() WHERE id = p_id AND revision = p_expected_revision
      RETURNING revision INTO revision_out;
  END IF;
  IF revision_out IS NULL THEN RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001'; END IF;
  RETURN revision_out;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_save_room_authorized(text,jsonb,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_save_room_authorized(text,jsonb,bigint) TO anon, authenticated;
