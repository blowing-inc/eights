-- When a guest logs into an existing account mid-series, keep the chain's
-- ownership consistent without rewriting historical player snapshots.
CREATE OR REPLACE FUNCTION public.eights_link_room_identity(p_room_id text, p_guest_token text, p_expected_revision bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor();
DECLARE guest text := eights_private.session_identity(p_guest_token);
DECLARE existing public.rooms%ROWTYPE; previous public.rooms%ROWTYPE; updated jsonb;
DECLARE previous_id text; series_id text; visited text[] := ARRAY[p_room_id];
BEGIN
  IF actor IS NULL OR guest IS NULL OR NOT EXISTS (SELECT 1 FROM eights_private.identities WHERE id = actor AND username IS NOT NULL) OR
     (guest <> actor AND NOT EXISTS (SELECT 1 FROM eights_private.identities WHERE id = guest AND username IS NULL)) THEN
    RAISE EXCEPTION 'Both the guest and account sessions are required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO existing FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF existing.id IS NULL OR existing.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(existing.data->'players','[]'::jsonb)) p WHERE p->>'id' = guest) THEN
    RAISE EXCEPTION 'Guest is not in this game' USING ERRCODE = '42501';
  END IF;
  IF actor <> guest AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(existing.data->'players','[]'::jsonb)) p WHERE p->>'id' = actor) THEN
    RAISE EXCEPTION 'Both identities participated in this game; their records need separate review' USING ERRCODE = '22023';
  END IF;
  IF actor <> guest AND existing.data->>'seriesOwnerId' = guest THEN
    previous_id := existing.data->>'prevRoomId';
    series_id := COALESCE(existing.data->>'seriesId',existing.id);
    WHILE previous_id IS NOT NULL LOOP
      IF previous_id = ANY(visited) OR cardinality(visited) >= 1000 THEN
        RAISE EXCEPTION 'Series history contains a cycle' USING ERRCODE = '22023';
      END IF;
      visited := array_append(visited,previous_id);
      SELECT * INTO previous FROM public.rooms WHERE id = previous_id FOR UPDATE;
      IF previous.id IS NULL OR COALESCE(previous.data->>'seriesId',previous.id) IS DISTINCT FROM series_id OR
         previous.data->>'seriesOwnerId' IS DISTINCT FROM guest THEN
        RAISE EXCEPTION 'Series ownership history changed' USING ERRCODE = '40001';
      END IF;
      UPDATE public.rooms SET data = jsonb_set(data,'{seriesOwnerId}',to_jsonb(actor)), updated_at = now() WHERE id = previous.id;
      previous_id := previous.data->>'prevRoomId';
    END LOOP;
  END IF;
  updated := eights_private.replace_room_identity(existing.data,guest,actor);
  UPDATE public.rooms SET data = updated, updated_at = now() WHERE id = p_room_id RETURNING data INTO updated;
  RETURN updated;
END;
$$;
