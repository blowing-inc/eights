-- Create the next game and finish/link the previous one in one transaction.
CREATE FUNCTION public.eights_continue_series(p_previous_id text, p_expected_revision bigint, p_new_room jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor(); previous public.rooms%ROWTYPE;
DECLARE next_id text := p_new_room->>'id'; series_id text; series_owner text; series_index integer; created jsonb;
BEGIN
  SELECT * INTO previous FROM public.rooms WHERE id = p_previous_id FOR UPDATE;
  IF previous.id IS NULL OR p_expected_revision IS NULL OR previous.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  series_id := COALESCE(previous.data->>'seriesId', previous.id);
  series_owner := COALESCE(previous.data->>'seriesOwnerId', previous.data->>'host');
  series_index := COALESCE((previous.data->>'seriesIndex')::integer, 1);
  IF actor IS NULL OR previous.data->>'host' IS DISTINCT FROM actor OR
     COALESCE(previous.data->>'phase','') NOT IN ('battle','ended') OR previous.data->>'nextRoomId' IS NOT NULL OR
     next_id IS NULL OR next_id = '' OR next_id = previous.id OR
     p_new_room->>'host' IS DISTINCT FROM actor OR p_new_room->>'phase' IS DISTINCT FROM 'draft' OR
     p_new_room->>'prevRoomId' IS DISTINCT FROM previous.id OR p_new_room->>'seriesId' IS DISTINCT FROM series_id OR
     p_new_room->>'seriesOwnerId' IS DISTINCT FROM series_owner OR
     (p_new_room->>'seriesIndex')::integer IS DISTINCT FROM series_index + 1 OR
     p_new_room->'players' IS DISTINCT FROM previous.data->'players' THEN
    RAISE EXCEPTION 'Invalid series continuation' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.rooms (id,data,revision,updated_at)
    VALUES (next_id,jsonb_set(p_new_room,'{_revision}','0'::jsonb,true),0,now())
    ON CONFLICT (id) DO NOTHING RETURNING data INTO created;
  IF created IS NULL THEN RAISE EXCEPTION 'The next game code is already in use' USING ERRCODE = '23505'; END IF;
  UPDATE public.rooms SET data = data || jsonb_build_object('phase','ended','nextRoomId',next_id,
    'seriesId',series_id,'seriesIndex',series_index,'seriesOwnerId',series_owner), updated_at = now()
    WHERE id = previous.id;
  RETURN created;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_continue_series(text,bigint,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_continue_series(text,bigint,jsonb) TO anon, authenticated;
