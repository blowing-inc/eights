-- The opaque credential is supplied in a request header, never in a room or URL.
CREATE FUNCTION public.eights_current_actor()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT eights_private.session_identity(
    COALESCE(NULLIF(current_setting('request.headers', true), ''), '{}')::jsonb->>'x-eights-session'
  )
$$;
REVOKE ALL ON FUNCTION public.eights_current_actor() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_current_actor() TO anon, authenticated;

DROP POLICY "public insert users" ON public.users;
DROP POLICY "public update users" ON public.users;
REVOKE INSERT, UPDATE ON public.users FROM anon, authenticated;
GRANT UPDATE (favorite_combatant_id, favorite_combatant_name, updated_at) ON public.users TO anon, authenticated;
CREATE POLICY "players update their profile" ON public.users FOR UPDATE TO anon, authenticated
  USING (id = public.eights_current_actor())
  WITH CHECK (id = public.eights_current_actor());
