CREATE FUNCTION eights_private.delegated_variant_exists(p_old jsonb, p_new jsonb, p_actor text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE idx integer := COALESCE((p_old->>'currentRound')::integer,0) - 1;
DECLARE old_round jsonb; new_round jsonb; story jsonb; variant public.combatants%ROWTYPE;
DECLARE expected_parent text;
BEGIN
  IF idx < 0 THEN RETURN false; END IF;
  old_round := p_old->'rounds'->idx; new_round := p_new->'rounds'->idx;
  IF eights_private.delegated_evolution_allowed(p_old,p_new,p_actor) THEN
    story := new_round->'evolution'; expected_parent := story->>'fromId';
  ELSIF eights_private.delegated_merge_allowed(p_old,p_new,p_actor) THEN
    story := new_round->'merge';
    SELECT c->>'id' INTO expected_parent
      FROM jsonb_array_elements_text(story->'fromIds') WITH ORDINALITY AS ids(id,ord)
      JOIN LATERAL (SELECT c FROM jsonb_array_elements(old_round->'combatants') c WHERE c->>'id' = ids.id LIMIT 1) parent ON true
      WHERE c->>'ownerId' = p_actor ORDER BY ord LIMIT 1;
  ELSE RETURN false;
  END IF;
  SELECT * INTO variant FROM public.combatants WHERE id = story->>'toId';
  RETURN COALESCE(variant.id IS NOT NULL AND variant.owner_id = p_actor AND variant.name = story->>'toName'
    AND variant.bio = story->>'toBio' AND variant.lineage->>'parentId' = expected_parent
    AND variant.lineage->'bornFrom'->>'gameCode' = p_old->>'code', false);
END;
$$;
REVOKE ALL ON FUNCTION eights_private.delegated_variant_exists(jsonb,jsonb,text) FROM PUBLIC, anon, authenticated;

ALTER FUNCTION public.eights_save_room_authorized(text,jsonb,bigint) RENAME TO eights_save_room_authorized_v1;
REVOKE ALL ON FUNCTION public.eights_save_room_authorized_v1(text,jsonb,bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.eights_save_room_authorized(p_id text, p_data jsonb, p_expected_revision bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor();
DECLARE existing public.rooms%ROWTYPE;
DECLARE delegated boolean := false; decline boolean := false; revision_out bigint;
BEGIN
  IF actor IS NOT NULL AND p_expected_revision IS NOT NULL AND p_data->>'id' = p_id THEN
    SELECT * INTO existing FROM public.rooms WHERE id = p_id FOR UPDATE;
    IF existing.id IS NOT NULL AND existing.revision = p_expected_revision AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(existing.data->'players','[]'::jsonb)) p
      WHERE p->>'id' = actor AND COALESCE((p->>'isBot')::boolean,false) = false
    ) THEN
      delegated := eights_private.delegated_evolution_allowed(existing.data,p_data,actor)
        OR eights_private.delegated_merge_allowed(existing.data,p_data,actor);
      decline := eights_private.delegated_decline_allowed(existing.data,p_data,actor);
      IF delegated OR decline THEN
        IF delegated AND eights_private.delegated_variant_exists(existing.data,p_data,actor) IS NOT TRUE THEN
          RAISE EXCEPTION 'The new combatant was not saved' USING ERRCODE = '23503';
        END IF;
        UPDATE public.rooms SET data = p_data, updated_at = now() WHERE id = p_id AND revision = p_expected_revision
          RETURNING revision INTO revision_out;
        RETURN revision_out;
      END IF;
    END IF;
  END IF;
  RETURN public.eights_save_room_authorized_v1(p_id,p_data,p_expected_revision);
END;
$$;
REVOKE ALL ON FUNCTION public.eights_save_room_authorized(text,jsonb,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_save_room_authorized(text,jsonb,bigint) TO anon, authenticated;
