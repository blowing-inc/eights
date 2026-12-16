DROP POLICY "public insert arena_playlists" ON public.arena_playlists;
DROP POLICY "public update arena_playlists" ON public.arena_playlists;
CREATE POLICY "owners insert playlists" ON public.arena_playlists FOR INSERT TO anon, authenticated
  WITH CHECK (owner_id = public.eights_current_actor());
CREATE POLICY "owners update playlists" ON public.arena_playlists FOR UPDATE TO anon, authenticated
  USING (owner_id = public.eights_current_actor()) WITH CHECK (owner_id = public.eights_current_actor());
CREATE POLICY "owners delete stashed playlists" ON public.arena_playlists FOR DELETE TO anon, authenticated
  USING (owner_id = public.eights_current_actor() AND status = 'stashed');
GRANT DELETE ON public.arena_playlists TO anon, authenticated;

DROP POLICY "public insert arena_playlist_slots" ON public.arena_playlist_slots;
DROP POLICY "public update arena_playlist_slots" ON public.arena_playlist_slots;
DROP POLICY "public delete arena_playlist_slots" ON public.arena_playlist_slots;
CREATE FUNCTION public.eights_owns_playlist(p_playlist_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.arena_playlists WHERE id = p_playlist_id AND owner_id = public.eights_current_actor())
$$;
REVOKE ALL ON FUNCTION public.eights_owns_playlist(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_owns_playlist(uuid) TO anon, authenticated;
CREATE POLICY "owners insert playlist slots" ON public.arena_playlist_slots FOR INSERT TO anon, authenticated
  WITH CHECK (public.eights_owns_playlist(playlist_id));
CREATE POLICY "owners update playlist slots" ON public.arena_playlist_slots FOR UPDATE TO anon, authenticated
  USING (public.eights_owns_playlist(playlist_id)) WITH CHECK (public.eights_owns_playlist(playlist_id));
CREATE POLICY "owners delete playlist slots" ON public.arena_playlist_slots FOR DELETE TO anon, authenticated
  USING (public.eights_owns_playlist(playlist_id));
