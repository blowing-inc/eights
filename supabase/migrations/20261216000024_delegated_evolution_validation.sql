-- Validate a player's delegated evolution by checking its authorship and
-- reusing the exact winner/stat validation after removing the new story record.
CREATE FUNCTION eights_private.delegated_evolution_allowed(p_old jsonb, p_new jsonb, p_actor text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE idx integer; old_round jsonb; new_round jsonb; pending jsonb; evolution jsonb; winner jsonb; sanitized jsonb;
BEGIN
  IF p_actor IS NULL OR NOT COALESCE((p_old->'settings'->>'allowEvolutions')::boolean,true) THEN RETURN false; END IF;
  idx := COALESCE((p_old->>'currentRound')::integer,0) - 1;
  IF idx < 0 THEN RETURN false; END IF;
  old_round := p_old->'rounds'->idx; new_round := p_new->'rounds'->idx;
  pending := old_round->'evolutionPending'; evolution := new_round->'evolution'; winner := new_round->'winner';
  IF pending->>'requestedFrom' IS DISTINCT FROM p_actor OR pending->>'winnerId' IS DISTINCT FROM winner->>'id' OR
     winner->>'ownerId' IS DISTINCT FROM p_actor OR evolution->>'authorId' IS DISTINCT FROM p_actor OR
     evolution->>'fromId' IS DISTINCT FROM winner->>'id' OR evolution->>'fromName' IS DISTINCT FROM winner->>'name' OR
     evolution->>'ownerId' IS DISTINCT FROM p_actor OR evolution->>'ownerName' IS DISTINCT FROM winner->>'ownerName' OR
     COALESCE(trim(evolution->>'toId'),'') = '' OR evolution->>'toId' = winner->>'id' OR
     COALESCE(trim(evolution->>'toName'),'') = '' OR jsonb_typeof(evolution->'toBio') IS DISTINCT FROM 'string' THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(old_round->'combatants') c WHERE c->>'id' = evolution->>'toId') THEN RETURN false; END IF;
  sanitized := jsonb_set(p_new, ARRAY['rounds',idx::text], new_round - 'evolution');
  RETURN eights_private.assistant_result_allowed(p_old,sanitized,p_actor);
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value OR datatype_mismatch THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION eights_private.delegated_evolution_allowed(jsonb,jsonb,text) FROM PUBLIC, anon, authenticated;
