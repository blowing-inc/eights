ALTER FUNCTION public.eights_save_room_authorized(text,jsonb,bigint) RENAME TO eights_save_room_authorized_v4;
REVOKE ALL ON FUNCTION public.eights_save_room_authorized_v4(text,jsonb,bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.eights_save_room_authorized(p_id text, p_data jsonb, p_expected_revision bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor(); existing public.rooms%ROWTYPE; idx integer;
DECLARE old_round jsonb; pending jsonb; sanitized jsonb; revision_out bigint;
BEGIN
  IF actor IS NOT NULL AND p_expected_revision IS NOT NULL AND p_data->>'id' = p_id THEN
    SELECT * INTO existing FROM public.rooms WHERE id = p_id FOR UPDATE;
    IF existing.id IS NOT NULL AND existing.revision = p_expected_revision AND existing.data->>'host' IS DISTINCT FROM actor AND
       eights_private.current_assistant(p_id,actor,existing.data->>'host') THEN
      idx := COALESCE((existing.data->>'currentRound')::integer,0) - 1;
      IF existing.data->>'phase' = 'battle' AND p_data->>'phase' = 'voting' AND idx >= 0 AND
         COALESCE(existing.data->'rounds'->idx->'winner','null'::jsonb) = 'null'::jsonb AND
         COALESCE(existing.data->'rounds'->idx->'draw','null'::jsonb) IN ('null'::jsonb,'false'::jsonb) THEN
        RAISE EXCEPTION 'The current round has not been resolved' USING ERRCODE = '42501';
      END IF;
      IF idx >= 0 THEN
        old_round := existing.data->'rounds'->idx;
        pending := old_round->'mergePending';
        IF pending IS NOT NULL THEN
          sanitized := jsonb_set(existing.data,ARRAY['rounds',idx::text,'mergePending','requestedFrom'],to_jsonb(actor));
          IF eights_private.delegated_decline_allowed(sanitized,p_data,actor) IS TRUE THEN
            UPDATE public.rooms SET data = p_data, updated_at = now() WHERE id = p_id RETURNING revision INTO revision_out;
            RETURN revision_out;
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN public.eights_save_room_authorized_v4(p_id,p_data,p_expected_revision);
END;
$$;
REVOKE ALL ON FUNCTION public.eights_save_room_authorized(text,jsonb,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_save_room_authorized(text,jsonb,bigint) TO anon, authenticated;
