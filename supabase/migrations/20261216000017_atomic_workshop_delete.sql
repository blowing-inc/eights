-- Check the current parent status before touching its children, and delete both
-- in one transaction so a stale UI cannot empty a published record.
CREATE FUNCTION public.eights_delete_stashed_group(p_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.groups WHERE id = p_id AND owner_id = public.eights_current_actor() AND status = 'stashed' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM public.combatant_groups WHERE group_id = p_id;
  DELETE FROM public.groups WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Group could not be deleted' USING ERRCODE = '40001'; END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION public.eights_delete_stashed_playlist(p_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.arena_playlists WHERE id = p_id AND owner_id = public.eights_current_actor() AND status = 'stashed' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM public.arena_playlist_slots WHERE playlist_id = p_id;
  DELETE FROM public.arena_playlists WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Playlist could not be deleted' USING ERRCODE = '40001'; END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_delete_stashed_group(text), public.eights_delete_stashed_playlist(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_delete_stashed_group(text), public.eights_delete_stashed_playlist(uuid) TO anon, authenticated;
