-- Validate a delegated merge using the existing draw/stat checks on the
-- selected parents, while retaining the complete original round as history.
CREATE FUNCTION eights_private.delegated_merge_allowed(p_old jsonb, p_new jsonb, p_actor text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE idx integer; old_round jsonb; new_round jsonb; pending jsonb; merge_record jsonb;
DECLARE ids jsonb; selected jsonb; names jsonb; primary_parent jsonb; co_ids jsonb; co_names jsonb;
DECLARE normalized_old jsonb; normalized_new jsonb;
BEGIN
  IF p_actor IS NULL OR NOT COALESCE((p_old->'settings'->>'allowDraws')::boolean,true) OR
     NOT COALESCE((p_old->'settings'->>'allowMerges')::boolean,true) THEN RETURN false; END IF;
  idx := COALESCE((p_old->>'currentRound')::integer,0) - 1;
  IF idx < 0 THEN RETURN false; END IF;
  old_round := p_old->'rounds'->idx; new_round := p_new->'rounds'->idx;
  pending := old_round->'mergePending'; merge_record := new_round->'merge'; ids := pending->'fromIds';
  IF pending->>'requestedFrom' IS DISTINCT FROM p_actor OR pending->>'primaryOwnerId' IS DISTINCT FROM p_actor OR
     jsonb_typeof(ids) IS DISTINCT FROM 'array' OR jsonb_array_length(ids) < 2 OR
     merge_record->'fromIds' IS DISTINCT FROM ids OR new_round->'draw'->'combatantIds' IS DISTINCT FROM ids OR
     new_round->>'drawOutcome' IS DISTINCT FROM 'all_advance' OR merge_record->>'primaryOwnerId' IS DISTINCT FROM p_actor OR
     merge_record->>'authorId' IS DISTINCT FROM p_actor OR COALESCE(trim(merge_record->>'toId'),'') = '' OR
     COALESCE(trim(merge_record->>'toName'),'') = '' OR jsonb_typeof(merge_record->'toBio') IS DISTINCT FROM 'string' OR
     new_round ? 'mergePending' OR new_round ? 'evolution' OR new_round ? 'evolutionPending' THEN RETURN false; END IF;
  IF (old_round - ARRAY['draw','drawOutcome','merge','mergePending','evolutionPending','winner','resolvedAt','picks']) IS DISTINCT FROM
     (new_round - ARRAY['draw','drawOutcome','merge','mergePending','evolutionPending','winner','resolvedAt','picks']) THEN RETURN false; END IF;
  IF (SELECT count(DISTINCT id) FROM jsonb_array_elements_text(ids) id) <> jsonb_array_length(ids) THEN RETURN false; END IF;
  SELECT COALESCE(jsonb_agg(c ORDER BY ord),'[]'::jsonb) INTO selected
    FROM jsonb_array_elements(old_round->'combatants') WITH ORDINALITY AS x(c,ord) WHERE ids ? (c->>'id');
  IF jsonb_array_length(selected) <> jsonb_array_length(ids) OR
     EXISTS (SELECT 1 FROM jsonb_array_elements(selected) c WHERE c->>'id' = merge_record->>'toId') THEN RETURN false; END IF;
  SELECT c INTO primary_parent FROM jsonb_array_elements_text(ids) WITH ORDINALITY AS x(id,ord)
    JOIN LATERAL (SELECT c FROM jsonb_array_elements(selected) c WHERE c->>'id' = x.id LIMIT 1) parent ON true
    WHERE c->>'ownerId' = p_actor ORDER BY ord LIMIT 1;
  IF primary_parent IS NULL OR merge_record->>'primaryOwnerName' IS DISTINCT FROM primary_parent->>'ownerName' THEN RETURN false; END IF;
  SELECT COALESCE(jsonb_agg(c->>'name' ORDER BY ord),'[]'::jsonb) INTO names
    FROM jsonb_array_elements_text(ids) WITH ORDINALITY AS x(id,ord)
    JOIN LATERAL (SELECT c FROM jsonb_array_elements(selected) c WHERE c->>'id' = x.id LIMIT 1) parent ON true;
  SELECT COALESCE(jsonb_agg(c->>'ownerId' ORDER BY ord),'[]'::jsonb), COALESCE(jsonb_agg(c->>'ownerName' ORDER BY ord),'[]'::jsonb)
    INTO co_ids, co_names FROM jsonb_array_elements_text(ids) WITH ORDINALITY AS x(id,ord)
    JOIN LATERAL (SELECT c FROM jsonb_array_elements(selected) c WHERE c->>'id' = x.id LIMIT 1) parent ON true
    WHERE c->>'id' <> primary_parent->>'id';
  IF merge_record->'fromNames' IS DISTINCT FROM names OR merge_record->'coOwnerIds' IS DISTINCT FROM co_ids OR merge_record->'coOwnerNames' IS DISTINCT FROM co_names THEN RETURN false; END IF;
  normalized_old := jsonb_set(p_old, ARRAY['rounds',idx::text], jsonb_set(old_round - 'mergePending','{combatants}',selected));
  normalized_new := jsonb_set(p_new, ARRAY['rounds',idx::text], jsonb_set(new_round - 'merge','{combatants}',selected));
  RETURN eights_private.assistant_result_allowed(normalized_old,normalized_new,p_actor);
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value OR datatype_mismatch THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION eights_private.delegated_merge_allowed(jsonb,jsonb,text) FROM PUBLIC, anon, authenticated;
