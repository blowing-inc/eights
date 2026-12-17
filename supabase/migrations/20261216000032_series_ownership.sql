-- Series ownership survives game-host transfers and is changed when a guest
-- identity is linked, just like the other typed identity references.
CREATE OR REPLACE FUNCTION eights_private.replace_room_identity(p_value jsonb, p_old text, p_new text, p_context text DEFAULT '')
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE result jsonb; item record; new_key text; child jsonb;
BEGIN
  IF jsonb_typeof(p_value) = 'object' THEN
    result := '{}'::jsonb;
    FOR item IN SELECT key,value FROM jsonb_each(p_value) LOOP
      new_key := CASE WHEN item.key = p_old AND p_context IN ('combatants','drafts','prevWinners','picks','playerReactions') THEN p_new ELSE item.key END;
      IF new_key <> item.key AND p_value ? new_key THEN RAISE EXCEPTION 'Identity references conflict' USING ERRCODE = '22023'; END IF;
      IF jsonb_typeof(item.value) = 'string' AND item.value #>> '{}' = p_old AND
         (item.key IN ('host','seriesOwnerId','ownerId','playerId','authorId','requestedFrom','primaryOwnerId') OR
          (item.key = 'id' AND p_context IN ('players','spectators'))) THEN
        child := to_jsonb(p_new);
      ELSE child := eights_private.replace_room_identity(item.value,p_old,p_new,item.key);
      END IF;
      result := result || jsonb_build_object(new_key,child);
    END LOOP;
    IF p_context = 'players' AND p_value->>'id' = p_old THEN result := jsonb_set(result,'{isGuest}','false'::jsonb,true); END IF;
    RETURN result;
  ELSIF jsonb_typeof(p_value) = 'array' THEN
    SELECT COALESCE(jsonb_agg(
      CASE WHEN p_context IN ('coOwnerIds','lockedVoterIds','eligibleVoterIds','playerIds') AND jsonb_typeof(value) = 'string' AND value #>> '{}' = p_old
        THEN to_jsonb(p_new) ELSE eights_private.replace_room_identity(value,p_old,p_new,p_context) END ORDER BY ord), '[]'::jsonb)
      INTO result FROM jsonb_array_elements(p_value) WITH ORDINALITY AS items(value,ord);
    RETURN result;
  END IF;
  RETURN p_value;
END;
$$;

CREATE FUNCTION public.eights_end_series_draft(p_room_id text, p_expected_revision bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor(); current_room public.rooms%ROWTYPE; previous_room public.rooms%ROWTYPE;
BEGIN
  SELECT * INTO current_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF current_room.id IS NULL OR p_expected_revision IS NULL OR current_room.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  IF actor IS NULL OR actor IS DISTINCT FROM COALESCE(current_room.data->>'seriesOwnerId', current_room.data->>'host') OR
     current_room.data->>'phase' IS DISTINCT FROM 'draft' OR current_room.data->>'prevRoomId' IS NULL THEN
    RAISE EXCEPTION 'Only the series owner can close this series' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO previous_room FROM public.rooms WHERE id = current_room.data->>'prevRoomId' FOR UPDATE;
  IF previous_room.id IS NULL OR previous_room.data->>'phase' IS DISTINCT FROM 'ended' OR
     previous_room.data->>'nextRoomId' IS DISTINCT FROM p_room_id OR
     COALESCE(previous_room.data->>'seriesOwnerId',previous_room.data->>'host') IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'Series history changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  UPDATE public.rooms SET data = jsonb_set(jsonb_set(data,'{phase}','"ended"'::jsonb),'{cancelledAt}',to_jsonb(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)), updated_at = now() WHERE id = p_room_id;
  UPDATE public.rooms SET data = data - 'nextRoomId', updated_at = now() WHERE id = previous_room.id;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_end_series_draft(text,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_end_series_draft(text,bigint) TO anon, authenticated;

ALTER FUNCTION public.eights_save_room_authorized(text,jsonb,bigint) RENAME TO eights_save_room_authorized_v3;
REVOKE ALL ON FUNCTION public.eights_save_room_authorized_v3(text,jsonb,bigint) FROM PUBLIC, anon, authenticated;
CREATE FUNCTION public.eights_save_room_authorized(p_id text, p_data jsonb, p_expected_revision bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor(); existing public.rooms%ROWTYPE; revision_out bigint;
BEGIN
  IF p_expected_revision IS NULL THEN
    IF p_data->>'prevRoomId' IS NULL THEN
      IF p_data->>'seriesOwnerId' IS NOT NULL AND p_data->>'seriesOwnerId' IS DISTINCT FROM actor THEN
        RAISE EXCEPTION 'Series owner must match the creator' USING ERRCODE = '42501';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.rooms previous WHERE previous.id = p_data->>'prevRoomId'
      AND previous.data->>'phase' IN ('battle','ended') AND previous.data->>'nextRoomId' IS NULL AND previous.data->>'host' = actor
      AND p_data->>'seriesOwnerId' = COALESCE(previous.data->>'seriesOwnerId',previous.data->>'host')) THEN
      RAISE EXCEPTION 'Invalid series continuation' USING ERRCODE = '42501';
    END IF;
  ELSE
    SELECT * INTO existing FROM public.rooms WHERE id = p_id FOR UPDATE;
    IF existing.id IS NOT NULL AND existing.revision = p_expected_revision THEN
      IF existing.data->'seriesOwnerId' IS DISTINCT FROM p_data->'seriesOwnerId' THEN
        RAISE EXCEPTION 'Series ownership cannot be transferred with a game' USING ERRCODE = '42501';
      END IF;
      IF existing.data->>'prevRoomId' IS NOT NULL AND existing.data->>'phase' = 'draft' THEN
        IF p_data->>'phase' = 'ended' THEN RAISE EXCEPTION 'Use the series closure control' USING ERRCODE = '42501'; END IF;
        IF existing.data->'seriesVotes' IS DISTINCT FROM p_data->'seriesVotes' THEN
          IF actor IS NULL OR actor IS DISTINCT FROM COALESCE(existing.data->>'seriesOwnerId',existing.data->>'host') OR
             (existing.data - ARRAY['_revision','seriesVotes']) IS DISTINCT FROM (p_data - ARRAY['_revision','seriesVotes']) THEN
            RAISE EXCEPTION 'Only the series owner can manage series votes' USING ERRCODE = '42501';
          END IF;
          UPDATE public.rooms SET data = p_data, updated_at = now() WHERE id = p_id RETURNING revision INTO revision_out;
          RETURN revision_out;
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN public.eights_save_room_authorized_v3(p_id,p_data,p_expected_revision);
END;
$$;
REVOKE ALL ON FUNCTION public.eights_save_room_authorized(text,jsonb,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_save_room_authorized(text,jsonb,bigint) TO anon, authenticated;
