-- Shared publication is limited to fighters and variants in the caller's game.
CREATE FUNCTION public.eights_publish_game_combatants(p_room_id text, p_ids text[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor(); room_data jsonb;
BEGIN
  SELECT data INTO room_data FROM public.rooms WHERE id = p_room_id;
  IF actor IS NULL OR p_ids IS NULL OR room_data IS NULL OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(room_data->'players','[]'::jsonb)) p
      WHERE p->>'id' = actor AND COALESCE((p->>'isBot')::boolean,false) = false
  ) OR EXISTS (SELECT 1 FROM unnest(p_ids) id WHERE id IS NULL OR NOT (
    EXISTS (SELECT 1 FROM jsonb_each(COALESCE(room_data->'combatants','{}'::jsonb)) roster,
      LATERAL jsonb_array_elements(roster.value) fighter WHERE fighter->>'id' = id) OR
    EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(room_data->'rounds','[]'::jsonb)) round
      WHERE round->'evolution'->>'toId' = id OR round->'merge'->>'toId' = id)
  )) THEN RAISE EXCEPTION 'Combatants are not part of this game' USING ERRCODE = '42501'; END IF;
  UPDATE public.combatants SET status = 'published', updated_at = now() WHERE id = ANY(p_ids);
END;
$$;
REVOKE ALL ON FUNCTION public.eights_publish_game_combatants(text,text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_publish_game_combatants(text,text[]) TO anon, authenticated;
