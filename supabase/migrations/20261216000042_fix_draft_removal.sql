-- Remove a player and preserve their own submitted creations atomically.
CREATE OR REPLACE FUNCTION public.eights_remove_draft_player(p_room_id text, p_player_id text, p_expected_revision bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor(); current_room public.rooms%ROWTYPE;
DECLARE player jsonb; fighter jsonb; players jsonb; updated jsonb;
BEGIN
  SELECT * INTO current_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF current_room.id IS NULL OR p_expected_revision IS NULL OR current_room.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  SELECT value INTO player FROM jsonb_array_elements(COALESCE(current_room.data->'players','[]'::jsonb))
    WHERE value->>'id' = p_player_id;
  IF actor IS NULL OR current_room.data->>'host' IS DISTINCT FROM actor OR actor = p_player_id OR
     current_room.data->>'phase' IS DISTINCT FROM 'draft' OR player IS NULL THEN
    RAISE EXCEPTION 'Only the game host can remove another player during the draft' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM eights_private.identities WHERE id = p_player_id AND username IS NOT NULL) THEN
    FOR fighter IN SELECT value FROM jsonb_array_elements(COALESCE(current_room.data->'combatants'->p_player_id,'[]'::jsonb)) LOOP
      IF fighter->>'id' IS NULL OR fighter->>'ownerId' IS DISTINCT FROM p_player_id THEN
        RAISE EXCEPTION 'Invalid draft combatant' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.combatants (id,name,bio,owner_id,owner_name,source,status,updated_at)
        VALUES (fighter->>'id',fighter->>'name',COALESCE(fighter->>'bio',''),p_player_id,COALESCE(fighter->>'ownerName',''),'created','stashed',now())
        ON CONFLICT (id) DO UPDATE SET source = 'created', updated_at = now()
          WHERE public.combatants.owner_id = p_player_id AND public.combatants.status = 'stashed';
    END LOOP;
  END IF;
  SELECT COALESCE(jsonb_agg(value ORDER BY ord),'[]'::jsonb) INTO players
    FROM jsonb_array_elements(current_room.data->'players') WITH ORDINALITY AS p(value,ord) WHERE value->>'id' <> p_player_id;
  updated := jsonb_set(current_room.data,'{players}',players);
  updated := jsonb_set(updated,'{combatants}',COALESCE(updated->'combatants','{}'::jsonb) - p_player_id);
  IF updated ? 'drafts' THEN updated := jsonb_set(updated,'{drafts}',(updated->'drafts') - p_player_id); END IF;
  UPDATE public.rooms SET data = updated, updated_at = now() WHERE id = p_room_id RETURNING data INTO updated;
  RETURN updated;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_remove_draft_player(text,text,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_remove_draft_player(text,text,bigint) TO anon, authenticated;
