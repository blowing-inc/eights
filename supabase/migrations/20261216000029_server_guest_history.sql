-- The admin supplies room IDs and revisions, not the history to overwrite.
-- Rebuild each change from the locked database row using the same typed
-- identity-reference transform as the in-game linking path.
CREATE OR REPLACE FUNCTION public.eights_admin_link_guest_v1(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item jsonb; expected bigint; existing public.rooms%ROWTYPE;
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
    SELECT * INTO existing FROM public.rooms WHERE id = item->>'id' FOR UPDATE;
    IF existing.id IS NULL OR existing.revision <> expected THEN
      RAISE EXCEPTION 'A room changed; refresh and try again' USING ERRCODE = '40001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(existing.data->'players','[]'::jsonb)) p WHERE p->>'id' = p_guest_id) THEN
      RAISE EXCEPTION 'Guest is not in this game' USING ERRCODE = '22023';
    END IF;
    UPDATE public.rooms SET data = eights_private.replace_room_identity(existing.data,p_guest_id,p_user_id), updated_at = now()
      WHERE id = existing.id;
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
