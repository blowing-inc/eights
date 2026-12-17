-- Pure checks for non-destructive game progression by a temporary Super Host.
-- Not yet connected to save_room; result resolution needs separate validation.
CREATE FUNCTION eights_private.assistant_room_change_allowed(p_old jsonb, p_new jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE roster_size integer;
DECLARE old_rounds jsonb := COALESCE(p_old->'rounds','[]'::jsonb);
DECLARE new_rounds jsonb := COALESCE(p_new->'rounds','[]'::jsonb);
DECLARE round_number integer;
DECLARE expected_matchup jsonb;
DECLARE new_round jsonb;
BEGIN
  IF p_old IS NULL OR p_new IS NULL OR p_old->>'phase' = 'ended' OR p_new->>'phase' = 'ended' THEN RETURN false; END IF;

  IF p_old->>'phase' = 'lobby' AND p_new->>'phase' = 'draft' THEN
    RETURN (p_old - ARRAY['_revision','phase','tone']) = (p_new - ARRAY['_revision','phase','tone']);
  END IF;

  IF p_old->>'phase' = 'draft' AND p_new->>'phase' = 'battle' THEN
    IF (p_old - ARRAY['_revision','phase']) IS DISTINCT FROM (p_new - ARRAY['_revision','phase']) THEN RETURN false; END IF;
    roster_size := COALESCE((p_old->'settings'->>'rosterSize')::integer, 8);
    RETURN NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_old->'players','[]'::jsonb)) p
      WHERE COALESCE((p->>'isBot')::boolean,false) = false
        AND jsonb_array_length(COALESCE(p_old->'combatants'->(p->>'id'),'[]'::jsonb)) <> roster_size);
  END IF;

  IF p_old->>'phase' = 'battle' AND p_new->>'phase' = 'voting' THEN
    IF (p_old - ARRAY['_revision','phase','currentRound','rounds']) IS DISTINCT FROM
       (p_new - ARRAY['_revision','phase','currentRound','rounds']) THEN RETURN false; END IF;
    round_number := COALESCE((p_old->>'currentRound')::integer, 0) + 1;
    IF (p_new->>'currentRound')::integer IS DISTINCT FROM round_number OR
       jsonb_array_length(new_rounds) <> jsonb_array_length(old_rounds) + 1 OR
       new_rounds - (jsonb_array_length(new_rounds) - 1) IS DISTINCT FROM old_rounds THEN RETURN false; END IF;
    new_round := new_rounds->(jsonb_array_length(new_rounds) - 1);
    IF COALESCE(new_round->>'id','') = '' OR (new_round->>'number')::integer IS DISTINCT FROM round_number THEN RETURN false; END IF;
    IF (new_round - ARRAY['id','number','combatants','picks','winner','createdAt','arena']) <> '{}'::jsonb OR
       COALESCE(new_round->'picks','{}'::jsonb) <> '{}'::jsonb OR
       COALESCE(new_round->'winner','null'::jsonb) <> 'null'::jsonb THEN RETURN false; END IF;
    SELECT COALESCE(jsonb_agg(fighter ORDER BY ordinal) FILTER (WHERE fighter IS NOT NULL), '[]'::jsonb)
      INTO expected_matchup
      FROM (SELECT (p_old->'combatants'->(p->>'id'))->(round_number - 1) AS fighter, ordinal
        FROM jsonb_array_elements(COALESCE(p_old->'players','[]'::jsonb)) WITH ORDINALITY AS players(p, ordinal)) matchup;
    RETURN jsonb_array_length(expected_matchup) > 0 AND new_round->'combatants' = expected_matchup;
  END IF;
  RETURN false;
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value OR datatype_mismatch THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION eights_private.assistant_room_change_allowed(jsonb,jsonb) FROM PUBLIC, anon, authenticated;
