-- A variant may only resolve the currently pending round once, including for
-- the host. The row lock also prevents two submissions from both succeeding.
ALTER FUNCTION public.eights_save_room_variant(text,bigint,jsonb,jsonb) RENAME TO eights_save_room_variant_v1;
REVOKE ALL ON FUNCTION public.eights_save_room_variant_v1(text,bigint,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
CREATE FUNCTION public.eights_save_room_variant(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE current_room public.rooms%ROWTYPE; idx integer; current_round jsonb;
BEGIN
  SELECT * INTO current_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF current_room.id IS NULL OR p_expected_revision IS NULL OR current_room.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  idx := COALESCE((current_room.data->>'currentRound')::integer,0) - 1;
  current_round := current_room.data->'rounds'->idx;
  IF COALESCE(current_room.data->>'phase','') NOT IN ('vote','voting') OR idx < 0 OR current_round IS NULL OR
     COALESCE(current_round->'winner','null'::jsonb) <> 'null'::jsonb OR
     COALESCE(current_round->'draw','null'::jsonb) NOT IN ('null'::jsonb,'false'::jsonb) THEN
    RAISE EXCEPTION 'The round is no longer awaiting a result' USING ERRCODE = '42501';
  END IF;
  RETURN public.eights_save_room_variant_v1(p_room_id,p_expected_revision,p_data,p_variant);
END;
$$;
REVOKE ALL ON FUNCTION public.eights_save_room_variant(text,bigint,jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_save_room_variant(text,bigint,jsonb,jsonb) TO anon, authenticated;
