ALTER FUNCTION public.eights_save_room_authorized(text,jsonb,bigint) RENAME TO eights_save_room_authorized_v2;
REVOKE ALL ON FUNCTION public.eights_save_room_authorized_v2(text,jsonb,bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.eights_save_room_authorized(p_id text, p_data jsonb, p_expected_revision bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor(); existing public.rooms%ROWTYPE; revision_out bigint;
BEGIN
  IF actor IS NOT NULL AND p_expected_revision IS NOT NULL AND p_data->>'id' = p_id THEN
    SELECT * INTO existing FROM public.rooms WHERE id = p_id FOR UPDATE;
    IF existing.id IS NOT NULL AND existing.revision = p_expected_revision AND
       eights_private.player_combatant_edit_allowed(existing.data,p_data,actor) IS TRUE THEN
      UPDATE public.rooms SET data = p_data, updated_at = now() WHERE id = p_id AND revision = p_expected_revision
        RETURNING revision INTO revision_out;
      RETURN revision_out;
    END IF;
  END IF;
  RETURN public.eights_save_room_authorized_v2(p_id,p_data,p_expected_revision);
END;
$$;
REVOKE ALL ON FUNCTION public.eights_save_room_authorized(text,jsonb,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_save_room_authorized(text,jsonb,bigint) TO anon, authenticated;
