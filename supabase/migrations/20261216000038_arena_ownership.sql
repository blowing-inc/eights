DROP POLICY "public insert arenas" ON public.arenas;
DROP POLICY "public update arenas" ON public.arenas;
CREATE POLICY "owners insert arenas" ON public.arenas FOR INSERT TO anon, authenticated
  WITH CHECK (owner_id = public.eights_current_actor());
CREATE POLICY "owners update arenas" ON public.arenas FOR UPDATE TO anon, authenticated
  USING (owner_id = public.eights_current_actor()) WITH CHECK (owner_id = public.eights_current_actor());
CREATE POLICY "owners delete stashed arenas" ON public.arenas FOR DELETE TO anon, authenticated
  USING (owner_id = public.eights_current_actor() AND status = 'stashed');
GRANT DELETE ON public.arenas TO anon, authenticated;

CREATE FUNCTION public.eights_publish_game_arenas(p_room_id text, p_ids text[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor(); room_data jsonb;
BEGIN
  SELECT data INTO room_data FROM public.rooms WHERE id = p_room_id;
  IF actor IS NULL OR p_ids IS NULL OR room_data IS NULL OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(room_data->'players','[]'::jsonb)) p
      WHERE p->>'id' = actor AND COALESCE((p->>'isBot')::boolean,false) = false
  ) OR EXISTS (SELECT 1 FROM unnest(p_ids) id WHERE id IS NULL OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(room_data->'rounds','[]'::jsonb)) round WHERE round->'arena'->>'id' = id
  )) THEN RAISE EXCEPTION 'Arenas are not part of this game' USING ERRCODE = '42501'; END IF;
  UPDATE public.arenas SET status = 'published', updated_at = now() WHERE id = ANY(p_ids);
END;
$$;

CREATE FUNCTION public.eights_superhost_arena_metadata(p_id text, p_tags text[] DEFAULT NULL, p_pools text[] DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.eights_is_super_host() THEN RAISE EXCEPTION 'Super Host required' USING ERRCODE = '42501'; END IF;
  UPDATE public.arenas SET tags = COALESCE(p_tags,tags), pools = COALESCE(p_pools,pools), updated_at = now()
    WHERE id = p_id AND status = 'published';
  IF NOT FOUND THEN RAISE EXCEPTION 'Published arena not found' USING ERRCODE = '22023'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_publish_game_arenas(text,text[]), public.eights_superhost_arena_metadata(text,text[],text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_publish_game_arenas(text,text[]), public.eights_superhost_arena_metadata(text,text[],text[]) TO anon, authenticated;
