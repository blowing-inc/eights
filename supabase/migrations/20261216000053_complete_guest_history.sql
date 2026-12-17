-- An empty or truncated preview must never retire a guest with unlinked games.
CREATE OR REPLACE FUNCTION public.eights_admin_link_guest(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE game record;
DECLARE account_name text;
BEGIN
  IF jsonb_typeof(p_room_updates) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid room updates' USING ERRCODE = '22023';
  END IF;
  FOR game IN SELECT id, data FROM public.rooms
    WHERE data->'players' @> jsonb_build_array(jsonb_build_object('id',p_guest_id))
    ORDER BY id FOR UPDATE
  LOOP
    IF game.data->'players' @> jsonb_build_array(jsonb_build_object('id',p_user_id)) THEN
      RAISE EXCEPTION 'Both identities participated in the same game; their records need separate review' USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_room_updates) item WHERE item->>'id' = game.id) THEN
      RAISE EXCEPTION 'Incomplete guest history. Refresh the preview and try again.' USING ERRCODE = '40001';
    END IF;
  END LOOP;
  PERFORM 1 FROM eights_private.identities WHERE id = p_guest_id AND username IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid guest' USING ERRCODE = '22023'; END IF;
  SELECT username INTO account_name FROM eights_private.identities WHERE id = p_user_id;
  PERFORM public.eights_admin_link_guest_v1(p_guest_id,p_user_id,account_name,p_room_updates);
END;
$$;
