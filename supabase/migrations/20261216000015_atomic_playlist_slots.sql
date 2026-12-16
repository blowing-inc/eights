-- Replacing the slots must succeed or fail as a single transaction.
CREATE FUNCTION public.eights_replace_playlist_slots(p_playlist_id uuid, p_arena_ids text[])
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_arena_ids IS NULL OR NOT public.eights_owns_playlist(p_playlist_id) THEN
    RAISE EXCEPTION 'Playlist is not available' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.arena_playlists WHERE id = p_playlist_id FOR UPDATE;
  DELETE FROM public.arena_playlist_slots WHERE playlist_id = p_playlist_id;
  INSERT INTO public.arena_playlist_slots (playlist_id, arena_id, position)
    SELECT p_playlist_id, item.arena_id, item.position::integer
    FROM unnest(p_arena_ids) WITH ORDINALITY AS item(arena_id, position);
END;
$$;
REVOKE ALL ON FUNCTION public.eights_replace_playlist_slots(uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_replace_playlist_slots(uuid, text[]) TO anon, authenticated;
