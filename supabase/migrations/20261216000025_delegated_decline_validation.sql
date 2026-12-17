-- A player asked to author a result may decline it, but may not choose a
-- different winner or draw than the host delegated.
CREATE FUNCTION eights_private.delegated_decline_allowed(p_old jsonb, p_new jsonb, p_actor text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE idx integer; old_round jsonb; new_round jsonb; pending jsonb; sanitized jsonb;
BEGIN
  IF p_actor IS NULL THEN RETURN false; END IF;
  idx := COALESCE((p_old->>'currentRound')::integer,0) - 1;
  IF idx < 0 THEN RETURN false; END IF;
  old_round := p_old->'rounds'->idx; new_round := p_new->'rounds'->idx;
  pending := old_round->'evolutionPending';
  IF pending->>'requestedFrom' = p_actor AND pending->>'winnerId' = new_round->'winner'->>'id' AND NOT (new_round ? 'evolution') THEN
    RETURN eights_private.assistant_result_allowed(p_old,p_new,p_actor);
  END IF;
  pending := old_round->'mergePending';
  IF pending->>'requestedFrom' IS DISTINCT FROM p_actor OR
     pending->'fromIds' IS DISTINCT FROM new_round->'draw'->'combatantIds' OR
     new_round->>'drawOutcome' IS DISTINCT FROM 'all_advance' OR new_round ? 'merge' OR new_round ? 'mergePending' THEN RETURN false; END IF;
  sanitized := jsonb_set(p_old, ARRAY['rounds',idx::text], old_round - 'mergePending');
  RETURN eights_private.assistant_result_allowed(sanitized,p_new,p_actor);
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value OR datatype_mismatch THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION eights_private.delegated_decline_allowed(jsonb,jsonb,text) FROM PUBLIC, anon, authenticated;
