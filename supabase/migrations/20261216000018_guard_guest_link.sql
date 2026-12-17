-- A guest and an account can have separate rosters in the same game. Do not
-- collapse those records until a lossless conflict-resolution flow exists.
ALTER FUNCTION public.eights_admin_link_guest(text, text, text, jsonb) RENAME TO eights_admin_link_guest_v1;
REVOKE ALL ON FUNCTION public.eights_admin_link_guest_v1(text, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.eights_admin_link_guest(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item jsonb; existing jsonb;
BEGIN
  IF jsonb_typeof(p_room_updates) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid room updates' USING ERRCODE = '22023';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_room_updates) LOOP
    SELECT data INTO existing FROM public.rooms WHERE id = item->>'id' FOR UPDATE;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(existing->'players', '[]'::jsonb)) p WHERE p->>'id' = p_guest_id)
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(existing->'players', '[]'::jsonb)) p WHERE p->>'id' = p_user_id) THEN
      RAISE EXCEPTION 'Both identities participated in the same game; their records need separate review' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  PERFORM public.eights_admin_link_guest_v1(p_guest_id, p_user_id, p_owner_name, p_room_updates);
END;
$$;
REVOKE ALL ON FUNCTION public.eights_admin_link_guest(text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_admin_link_guest(text, text, text, jsonb) TO service_role;
