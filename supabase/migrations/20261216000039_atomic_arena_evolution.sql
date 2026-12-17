CREATE FUNCTION public.eights_save_arena_variant(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor(); existing public.rooms%ROWTYPE; idx integer;
DECLARE old_round jsonb; new_round jsonb; snapshot jsonb; revision_out bigint;
BEGIN
  SELECT * INTO existing FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF existing.id IS NULL OR p_expected_revision IS NULL OR existing.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  idx := COALESCE((existing.data->>'currentRound')::integer,0) - 1;
  IF actor IS NULL OR existing.data->>'host' IS DISTINCT FROM actor OR idx < 0 OR p_data->>'id' IS DISTINCT FROM p_room_id OR
     (existing.data - ARRAY['_revision','rounds','arenaEvolutionOverride']) IS DISTINCT FROM
     (p_data - ARRAY['_revision','rounds','arenaEvolutionOverride']) OR
     jsonb_array_length(existing.data->'rounds') <> jsonb_array_length(p_data->'rounds') THEN
    RAISE EXCEPTION 'Arena evolution is not permitted' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM generate_series(0,jsonb_array_length(existing.data->'rounds') - 1) i
    WHERE i <> idx AND existing.data->'rounds'->i IS DISTINCT FROM p_data->'rounds'->i) THEN
    RAISE EXCEPTION 'Arena evolution changed another round' USING ERRCODE = '42501';
  END IF;
  old_round := existing.data->'rounds'->idx; new_round := p_data->'rounds'->idx;
  snapshot := new_round->'arenaEvolution'->'snapshot';
  IF old_round->'arena'->>'id' IS NULL OR old_round ? 'arenaEvolution' OR
     (old_round - 'arenaEvolution') IS DISTINCT FROM (new_round - 'arenaEvolution') OR
     p_variant->>'id' IS DISTINCT FROM new_round->'arenaEvolution'->>'variantId' OR
     p_variant->>'name' IS DISTINCT FROM new_round->'arenaEvolution'->>'variantName' OR
     p_variant->>'id' IS DISTINCT FROM snapshot->>'id' OR p_variant->>'name' IS DISTINCT FROM snapshot->>'name' OR
     p_variant->>'bio' IS DISTINCT FROM snapshot->>'description' OR
     p_variant->>'parentId' IS DISTINCT FROM old_round->'arena'->>'id' OR
     p_variant->>'ownerId' IS DISTINCT FROM actor OR
     p_variant->'bornFrom'->>'gameCode' IS DISTINCT FROM existing.data->>'code' OR
     p_data->'arenaEvolutionOverride' IS DISTINCT FROM jsonb_build_object('id',p_variant->>'id','snapshot',snapshot) THEN
    RAISE EXCEPTION 'Arena variant does not match this round' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.arenas (id,name,bio,rules,tags,owner_id,owner_name,root_id,parent_id,generation,born_from,status,updated_at)
    VALUES (p_variant->>'id',p_variant->>'name',p_variant->>'bio',p_variant->>'rules',
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_variant->'tags','[]'::jsonb))),actor,p_variant->>'ownerName',
      p_variant->>'rootId',p_variant->>'parentId',(p_variant->>'generation')::integer,p_variant->'bornFrom','stashed',now());
  revision_out := public.eights_save_room_authorized(p_room_id,p_data,p_expected_revision);
  RETURN revision_out;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_save_arena_variant(text,bigint,jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_save_arena_variant(text,bigint,jsonb,jsonb) TO anon, authenticated;
