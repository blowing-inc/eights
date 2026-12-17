-- Replace identity references, leaving arbitrary narrative text and combatant
-- IDs untouched. Map keys and typed identity fields are changed deliberately.
CREATE FUNCTION eights_private.replace_room_identity(p_value jsonb, p_old text, p_new text, p_context text DEFAULT '')
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE result jsonb; item record; new_key text; child jsonb;
BEGIN
  IF jsonb_typeof(p_value) = 'object' THEN
    result := '{}'::jsonb;
    FOR item IN SELECT key,value FROM jsonb_each(p_value) LOOP
      new_key := CASE WHEN item.key = p_old AND p_context IN ('combatants','drafts','prevWinners','picks','playerReactions') THEN p_new ELSE item.key END;
      IF new_key <> item.key AND p_value ? new_key THEN RAISE EXCEPTION 'Identity references conflict' USING ERRCODE = '22023'; END IF;
      IF jsonb_typeof(item.value) = 'string' AND item.value #>> '{}' = p_old AND
         (item.key IN ('host','ownerId','playerId','authorId','requestedFrom','primaryOwnerId') OR
          (item.key = 'id' AND p_context IN ('players','spectators'))) THEN
        child := to_jsonb(p_new);
      ELSE child := eights_private.replace_room_identity(item.value,p_old,p_new,item.key);
      END IF;
      result := result || jsonb_build_object(new_key,child);
    END LOOP;
    IF p_context = 'players' AND p_value->>'id' = p_old THEN result := jsonb_set(result,'{isGuest}','false'::jsonb,true); END IF;
    RETURN result;
  ELSIF jsonb_typeof(p_value) = 'array' THEN
    SELECT COALESCE(jsonb_agg(
      CASE WHEN p_context IN ('coOwnerIds','lockedVoterIds','eligibleVoterIds','playerIds') AND jsonb_typeof(value) = 'string' AND value #>> '{}' = p_old
        THEN to_jsonb(p_new) ELSE eights_private.replace_room_identity(value,p_old,p_new,p_context) END ORDER BY ord), '[]'::jsonb)
      INTO result FROM jsonb_array_elements(p_value) WITH ORDINALITY AS items(value,ord);
    RETURN result;
  END IF;
  RETURN p_value;
END;
$$;
REVOKE ALL ON FUNCTION eights_private.replace_room_identity(jsonb,text,text,text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.eights_link_room_identity(p_room_id text, p_guest_token text, p_expected_revision bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor();
DECLARE guest text := eights_private.session_identity(p_guest_token);
DECLARE existing public.rooms%ROWTYPE; updated jsonb;
BEGIN
  IF actor IS NULL OR guest IS NULL OR NOT EXISTS (SELECT 1 FROM eights_private.identities WHERE id = actor AND username IS NOT NULL) OR
     (guest <> actor AND NOT EXISTS (SELECT 1 FROM eights_private.identities WHERE id = guest AND username IS NULL)) THEN
    RAISE EXCEPTION 'Both the guest and account sessions are required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO existing FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF existing.id IS NULL OR existing.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(existing.data->'players','[]'::jsonb)) p WHERE p->>'id' = guest) THEN
    RAISE EXCEPTION 'Guest is not in this game' USING ERRCODE = '42501';
  END IF;
  IF actor <> guest AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(existing.data->'players','[]'::jsonb)) p WHERE p->>'id' = actor) THEN
    RAISE EXCEPTION 'Both identities participated in this game; their records need separate review' USING ERRCODE = '22023';
  END IF;
  updated := eights_private.replace_room_identity(existing.data,guest,actor);
  UPDATE public.rooms SET data = updated, updated_at = now() WHERE id = p_room_id RETURNING data INTO updated;
  RETURN updated;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_link_room_identity(text,text,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_link_room_identity(text,text,bigint) TO anon, authenticated;
