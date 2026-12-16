-- Run guest re-attribution and session revocation atomically. The Edge Function
-- authenticates the admin before invoking this service-role-only function.
CREATE FUNCTION public.eights_admin_link_guest(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item jsonb;
DECLARE expected bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM eights_private.identities WHERE id = p_guest_id AND username IS NULL) OR
     NOT EXISTS (SELECT 1 FROM eights_private.identities WHERE id = p_user_id AND username IS NOT NULL) OR
     jsonb_typeof(p_room_updates) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid guest, account, or room updates' USING ERRCODE = '22023';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_room_updates) LOOP
    IF item->>'id' IS NULL OR item->'data'->>'id' IS DISTINCT FROM item->>'id' OR item->'data'->>'_revision' IS NULL THEN
      RAISE EXCEPTION 'Invalid room update' USING ERRCODE = '22023';
    END IF;
    expected := (item->'data'->>'_revision')::bigint;
    UPDATE public.rooms SET data = item->'data', updated_at = now()
      WHERE id = item->>'id' AND revision = expected;
    IF NOT FOUND THEN RAISE EXCEPTION 'A room changed; refresh and try again' USING ERRCODE = '40001'; END IF;
  END LOOP;
  UPDATE public.combatants SET owner_id = p_user_id, owner_name = p_owner_name, updated_at = now() WHERE owner_id = p_guest_id;
  UPDATE public.arenas SET owner_id = p_user_id, owner_name = p_owner_name, updated_at = now() WHERE owner_id = p_guest_id;
  UPDATE public.groups SET owner_id = p_user_id, owner_name = p_owner_name, updated_at = now() WHERE owner_id = p_guest_id;
  UPDATE public.arena_playlists SET owner_id = p_user_id, owner_name = p_owner_name, updated_at = now() WHERE owner_id = p_guest_id;
  UPDATE public.seasons SET owner_id = p_user_id, owner_name = p_owner_name, updated_at = now() WHERE owner_id = p_guest_id;
  UPDATE public.leagues SET owner_id = p_user_id, owner_name = p_owner_name, updated_at = now() WHERE owner_id = p_guest_id;
  DELETE FROM eights_private.identities WHERE id = p_guest_id;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_admin_link_guest(text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_admin_link_guest(text, text, text, jsonb) TO service_role;
