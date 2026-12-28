-- Changed: a player who records a result keeps the vote they cast. This check used to require
-- their vote to match the winner, so declining or writing an evolution rewrote it.
-- A page opened before this change still sends the winner as the vote, so that stays valid.
CREATE OR REPLACE FUNCTION eights_private.assistant_result_allowed(p_old jsonb, p_new jsonb, p_actor text) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE idx integer; i integer; j integer; pid text;
DECLARE old_round jsonb; new_round jsonb; old_roster jsonb; new_roster jsonb;
DECLARE old_fighter jsonb; new_fighter jsonb; entry jsonb; draw_ids jsonb;
DECLARE winner_id text; fighter_id text; outcome text; opponents text;
DECLARE old_wins integer; old_losses integer; old_draws integer;
DECLARE add_wins integer; add_losses integer; add_draws integer;
DECLARE expected_battles jsonb; triggered boolean;
DECLARE scored_ids text[] := '{}'::text[];
BEGIN
  IF p_actor IS NULL OR p_old->>'phase' NOT IN ('vote','voting') OR p_new->>'phase' <> 'battle' OR
     (p_old - ARRAY['_revision','phase','rounds','combatants']) IS DISTINCT FROM
     (p_new - ARRAY['_revision','phase','rounds','combatants']) THEN RETURN false; END IF;
  idx := COALESCE((p_old->>'currentRound')::integer, 0) - 1;
  IF idx < 0 OR jsonb_array_length(p_old->'rounds') <> jsonb_array_length(p_new->'rounds') OR idx >= jsonb_array_length(p_old->'rounds') THEN RETURN false; END IF;
  FOR i IN 0..jsonb_array_length(p_old->'rounds') - 1 LOOP
    IF i <> idx AND p_old->'rounds'->i IS DISTINCT FROM p_new->'rounds'->i THEN RETURN false; END IF;
  END LOOP;
  old_round := p_old->'rounds'->idx; new_round := p_new->'rounds'->idx;
  IF COALESCE(old_round->'winner','null'::jsonb) <> 'null'::jsonb OR
     COALESCE(old_round->'draw','false'::jsonb) NOT IN ('false'::jsonb,'null'::jsonb) THEN RETURN false; END IF;
  IF (old_round - ARRAY['winner','draw','drawOutcome','resolvedAt','picks','evolutionPending']) IS DISTINCT FROM
     (new_round - ARRAY['winner','draw','drawOutcome','resolvedAt','picks','evolutionPending']) OR
     (COALESCE(old_round->'picks','{}'::jsonb) - p_actor) IS DISTINCT FROM
     (COALESCE(new_round->'picks','{}'::jsonb) - p_actor) OR
     new_round ? 'evolutionPending' OR jsonb_typeof(new_round->'resolvedAt') IS DISTINCT FROM 'number' THEN RETURN false; END IF;

  winner_id := new_round->'winner'->>'id';
  IF winner_id IS NOT NULL THEN
    IF COALESCE(new_round->'draw','null'::jsonb) <> 'null'::jsonb OR new_round ? 'drawOutcome' OR
       (new_round->'picks'->>p_actor IS DISTINCT FROM old_round->'picks'->>p_actor AND
        new_round->'picks'->>p_actor IS DISTINCT FROM winner_id) OR
       NOT EXISTS (SELECT 1 FROM jsonb_array_elements(old_round->'combatants') c WHERE c = new_round->'winner') THEN RETURN false; END IF;
  ELSE
    IF COALESCE(new_round->'winner','null'::jsonb) <> 'null'::jsonb OR NOT COALESCE((p_old->'settings'->>'allowDraws')::boolean,true) OR jsonb_typeof(new_round->'draw'->'combatantIds') IS DISTINCT FROM 'array' OR
       COALESCE(new_round->>'drawOutcome','no_advance') NOT IN ('no_advance','all_advance') THEN RETURN false; END IF;
    draw_ids := new_round->'draw'->'combatantIds';
    IF (jsonb_array_length(draw_ids) < 2 AND NOT (
          jsonb_array_length(draw_ids) = 1
          AND jsonb_array_length(COALESCE(old_round->'combatants','[]'::jsonb)) >= 2
          AND (SELECT count(DISTINCT c->>'id') FROM jsonb_array_elements(old_round->'combatants') c WHERE c->>'id' IS NOT NULL) = 1
        ))
       OR (SELECT count(DISTINCT x) FROM jsonb_array_elements_text(draw_ids) x) <> jsonb_array_length(draw_ids)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(draw_ids) x WHERE NOT EXISTS
         (SELECT 1 FROM jsonb_array_elements(old_round->'combatants') c WHERE c->>'id' = x)) THEN RETURN false; END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM jsonb_array_elements(old_round->'combatants') participant WHERE NOT EXISTS (
    SELECT 1 FROM jsonb_each(p_old->'combatants') roster,
      LATERAL jsonb_array_elements(roster.value) fighter
    WHERE fighter->>'id' = participant->>'id'
      AND (participant->>'ownerId' IS NULL OR participant->>'ownerId' = roster.key)
  )) THEN RETURN false; END IF;
  IF (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(p_old->'combatants') key) IS DISTINCT FROM
     (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(p_new->'combatants') key) THEN RETURN false; END IF;
  FOR pid IN SELECT jsonb_object_keys(p_old->'combatants') LOOP
    old_roster := p_old->'combatants'->pid; new_roster := p_new->'combatants'->pid;
    IF jsonb_array_length(old_roster) <> jsonb_array_length(new_roster) THEN RETURN false; END IF;
    FOR j IN 0..jsonb_array_length(old_roster) - 1 LOOP
      old_fighter := old_roster->j; new_fighter := new_roster->j; fighter_id := old_fighter->>'id';
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(old_round->'combatants') c
          WHERE c->>'id' = fighter_id AND (c->>'ownerId' IS NULL OR c->>'ownerId' = pid)) THEN
        IF old_fighter IS DISTINCT FROM new_fighter THEN RETURN false; END IF;
        CONTINUE;
      END IF;
      -- In legacy rooms with duplicate IDs, only one copy is scored per round.
      IF old_fighter IS NOT DISTINCT FROM new_fighter THEN CONTINUE; END IF;
      IF fighter_id = ANY(scored_ids) THEN RETURN false; END IF;
      IF (old_fighter - ARRAY['wins','losses','draws','battles','trapTriggered']) IS DISTINCT FROM
         (new_fighter - ARRAY['wins','losses','draws','battles','trapTriggered']) THEN RETURN false; END IF;
      old_wins := COALESCE((old_fighter->>'wins')::integer,0); old_losses := COALESCE((old_fighter->>'losses')::integer,0); old_draws := COALESCE((old_fighter->>'draws')::integer,0);
      outcome := eights_private.round_result(new_round, fighter_id);
      IF outcome IS NULL THEN RETURN false; END IF;
      add_wins := CASE WHEN outcome = 'win' THEN 1 ELSE 0 END;
      add_losses := CASE WHEN outcome = 'loss' THEN 1 ELSE 0 END;
      add_draws := CASE WHEN outcome = 'draw' THEN 1 ELSE 0 END;
      IF COALESCE((new_fighter->>'wins')::integer,0) <> old_wins + add_wins OR
         COALESCE((new_fighter->>'losses')::integer,0) <> old_losses + add_losses OR
         COALESCE((new_fighter->>'draws')::integer,0) <> old_draws + add_draws THEN RETURN false; END IF;
      SELECT COALESCE(string_agg(name, ', ' ORDER BY ord), '') INTO opponents
      FROM (
        SELECT DISTINCT ON (c->>'id') c->>'name' AS name, ord
        FROM jsonb_array_elements(old_round->'combatants') WITH ORDINALITY AS x(c, ord)
        WHERE c->>'id' <> fighter_id
        ORDER BY c->>'id', ord
      ) opp;
      entry := jsonb_build_object('roundId', old_round->'id', 'opponent', opponents, 'result', outcome);
      expected_battles := COALESCE(old_fighter->'battles','[]'::jsonb) || jsonb_build_array(entry);
      IF new_fighter->'battles' IS DISTINCT FROM expected_battles THEN RETURN false; END IF;
      triggered := winner_id IS NOT NULL AND old_fighter->'trapTarget' IS NOT NULL AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(old_round->'combatants') c WHERE c->>'id' = old_fighter->'trapTarget'->>'targetId');
      IF triggered THEN
        IF new_fighter->'trapTriggered' IS DISTINCT FROM 'true'::jsonb THEN RETURN false; END IF;
      ELSIF old_fighter->'trapTriggered' IS DISTINCT FROM new_fighter->'trapTriggered' THEN RETURN false; END IF;
      scored_ids := array_append(scored_ids, fighter_id);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(old_round->'combatants') c
      WHERE c->>'id' IS NOT NULL AND NOT (c->>'id' = ANY(scored_ids))) THEN RETURN false; END IF;
  RETURN true;
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value OR datatype_mismatch OR numeric_value_out_of_range THEN
  RETURN false;
END;
$$;
