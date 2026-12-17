-- Creating a variant and resolving its round must succeed or fail together.
CREATE FUNCTION public.eights_save_room_variant(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor(); existing public.rooms%ROWTYPE; idx integer;
DECLARE old_round jsonb; story jsonb; parent jsonb; parent_ids jsonb; revision_out bigint;
BEGIN
  SELECT * INTO existing FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF existing.id IS NULL OR p_expected_revision IS NULL OR existing.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  idx := COALESCE((existing.data->>'currentRound')::integer,0) - 1;
  IF actor IS NULL OR idx < 0 OR p_data->>'id' IS DISTINCT FROM p_room_id OR
     p_data->>'phase' IS DISTINCT FROM 'battle' OR NOT (
       existing.data->>'host' = actor OR
       eights_private.delegated_evolution_allowed(existing.data,p_data,actor) OR
       eights_private.delegated_merge_allowed(existing.data,p_data,actor)
     ) THEN RAISE EXCEPTION 'Variant action is not permitted' USING ERRCODE = '42501'; END IF;
  old_round := existing.data->'rounds'->idx;
  story := COALESCE(p_data->'rounds'->idx->'evolution', p_data->'rounds'->idx->'merge');
  parent_ids := COALESCE(story->'fromIds',jsonb_build_array(story->>'fromId'));
  IF jsonb_typeof(parent_ids) IS DISTINCT FROM 'array' OR EXISTS (
    SELECT 1 FROM jsonb_array_elements_text(parent_ids) id WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(old_round->'combatants','[]'::jsonb)) c WHERE c->>'id' = id
    )
  ) THEN RAISE EXCEPTION 'Variant parents are not in this round' USING ERRCODE = '22023'; END IF;
  SELECT c INTO parent FROM jsonb_array_elements(COALESCE(old_round->'combatants','[]'::jsonb)) c
    WHERE c->>'id' = p_variant->'lineage'->>'parentId' AND parent_ids ? (c->>'id');
  IF story IS NULL OR parent IS NULL OR p_variant->>'id' IS DISTINCT FROM story->>'toId' OR
     p_variant->>'name' IS DISTINCT FROM story->>'toName' OR p_variant->>'bio' IS DISTINCT FROM story->>'toBio' OR
     p_variant->>'ownerId' IS DISTINCT FROM parent->>'ownerId' OR p_variant->>'ownerName' IS DISTINCT FROM parent->>'ownerName' OR
     COALESCE(story->>'ownerId',story->>'primaryOwnerId') IS DISTINCT FROM parent->>'ownerId' OR
     p_variant->'lineage'->'bornFrom'->>'gameCode' IS DISTINCT FROM existing.data->>'code' THEN
    RAISE EXCEPTION 'Variant does not match this round' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.combatants (id,name,bio,owner_id,owner_name,lineage,status,updated_at)
    VALUES (p_variant->>'id',p_variant->>'name',p_variant->>'bio',p_variant->>'ownerId',p_variant->>'ownerName',p_variant->'lineage','stashed',now());
  INSERT INTO public.combatant_groups (combatant_id,group_id,added_by)
    SELECT DISTINCT p_variant->>'id',cg.group_id,actor FROM public.combatant_groups cg
    WHERE parent_ids ? cg.combatant_id;
  revision_out := public.eights_save_room_authorized(p_room_id,p_data,p_expected_revision);
  RETURN revision_out;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_save_room_variant(text,bigint,jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_save_room_variant(text,bigint,jsonb,jsonb) TO anon, authenticated;
