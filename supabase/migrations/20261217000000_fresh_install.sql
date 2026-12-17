-- Eights, PostgreSQL 17. Apply once to an empty Supabase project.
-- Functions reference later definitions. Validate behavior with test:schema and test:supabase.
SET LOCAL check_function_bodies = false;
SET LOCAL search_path = '';
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA eights_private;

CREATE SCHEMA IF NOT EXISTS public;

CREATE FUNCTION eights_private.apply_round_stats(p_round jsonb, p_direction integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE fighter jsonb; fighter_id text; result text; heart integer; angry integer; cry integer;
DECLARE winner_id text := p_round->'winner'->>'id'; drawn boolean := jsonb_typeof(p_round->'draw') = 'object';
BEGIN
  IF winner_id IS NULL AND NOT drawn THEN RETURN; END IF;
  FOR fighter IN SELECT value FROM jsonb_array_elements(COALESCE(p_round->'combatants','[]'::jsonb)) ORDER BY value->>'id' LOOP
    fighter_id := fighter->>'id';
    IF fighter_id IS NULL THEN CONTINUE; END IF;
    IF winner_id IS NOT NULL THEN
      result := CASE WHEN fighter_id = winner_id THEN 'win' ELSE 'loss' END;
    ELSIF p_round->'draw'->'combatantIds' ? fighter_id THEN
      result := CASE WHEN p_round->>'drawOutcome' = 'all_advance' THEN 'win' ELSE 'draw' END;
    ELSIF p_round->'merge' IS NOT NULL THEN CONTINUE;
    ELSE result := 'loss'; END IF;
    SELECT count(*) FILTER (WHERE value->>fighter_id = 'heart'), count(*) FILTER (WHERE value->>fighter_id = 'angry'),
      count(*) FILTER (WHERE value->>fighter_id = 'cry') INTO heart,angry,cry
      FROM jsonb_each(COALESCE(p_round->'playerReactions','{}'::jsonb));
    UPDATE public.combatants SET
      wins = greatest(0,wins + CASE WHEN result = 'win' THEN p_direction ELSE 0 END),
      losses = greatest(0,losses + CASE WHEN result = 'loss' THEN p_direction ELSE 0 END),
      draws = greatest(0,draws + CASE WHEN result = 'draw' THEN p_direction ELSE 0 END),
      reactions_heart = greatest(0,reactions_heart + p_direction * heart),
      reactions_angry = greatest(0,reactions_angry + p_direction * angry),
      reactions_cry = greatest(0,reactions_cry + p_direction * cry), updated_at = now()
      WHERE id = fighter_id;
  END LOOP;
END;
$$;

CREATE FUNCTION eights_private.assistant_result_allowed(p_old jsonb, p_new jsonb, p_actor text) RETURNS boolean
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
       new_round->'picks'->>p_actor IS DISTINCT FROM winner_id OR
       NOT EXISTS (SELECT 1 FROM jsonb_array_elements(old_round->'combatants') c WHERE c = new_round->'winner') THEN RETURN false; END IF;
  ELSE
    IF COALESCE(new_round->'winner','null'::jsonb) <> 'null'::jsonb OR NOT COALESCE((p_old->'settings'->>'allowDraws')::boolean,true) OR jsonb_typeof(new_round->'draw'->'combatantIds') IS DISTINCT FROM 'array' OR
       COALESCE(new_round->>'drawOutcome','no_advance') NOT IN ('no_advance','all_advance') THEN RETURN false; END IF;
    draw_ids := new_round->'draw'->'combatantIds';
    IF jsonb_array_length(draw_ids) < 2 OR
       (SELECT count(DISTINCT x) FROM jsonb_array_elements_text(draw_ids) x) <> jsonb_array_length(draw_ids) OR
       EXISTS (SELECT 1 FROM jsonb_array_elements_text(draw_ids) x WHERE NOT EXISTS
         (SELECT 1 FROM jsonb_array_elements(old_round->'combatants') c WHERE c->>'id' = x)) THEN RETURN false; END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM jsonb_array_elements(old_round->'combatants') participant WHERE NOT EXISTS (
    SELECT 1 FROM jsonb_each(p_old->'combatants') roster,
      LATERAL jsonb_array_elements(roster.value) fighter WHERE fighter->>'id' = participant->>'id'
  )) THEN RETURN false; END IF;
  IF (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(p_old->'combatants') key) IS DISTINCT FROM
     (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(p_new->'combatants') key) THEN RETURN false; END IF;
  FOR pid IN SELECT jsonb_object_keys(p_old->'combatants') LOOP
    old_roster := p_old->'combatants'->pid; new_roster := p_new->'combatants'->pid;
    IF jsonb_array_length(old_roster) <> jsonb_array_length(new_roster) THEN RETURN false; END IF;
    FOR j IN 0..jsonb_array_length(old_roster) - 1 LOOP
      old_fighter := old_roster->j; new_fighter := new_roster->j; fighter_id := old_fighter->>'id';
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(old_round->'combatants') c WHERE c->>'id' = fighter_id) THEN
        IF old_fighter IS DISTINCT FROM new_fighter THEN RETURN false; END IF;
        CONTINUE;
      END IF;
      IF (old_fighter - ARRAY['wins','losses','draws','battles','trapTriggered']) IS DISTINCT FROM
         (new_fighter - ARRAY['wins','losses','draws','battles','trapTriggered']) THEN RETURN false; END IF;
      old_wins := COALESCE((old_fighter->>'wins')::integer,0); old_losses := COALESCE((old_fighter->>'losses')::integer,0); old_draws := COALESCE((old_fighter->>'draws')::integer,0);
      add_wins := 0; add_losses := 0; add_draws := 0;
      IF winner_id IS NOT NULL THEN
        IF fighter_id = winner_id THEN add_wins := 1; outcome := 'win'; ELSE add_losses := 1; outcome := 'loss'; END IF;
      ELSIF draw_ids ? fighter_id THEN
        IF new_round->>'drawOutcome' = 'all_advance' THEN add_wins := 1; outcome := 'win'; ELSE add_draws := 1; outcome := 'draw'; END IF;
      ELSE add_losses := 1; outcome := 'loss'; END IF;
      IF COALESCE((new_fighter->>'wins')::integer,0) <> old_wins + add_wins OR
         COALESCE((new_fighter->>'losses')::integer,0) <> old_losses + add_losses OR
         COALESCE((new_fighter->>'draws')::integer,0) <> old_draws + add_draws THEN RETURN false; END IF;
      SELECT COALESCE(string_agg(c->>'name', ', ' ORDER BY ord), '') INTO opponents
        FROM jsonb_array_elements(old_round->'combatants') WITH ORDINALITY AS x(c,ord) WHERE c->>'id' <> fighter_id;
      entry := jsonb_build_object('roundId', old_round->'id', 'opponent', opponents, 'result', outcome);
      expected_battles := COALESCE(old_fighter->'battles','[]'::jsonb) || jsonb_build_array(entry);
      IF new_fighter->'battles' IS DISTINCT FROM expected_battles THEN RETURN false; END IF;
      triggered := winner_id IS NOT NULL AND old_fighter->'trapTarget' IS NOT NULL AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(old_round->'combatants') c WHERE c->>'id' = old_fighter->'trapTarget'->>'targetId');
      IF triggered THEN
        IF new_fighter->'trapTriggered' IS DISTINCT FROM 'true'::jsonb THEN RETURN false; END IF;
      ELSIF old_fighter->'trapTriggered' IS DISTINCT FROM new_fighter->'trapTriggered' THEN RETURN false; END IF;
    END LOOP;
  END LOOP;
  RETURN true;
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value OR datatype_mismatch OR numeric_value_out_of_range THEN
  RETURN false;
END;
$$;

CREATE FUNCTION eights_private.assistant_room_change_allowed(p_old jsonb, p_new jsonb) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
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

CREATE FUNCTION eights_private.automatic_awards(target_layer text, scope text, games jsonb) RETURNS void
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  WITH valid AS (
    SELECT g FROM jsonb_array_elements(games) g WHERE g->>'phase' = 'ended'
      AND NOT COALESCE((g->>'devMode')::boolean,false) AND NOT COALESCE((g->>'endedEarly')::boolean,false)
  ), players AS (
    SELECT p->>'id' id, max(p->>'name') name FROM valid,jsonb_array_elements(g->'players') p
    WHERE NOT COALESCE((p->>'isBot')::boolean,false) AND p->>'id' IS NOT NULL GROUP BY 1
  ), rounds AS (
    SELECT rd FROM valid,jsonb_array_elements(g->'rounds') rd
    WHERE rd->>'winner' IS NOT NULL OR rd->>'draw' IS NOT NULL
  ), scores AS (
    SELECT id,name,
      (SELECT count(*) FROM rounds WHERE rd#>>'{winner,ownerId}' = id AND rd->>'draw' IS NULL) wins,
      (SELECT count(*) FROM rounds WHERE rd#>>'{winner,ownerId}' = id AND rd->>'evolution' IS NOT NULL) evolutions,
      EXISTS (SELECT FROM rounds,jsonb_array_elements(rd->'combatants') c
        WHERE c->>'ownerId' = id AND c->>'id' <> rd#>>'{winner,id}') lost
    FROM players
  ), reactions AS (
    SELECT reaction.key id,count(*) n FROM rounds,jsonb_each(rd->'playerReactions') pr,
      jsonb_each_text(pr.value) reaction
    WHERE target_layer = 'game' AND reaction.value IN ('heart','angry','cry') GROUP BY 1
  ), fighters AS (
    SELECT c->>'id' id,max(c->>'name') name FROM valid,jsonb_each(g->'combatants') roster,
      jsonb_array_elements(roster.value) c
    WHERE target_layer = 'game' AND NOT COALESCE((c->>'isBot')::boolean,false) GROUP BY 1
  ), ranked AS (
    SELECT 'most_wins' kind,id,name,wins points FROM scores WHERE wins > 0
    UNION ALL SELECT 'most_evolutions',id,name,evolutions FROM scores WHERE target_layer <> 'game' AND evolutions > 0
    UNION ALL SELECT 'most_reactions',id,name,n FROM reactions JOIN fighters USING(id) WHERE EXISTS (SELECT FROM players)
  ), leaders AS (
    SELECT *,max(points) OVER (PARTITION BY kind) best FROM ranked
  ), results AS (
    SELECT kind,id,name,points,count(*) OVER (PARTITION BY kind) > 1 shared FROM leaders WHERE points = best
    UNION ALL SELECT 'undefeated',id,name,NULL,false FROM scores WHERE target_layer = 'game' AND wins > 0 AND NOT lost
    UNION ALL SELECT 'shutout',id,name,NULL,false FROM scores WHERE target_layer = 'game' AND wins = 0 AND lost
  )
  INSERT INTO public.awards(id,type,layer,scope_id,scope_type,recipient_type,recipient_id,recipient_name,value,co_award,awarded_at)
    SELECT gen_random_uuid()::text,kind,target_layer,scope,target_layer,
      CASE WHEN kind = 'most_reactions' THEN 'combatant' ELSE 'player' END,id,name,points,shared,now()
    FROM results ON CONFLICT DO NOTHING
$$;

CREATE FUNCTION eights_private.ballot_voters() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE voters jsonb;
BEGIN
  SELECT jsonb_object_agg(p->>'id',COALESCE(p->>'name','Guest')) INTO voters
    FROM public.rooms r, jsonb_array_elements(r.data->'players') p
    WHERE (r.id = NEW.ballot_room_id OR (NEW.layer = 'season' AND r.data->>'seasonId' = NEW.scope_id))
      AND p->>'id' IS NOT NULL AND NOT COALESCE((p->>'isBot')::boolean,false);
  NEW.ballot_state := NEW.ballot_state || jsonb_build_object('voters',COALESCE(voters,'{}'::jsonb));
  RETURN NEW;
END;
$$;

CREATE FUNCTION eights_private.clear_undone_mvp() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE aid text := OLD.data#>>'{mvpVote,awardId}';
BEGIN
  IF aid IS NULL OR OLD.data->>'phase' IS DISTINCT FROM 'battle'
    OR NEW.data->>'phase' IS DISTINCT FROM 'battle'
    OR (NEW.data->>'currentRound')::integer IS DISTINCT FROM (OLD.data->>'currentRound')::integer - 1
    OR NEW.data->'rounds' IS DISTINCT FROM (OLD.data->'rounds') - (-1)
    OR NOT EXISTS (SELECT FROM public.awards WHERE id = aid AND type = 'mvp' AND ballot_room_id = OLD.id)
  THEN RETURN NEW; END IF;
  IF OLD.data->>'host' IS DISTINCT FROM public.eights_current_actor() THEN
    RAISE EXCEPTION 'Only the host can undo the MVP round' USING ERRCODE = '42501';
  END IF;
  UPDATE public.combatants c SET mvp_record = COALESCE((
    SELECT jsonb_agg(entry ORDER BY ord) FROM jsonb_array_elements(c.mvp_record) WITH ORDINALITY entries(entry,ord)
      WHERE entry->>'gameCode' IS DISTINCT FROM OLD.data->>'code'
  ),'[]'::jsonb), updated_at = now()
  WHERE EXISTS (SELECT FROM eights_private.game_mvp_records m
    WHERE m.room_id = OLD.id AND m.award_id = aid AND m.combatant_id = c.id);
  DELETE FROM eights_private.game_mvp_records WHERE room_id = OLD.id AND award_id = aid;
  DELETE FROM public.votes WHERE award_id = aid;
  DELETE FROM public.awards WHERE layer = 'game' AND scope_id = OLD.id AND type = 'mvp';
  NEW.data := NEW.data - 'mvpVote';
  RETURN NEW;
END;
$$;

CREATE FUNCTION eights_private.completed_room_awards() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE history jsonb; root_id text;
BEGIN
  IF NEW.data->>'phase' IS DISTINCT FROM 'ended' OR OLD.data->>'phase' = 'ended' THEN RETURN NEW; END IF;
  PERFORM eights_private.automatic_awards('game',NEW.id,jsonb_build_array(NEW.data));
  IF NEW.data->>'prevRoomId' IS NOT NULL AND NEW.data->>'nextRoomId' IS NULL THEN
    WITH RECURSIVE chain AS (
      SELECT NEW.id id, NEW.data data
      UNION
      SELECT r.id,r.data FROM chain c JOIN public.rooms r ON r.id = c.data->>'prevRoomId'
        AND r.data->>'nextRoomId' = c.id AND r.data->>'phase' = 'ended'
    )
    SELECT jsonb_agg(data),max(id) FILTER (WHERE data->>'prevRoomId' IS NULL) INTO history,root_id FROM chain;
    IF root_id IS NOT NULL THEN
      -- A completed game may later be continued. Replace only derived standings.
      DELETE FROM public.awards WHERE layer = 'series' AND scope_id = root_id AND type IN ('most_wins','most_evolutions');
      PERFORM eights_private.automatic_awards('series',root_id,history);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION eights_private.completed_season_awards() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM eights_private.automatic_awards('season',NEW.id,
    (SELECT jsonb_agg(data) FROM public.rooms WHERE data->>'seasonId' = NEW.id));
  RETURN NEW;
END;
$$;

CREATE FUNCTION eights_private.current_assistant(p_room_id text, p_actor text, p_host_id text) RETURNS boolean
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT FROM eights_private.host_assists a
    JOIN public.rooms r ON r.id = a.room_id
    JOIN eights_private.room_presence p ON p.room_id = a.room_id AND p.identity_id = a.identity_id
    JOIN public.users u ON u.id = a.identity_id AND u.is_super_host
    WHERE a.room_id = p_room_id AND a.identity_id = p_actor AND p_actor <> p_host_id
      AND r.data->>'host' = p_host_id AND r.data->>'phase' IS DISTINCT FROM 'ended'
      AND eights_private.human_player(r.data,p_actor)
      AND p.last_seen > clock_timestamp() - interval '30 seconds'
      AND eights_private.host_absent(p_room_id,p_host_id,clock_timestamp()))
$$;

CREATE FUNCTION eights_private.delegated_decline_allowed(p_old jsonb, p_new jsonb, p_actor text) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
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

CREATE FUNCTION eights_private.delegated_evolution_allowed(p_old jsonb, p_new jsonb, p_actor text) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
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

CREATE FUNCTION eights_private.delegated_merge_allowed(p_old jsonb, p_new jsonb, p_actor text) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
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

CREATE FUNCTION eights_private.delegated_variant_exists(p_old jsonb, p_new jsonb, p_actor text) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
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

CREATE FUNCTION eights_private.guard_game_handoff() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE season text; actor text := public.eights_current_actor();
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.data ? 'hostTransitions' THEN RAISE EXCEPTION 'A new game cannot contain handoffs' USING ERRCODE = '42501'; END IF;
    IF NEW.data->>'prevRoomId' IS NOT NULL THEN
      SELECT data->>'seasonId' INTO season FROM public.rooms WHERE id = NEW.data->>'prevRoomId';
      IF NEW.data->>'seasonId' IS NOT NULL AND NEW.data->>'seasonId' IS DISTINCT FROM season THEN
        RAISE EXCEPTION 'A continuation must stay in its season' USING ERRCODE = '42501';
      END IF;
      IF season IS NOT NULL THEN NEW.data := jsonb_set(NEW.data,'{seasonId}',to_jsonb(season)); END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.data->>'seasonId' IS DISTINCT FROM NEW.data->>'seasonId' THEN
    RAISE EXCEPTION 'Game saves cannot change season membership' USING ERRCODE = '42501';
  END IF;
  IF OLD.data->'hostTransitions' IS DISTINCT FROM NEW.data->'hostTransitions' THEN
    IF actor IS NULL OR actor IS DISTINCT FROM OLD.data->>'host' OR NEW.data->>'host' = actor
       OR NOT eights_private.human_player(OLD.data,NEW.data->>'host')
       OR NEW.data->'hostTransitions' IS DISTINCT FROM (COALESCE(OLD.data->'hostTransitions','[]'::jsonb)
         || jsonb_build_array(jsonb_build_object('from',actor,'to',NEW.data->>'host','at',now()))) THEN
      RAISE EXCEPTION 'Use transfer game host to record a handoff' USING ERRCODE = '42501';
    END IF;
    -- Older games without an explicit owner use their original host.
    IF OLD.data->>'seriesOwnerId' IS NULL THEN
      NEW.data := jsonb_set(NEW.data,'{seriesOwnerId}',to_jsonb(actor));
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION eights_private.guard_room_ballots() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.awards a WHERE a.ballot_room_id = NEW.id AND (
    a.id IS DISTINCT FROM CASE a.type WHEN 'mvp' THEN NEW.data#>>'{mvpVote,awardId}'
      WHEN 'favorite_combatant' THEN NEW.data#>>'{seriesVotes,bestCombatantAwardId}'
      WHEN 'best_evolution' THEN NEW.data#>>'{seriesVotes,bestEvolutionAwardId}' END
    OR (a.ballot_state IS NOT NULL AND NEW.data->>'phase' IS DISTINCT FROM OLD.data->>'phase'
        AND public.eights_current_actor() IS NOT NULL)
  )) THEN RAISE EXCEPTION 'Close active ballots before leaving this phase' USING ERRCODE = '40001'; END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION eights_private.guard_round_picks() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor(); idx integer; before_picks jsonb; after_picks jsonb;
BEGIN
  IF actor IS NULL THEN RETURN NEW; END IF;
  idx := (OLD.data->>'currentRound')::integer - 1;
  before_picks := COALESCE(OLD.data->'rounds'->idx->'picks','{}'::jsonb);
  after_picks := COALESCE(NEW.data->'rounds'->idx->'picks','{}'::jsonb);
  IF OLD.data->'players' IS DISTINCT FROM NEW.data->'players' AND EXISTS (
    SELECT FROM jsonb_array_elements(OLD.data->'players') p
      WHERE NOT (OLD.data->'players' @> jsonb_build_array(jsonb_build_object('id',actor)))
        AND eights_private.replace_room_identity(OLD.data,p->>'id',actor) - '_revision' = NEW.data - '_revision'
  ) THEN RETURN NEW; END IF;
  IF before_picks IS DISTINCT FROM after_picks AND (
      (before_picks - actor) IS DISTINCT FROM (after_picks - actor)
      OR NOT EXISTS (SELECT FROM jsonb_array_elements(OLD.data->'players') p
        WHERE p->>'id' = actor AND NOT COALESCE((p->>'isBot')::boolean,false))
      OR NOT EXISTS (SELECT FROM jsonb_array_elements(OLD.data->'rounds'->idx->'combatants') c
        WHERE c->>'id' = after_picks->>actor)
  ) THEN RAISE EXCEPTION 'A pick must belong to the current voter and matchup' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION eights_private.host_absent(game_id text, host_id text, checked_at timestamp with time zone) RETURNS boolean
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  SELECT EXISTS (SELECT FROM eights_private.host_watch w
    LEFT JOIN eights_private.room_presence h ON h.room_id = w.room_id AND h.identity_id = host_id
    WHERE w.room_id = game_id AND greatest(w.since,h.last_seen) <= checked_at - interval '60 seconds')
$$;

CREATE FUNCTION eights_private.host_status(game_id text, claiming boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE game jsonb; actor text; host_id text; helper text; checked_at timestamptz;
DECLARE absent boolean; eligible boolean;
BEGIN
  SELECT data INTO game FROM public.rooms WHERE id = game_id FOR UPDATE;
  actor := public.eights_current_actor();
  checked_at := clock_timestamp();
  host_id := game->>'host';
  IF actor IS NULL THEN RETURN jsonb_build_object('error','Invalid session'); END IF;
  IF host_id IS NULL OR game->>'phase' = 'ended' OR NOT eights_private.human_player(game,actor) THEN
    RETURN jsonb_build_object('error','Not an active player in this game');
  END IF;

  SELECT identity_id INTO helper FROM eights_private.host_assists WHERE room_id = game_id;
  IF helper IS NOT NULL AND (actor = host_id OR NOT eights_private.current_assistant(game_id,helper,host_id)) THEN
    DELETE FROM eights_private.host_assists WHERE room_id = game_id;
    helper := NULL;
  END IF;
  IF NOT claiming THEN
    INSERT INTO eights_private.room_presence(room_id,identity_id,last_seen) VALUES(game_id,actor,checked_at)
      ON CONFLICT(room_id,identity_id) DO UPDATE SET last_seen = EXCLUDED.last_seen;
  END IF;
  absent := eights_private.host_absent(game_id,host_id,checked_at);
  eligible := actor <> host_id AND EXISTS (SELECT FROM public.users WHERE id = actor AND is_super_host);
  IF claiming THEN
    IF NOT eligible OR NOT EXISTS (SELECT FROM eights_private.room_presence WHERE room_id = game_id
      AND identity_id = actor AND last_seen > checked_at - interval '30 seconds') THEN
      RETURN jsonb_build_object('error','Host assistance is not available');
    END IF;
    IF NOT absent THEN RETURN jsonb_build_object('error','The host has not been offline long enough'); END IF;
    IF helper IS NOT NULL AND helper <> actor THEN RETURN jsonb_build_object('error','Another Super Host is already assisting'); END IF;
    INSERT INTO eights_private.host_assists(room_id,identity_id,claimed_at) VALUES(game_id,actor,checked_at)
      ON CONFLICT(room_id) DO NOTHING;
    helper := actor;
  END IF;
  RETURN jsonb_build_object('host_id',host_id,'host_offline',absent,'acting_host_id',helper,
    'can_claim',eligible AND absent AND helper IS NULL,'revision',game->'_revision');
END;
$$;

CREATE FUNCTION eights_private.human_player(game jsonb, actor text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT EXISTS (SELECT FROM jsonb_array_elements(game->'players') p
    WHERE p->>'id' = actor AND NOT COALESCE((p->>'isBot')::boolean,false))
$$;

CREATE FUNCTION eights_private.link_ballot_voter() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE old_id text; new_id text; a record; bs jsonb; actor text := public.eights_current_actor();
BEGIN
  SELECT p->>'id' INTO old_id FROM jsonb_array_elements(OLD.data->'players') p
    WHERE NOT (NEW.data->'players' @> jsonb_build_array(jsonb_build_object('id',p->>'id'))) LIMIT 1;
  SELECT p->>'id' INTO new_id FROM jsonb_array_elements(NEW.data->'players') p
    WHERE NOT (OLD.data->'players' @> jsonb_build_array(jsonb_build_object('id',p->>'id'))) LIMIT 1;
  IF old_id IS NULL OR new_id IS NULL OR (actor IS NOT NULL AND actor <> new_id)
    OR NOT EXISTS (SELECT FROM eights_private.identities WHERE id = new_id AND username IS NOT NULL)
    OR NOT EXISTS (SELECT FROM eights_private.identities WHERE id = old_id AND username IS NULL)
    OR eights_private.replace_room_identity(OLD.data,old_id,new_id) - '_revision' IS DISTINCT FROM NEW.data - '_revision'
  THEN RETURN NEW; END IF;
  FOR a IN SELECT * FROM public.awards WHERE ballot_state->'voters' ? old_id
    AND (ballot_room_id = OLD.id OR (layer = 'season' AND scope_id = OLD.data->>'seasonId'))
    ORDER BY id FOR UPDATE
  LOOP
    bs := a.ballot_state;
    IF bs->'voters' ? new_id THEN
      RAISE EXCEPTION 'Finish voting before combining two ballot participants' USING ERRCODE = '22023';
    END IF;
    bs := jsonb_set(bs,'{voters}',((bs->'voters') - old_id) || jsonb_build_object(new_id,bs->'voters'->>old_id));
    IF bs->'lockedVoterIds' ? old_id THEN
      bs := jsonb_set(bs,'{lockedVoterIds}',((bs->'lockedVoterIds') - old_id) || to_jsonb(new_id));
    END IF;
    UPDATE public.votes SET voter_id = new_id WHERE award_id = a.id AND voter_id = old_id;
    UPDATE public.awards SET ballot_state = bs,updated_at = now() WHERE id = a.id;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE FUNCTION eights_private.merge_tags_raw(old_tag text, new_tag text) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE changed integer := 0; n integer;
BEGIN
  IF old_tag IS NULL OR new_tag IS NULL OR trim(old_tag) = '' OR trim(new_tag) = '' OR old_tag = new_tag THEN
    RAISE EXCEPTION 'Invalid tags' USING ERRCODE = '22023';
  END IF;
  UPDATE public.combatants SET tags = CASE WHEN new_tag = ANY(tags) THEN array_remove(tags, old_tag) ELSE array_append(array_remove(tags, old_tag), new_tag) END WHERE old_tag = ANY(tags);
  GET DIAGNOSTICS n = ROW_COUNT; changed := changed + n;
  UPDATE public.arenas SET tags = CASE WHEN new_tag = ANY(tags) THEN array_remove(tags, old_tag) ELSE array_append(array_remove(tags, old_tag), new_tag) END WHERE old_tag = ANY(tags);
  GET DIAGNOSTICS n = ROW_COUNT; changed := changed + n;
  UPDATE public.groups SET tags = CASE WHEN new_tag = ANY(tags) THEN array_remove(tags, old_tag) ELSE array_append(array_remove(tags, old_tag), new_tag) END WHERE old_tag = ANY(tags);
  GET DIAGNOSTICS n = ROW_COUNT; changed := changed + n;
  RETURN changed;
END;
$$;

CREATE FUNCTION eights_private.new_session(p_identity_id text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE token text := encode(extensions.gen_random_bytes(32), 'hex');
BEGIN
  INSERT INTO eights_private.sessions (token_hash, identity_id, expires_at)
    VALUES (encode(extensions.digest(token, 'sha256'), 'hex'), p_identity_id, now() + interval '30 days');
  RETURN token;
END;
$$;

CREATE FUNCTION eights_private.open_ballot(layer_name text, scope text, kind text, room_id text, games jsonb, pool text DEFAULT 'full'::text) RETURNS text
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE nominees jsonb; award_id text := gen_random_uuid()::text;
BEGIN
  WITH candidates AS (
    SELECT c->>'id' id, c->>'name' name FROM jsonb_array_elements(games) g,
      jsonb_each(g->'combatants') roster, jsonb_array_elements(roster.value) c
      WHERE pool = 'full' AND kind <> 'best_evolution'
    UNION ALL
    SELECT rd#>>'{winner,id}', rd#>>'{winner,name}' FROM jsonb_array_elements(games) g,
      jsonb_array_elements(g->'rounds') rd WHERE pool = 'winners'
    UNION ALL
    SELECT rd#>>'{evolution,toId}', concat(rd#>>'{evolution,toName}', ' (', rd#>>'{evolution,fromName}', ' beat ',
      COALESCE((SELECT c->>'name' FROM jsonb_array_elements(rd->'combatants') c
        WHERE c->>'id' <> rd#>>'{evolution,fromId}' LIMIT 1),'?'), ')')
      FROM jsonb_array_elements(games) g, jsonb_array_elements(g->'rounds') rd WHERE kind = 'best_evolution'
  )
  SELECT jsonb_agg(jsonb_build_object('id',id,'name',COALESCE(name,id),'type','combatant') ORDER BY name,id)
    INTO nominees FROM (SELECT DISTINCT ON (id) id,name FROM candidates WHERE id IS NOT NULL ORDER BY id,name) choices;
  IF nominees IS NULL THEN RETURN NULL; END IF;
  INSERT INTO public.awards(id,type,layer,scope_id,scope_type,recipient_type,ballot_room_id,ballot_state)
    VALUES (award_id,kind,layer_name,scope,layer_name,'combatant',room_id,
      jsonb_build_object('phase','nomination','nominees',nominees,'lockedVoterIds','[]'::jsonb));
  RETURN award_id;
END;
$$;

CREATE FUNCTION eights_private.player_combatant_edit_allowed(p_old jsonb, p_new jsonb, p_actor text) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE pid text; i integer; j integer; changed integer := 0; fighter_id text; new_name text; new_bio text;
DECLARE before_list jsonb; after_list jsonb; before_item jsonb; after_item jsonb;
DECLARE before_round jsonb; after_round jsonb; before_winner jsonb; after_winner jsonb;
BEGIN
  IF p_actor IS NULL OR p_old->>'phase' = 'ended' OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(p_old->'players','[]'::jsonb)) p WHERE p->>'id' = p_actor AND COALESCE((p->>'isBot')::boolean,false) = false
  ) THEN RETURN false; END IF;
  IF (p_old - ARRAY['_revision','combatants','rounds']) IS DISTINCT FROM (p_new - ARRAY['_revision','combatants','rounds']) OR
     (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(p_old->'combatants') key) IS DISTINCT FROM
     (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(p_new->'combatants') key) THEN RETURN false; END IF;
  FOR pid IN SELECT jsonb_object_keys(p_old->'combatants') LOOP
    before_list := p_old->'combatants'->pid; after_list := p_new->'combatants'->pid;
    IF pid <> p_actor THEN IF before_list IS DISTINCT FROM after_list THEN RETURN false; END IF; CONTINUE; END IF;
    IF jsonb_array_length(before_list) <> jsonb_array_length(after_list) THEN RETURN false; END IF;
    FOR i IN 0..jsonb_array_length(before_list) - 1 LOOP
      before_item := before_list->i; after_item := after_list->i;
      IF before_item IS NOT DISTINCT FROM after_item THEN CONTINUE; END IF;
      changed := changed + 1;
      IF changed > 1 OR before_item->>'ownerId' IS DISTINCT FROM p_actor OR
         (before_item - ARRAY['name','bio']) IS DISTINCT FROM (after_item - ARRAY['name','bio']) OR
         jsonb_typeof(after_item->'name') IS DISTINCT FROM 'string' OR COALESCE(trim(after_item->>'name'),'') = '' OR
         jsonb_typeof(after_item->'bio') IS DISTINCT FROM 'string' THEN RETURN false; END IF;
      fighter_id := before_item->>'id'; new_name := after_item->>'name'; new_bio := after_item->>'bio';
    END LOOP;
  END LOOP;
  IF changed <> 1 OR fighter_id IS NULL OR jsonb_array_length(COALESCE(p_old->'rounds','[]'::jsonb)) <> jsonb_array_length(COALESCE(p_new->'rounds','[]'::jsonb)) THEN RETURN false; END IF;
  FOR i IN 0..jsonb_array_length(COALESCE(p_old->'rounds','[]'::jsonb)) - 1 LOOP
    before_round := p_old->'rounds'->i; after_round := p_new->'rounds'->i;
    IF before_round IS NOT DISTINCT FROM after_round THEN CONTINUE; END IF;
    IF (before_round - ARRAY['combatants','winner']) IS DISTINCT FROM (after_round - ARRAY['combatants','winner']) THEN RETURN false; END IF;
    before_list := COALESCE(before_round->'combatants','[]'::jsonb); after_list := COALESCE(after_round->'combatants','[]'::jsonb);
    IF jsonb_array_length(before_list) <> jsonb_array_length(after_list) THEN RETURN false; END IF;
    FOR j IN 0..jsonb_array_length(before_list) - 1 LOOP
      before_item := before_list->j; after_item := after_list->j;
      IF before_item IS NOT DISTINCT FROM after_item THEN CONTINUE; END IF;
      IF before_item->>'id' IS DISTINCT FROM fighter_id OR before_item->>'ownerId' IS DISTINCT FROM p_actor OR
         after_item IS DISTINCT FROM (before_item || jsonb_build_object('name',new_name,'bio',new_bio)) THEN RETURN false; END IF;
    END LOOP;
    before_winner := before_round->'winner'; after_winner := after_round->'winner';
    IF before_winner IS DISTINCT FROM after_winner AND
       (before_winner->>'id' IS DISTINCT FROM fighter_id OR before_winner->>'ownerId' IS DISTINCT FROM p_actor OR
        after_winner IS DISTINCT FROM (before_winner || jsonb_build_object('name',new_name))) THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value OR datatype_mismatch THEN
  RETURN false;
END;
$$;

CREATE FUNCTION eights_private.player_room_change_allowed(p_old jsonb, p_new jsonb, p_actor text) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE is_player boolean;
DECLARE is_spectator boolean;
DECLARE old_round jsonb;
DECLARE new_round jsonb;
DECLARE old_chat jsonb;
DECLARE new_chat jsonb;
DECLARE round_index integer;
DECLARE i integer;
DECLARE roster_size integer;
BEGIN
  IF p_actor IS NULL OR p_old IS NULL OR p_new IS NULL OR p_old->>'phase' = 'ended' THEN RETURN false; END IF;
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_old->'players','[]'::jsonb)) p
    WHERE p->>'id' = p_actor AND COALESCE((p->>'isBot')::boolean,false) = false) INTO is_player;
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_old->'spectators','[]'::jsonb)) p
    WHERE p->>'id' = p_actor) INTO is_spectator;
  IF NOT is_player AND NOT is_spectator THEN RETURN false; END IF;
  IF (p_old - ARRAY['_revision','drafts','combatants','rounds','phase']) IS DISTINCT FROM
     (p_new - ARRAY['_revision','drafts','combatants','rounds','phase']) THEN RETURN false; END IF;

  IF (COALESCE(p_old->'drafts','{}'::jsonb) - p_actor) IS DISTINCT FROM (COALESCE(p_new->'drafts','{}'::jsonb) - p_actor)
     OR (COALESCE(p_old->'combatants','{}'::jsonb) - p_actor) IS DISTINCT FROM (COALESCE(p_new->'combatants','{}'::jsonb) - p_actor)
  THEN RETURN false; END IF;
  IF NOT is_player AND (p_old->'drafts' IS DISTINCT FROM p_new->'drafts' OR p_old->'combatants' IS DISTINCT FROM p_new->'combatants') THEN RETURN false; END IF;
  IF p_old->'drafts' IS DISTINCT FROM p_new->'drafts' AND p_old->>'phase' <> 'draft' THEN RETURN false; END IF;
  IF p_old->'combatants' IS DISTINCT FROM p_new->'combatants' THEN
    roster_size := COALESCE((p_old->'settings'->>'rosterSize')::integer, 8);
    IF p_old->>'phase' <> 'draft' OR
       jsonb_array_length(COALESCE(p_old->'combatants'->p_actor,'[]'::jsonb)) <> 0 OR
       jsonb_array_length(COALESCE(p_new->'combatants'->p_actor,'[]'::jsonb)) <> roster_size THEN RETURN false; END IF;
  END IF;
  IF is_player AND p_new->'combatants' ? p_actor AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_new->'combatants'->p_actor) c WHERE c->>'ownerId' IS DISTINCT FROM p_actor
  ) THEN RETURN false; END IF;

  IF p_old->>'phase' IS DISTINCT FROM p_new->>'phase' THEN
    IF is_player AND p_old->>'phase' = 'draft' AND p_new->>'phase' = 'battle' THEN
      roster_size := COALESCE((p_old->'settings'->>'rosterSize')::integer, 8);
      IF p_old->'combatants'->p_actor IS NOT DISTINCT FROM p_new->'combatants'->p_actor OR
         jsonb_array_length(COALESCE(p_old->'combatants'->p_actor,'[]'::jsonb)) >= roster_size THEN RETURN false; END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_old->'players','[]'::jsonb)) p
        WHERE COALESCE((p->>'isBot')::boolean,false) = false
          AND jsonb_array_length(COALESCE(p_new->'combatants'->(p->>'id'),'[]'::jsonb)) <> roster_size)
      THEN RETURN false; END IF;
    ELSIF is_player AND p_old->>'phase' IN ('vote','voting') AND p_new->>'phase' = 'battle'
      AND (COALESCE((p_old->'rounds'->((p_old->>'currentRound')::integer - 1))->'winner', 'null'::jsonb) <> 'null'::jsonb
        OR COALESCE((p_old->'rounds'->((p_old->>'currentRound')::integer - 1))->'draw', 'false'::jsonb) NOT IN ('null'::jsonb, 'false'::jsonb)) THEN
      NULL;
    ELSE RETURN false;
    END IF;
  END IF;

  IF jsonb_array_length(COALESCE(p_old->'rounds','[]'::jsonb)) <> jsonb_array_length(COALESCE(p_new->'rounds','[]'::jsonb)) THEN RETURN false; END IF;
  round_index := COALESCE((p_old->>'currentRound')::integer, 0) - 1;
  FOR i IN 0..jsonb_array_length(COALESCE(p_old->'rounds','[]'::jsonb)) - 1 LOOP
    old_round := p_old->'rounds'->i; new_round := p_new->'rounds'->i;
    IF i <> round_index THEN
      IF old_round IS DISTINCT FROM new_round THEN RETURN false; END IF;
      CONTINUE;
    END IF;
    IF old_round IS DISTINCT FROM new_round AND p_old->>'phase' NOT IN ('vote','voting') THEN RETURN false; END IF;
    IF (old_round - ARRAY['picks','playerReactions','chat']) IS DISTINCT FROM (new_round - ARRAY['picks','playerReactions','chat']) THEN RETURN false; END IF;
    IF (COALESCE(old_round->'picks','{}'::jsonb) - p_actor) IS DISTINCT FROM (COALESCE(new_round->'picks','{}'::jsonb) - p_actor)
       OR (COALESCE(old_round->'playerReactions','{}'::jsonb) - p_actor) IS DISTINCT FROM (COALESCE(new_round->'playerReactions','{}'::jsonb) - p_actor)
    THEN RETURN false; END IF;
    IF NOT is_player AND old_round->'picks' IS DISTINCT FROM new_round->'picks' THEN RETURN false; END IF;
    old_chat := COALESCE(old_round->'chat','[]'::jsonb); new_chat := COALESCE(new_round->'chat','[]'::jsonb);
    IF old_chat IS DISTINCT FROM new_chat AND (NOT is_player OR jsonb_array_length(new_chat) <> jsonb_array_length(old_chat) + 1
      OR new_chat - (jsonb_array_length(new_chat) - 1) IS DISTINCT FROM old_chat
      OR new_chat->(jsonb_array_length(new_chat) - 1)->>'playerId' IS DISTINCT FROM p_actor) THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value OR datatype_mismatch THEN
  RETURN false;
END;
$$;

CREATE FUNCTION eights_private.release_demoted_helper() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  DELETE FROM eights_private.host_assists WHERE identity_id = NEW.id;
  RETURN NEW;
END;
$$;

CREATE FUNCTION eights_private.replace_room_identity(p_value jsonb, p_old text, p_new text, p_context text DEFAULT ''::text) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE result jsonb; item record; new_key text; child jsonb;
BEGIN
  IF jsonb_typeof(p_value) = 'object' THEN
    result := '{}'::jsonb;
    FOR item IN SELECT key,value FROM jsonb_each(p_value) LOOP
      new_key := CASE WHEN item.key = p_old AND p_context IN ('combatants','drafts','prevWinners','picks','playerReactions') THEN p_new ELSE item.key END;
      IF new_key <> item.key AND p_value ? new_key THEN RAISE EXCEPTION 'Identity references conflict' USING ERRCODE = '22023'; END IF;
      IF jsonb_typeof(item.value) = 'string' AND item.value #>> '{}' = p_old AND
         (item.key IN ('host','seriesOwnerId','ownerId','playerId','authorId','requestedFrom','primaryOwnerId') OR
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

CREATE FUNCTION eights_private.room_join_allowed(p_old jsonb, p_new jsonb, p_actor text) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE old_players jsonb := COALESCE(p_old->'players','[]'::jsonb);
DECLARE new_players jsonb := COALESCE(p_new->'players','[]'::jsonb);
DECLARE old_spectators jsonb := COALESCE(p_old->'spectators','[]'::jsonb);
DECLARE new_spectators jsonb := COALESCE(p_new->'spectators','[]'::jsonb);
DECLARE new_entry jsonb;
BEGIN
  IF p_actor IS NULL OR p_old IS NULL OR p_new IS NULL OR p_old->>'phase' = 'ended' OR
     EXISTS (SELECT 1 FROM jsonb_array_elements(old_players) p WHERE p->>'id' = p_actor) OR
     EXISTS (SELECT 1 FROM jsonb_array_elements(old_spectators) p WHERE p->>'id' = p_actor)
  THEN RETURN false; END IF;
  IF (p_old - ARRAY['_revision','players','spectators']) IS DISTINCT FROM (p_new - ARRAY['_revision','players','spectators']) THEN RETURN false; END IF;

  IF p_old->>'phase' = 'lobby' AND old_spectators = new_spectators AND jsonb_array_length(new_players) = jsonb_array_length(old_players) + 1 THEN
    new_entry := new_players->(jsonb_array_length(new_players) - 1);
    RETURN new_entry->>'id' = p_actor AND COALESCE((new_entry->>'isBot')::boolean,false) = false
      AND new_players - (jsonb_array_length(new_players) - 1) = old_players;
  END IF;
  IF COALESCE((p_old->'settings'->>'spectatorsAllowed')::boolean,true) AND old_players = new_players
     AND jsonb_array_length(new_spectators) = jsonb_array_length(old_spectators) + 1 THEN
    new_entry := new_spectators->(jsonb_array_length(new_spectators) - 1);
    RETURN new_entry->>'id' = p_actor AND new_spectators - (jsonb_array_length(new_spectators) - 1) = old_spectators;
  END IF;
  RETURN false;
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value OR datatype_mismatch THEN
  RETURN false;
END;
$$;

CREATE FUNCTION eights_private.season_ballots() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE games jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN NEW.votes := NULL;
  ELSE
    NEW.votes := OLD.votes;
    IF OLD.status = 'ended' THEN RETURN NEW; END IF;
  END IF;
  IF NEW.status = 'ended' AND NEW.votes IS NULL THEN
    SELECT jsonb_agg(data) INTO games FROM public.rooms WHERE data->>'seasonId' = NEW.id;
    NEW.votes := jsonb_strip_nulls(jsonb_build_object(
      'favoriteCombatantAwardId',eights_private.open_ballot('season',NEW.id,'favorite_combatant',NULL,games),
      'mostCreativeAwardId',eights_private.open_ballot('season',NEW.id,'most_creative_combatant',NULL,games),
      'bestEvolutionAwardId',eights_private.open_ballot('season',NEW.id,'best_evolution',NULL,games)));
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION eights_private.session_identity(p_token text) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT identity_id FROM eights_private.sessions
  WHERE token_hash = encode(extensions.digest(COALESCE(p_token, ''), 'sha256'), 'hex')
    AND expires_at > now()
$$;

CREATE FUNCTION eights_private.sync_room_round_stats() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE old_round jsonb; new_round jsonb; i integer; n integer;
BEGIN
  IF OLD.data->'rounds' IS NOT DISTINCT FROM NEW.data->'rounds' THEN RETURN NEW; END IF;
  n := greatest(jsonb_array_length(COALESCE(OLD.data->'rounds','[]'::jsonb)),jsonb_array_length(COALESCE(NEW.data->'rounds','[]'::jsonb)));
  FOR i IN 0..n-1 LOOP
    old_round := OLD.data->'rounds'->i; new_round := NEW.data->'rounds'->i;
    IF old_round IS DISTINCT FROM new_round THEN
      IF old_round IS NOT NULL THEN PERFORM eights_private.apply_round_stats(old_round,-1); END IF;
      IF new_round IS NOT NULL THEN PERFORM eights_private.apply_round_stats(new_round,1); END IF;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE FUNCTION eights_private.watch_room_host() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.data->>'host' IS DISTINCT FROM OLD.data->>'host'
     OR NEW.data->>'host' = public.eights_current_actor() OR NEW.data->>'phase' = 'ended' THEN
    INSERT INTO eights_private.host_watch(room_id) VALUES (NEW.id)
      ON CONFLICT (room_id) DO UPDATE SET since = clock_timestamp();
    DELETE FROM eights_private.host_assists WHERE room_id = NEW.id;
  ELSIF OLD.data->'players' IS DISTINCT FROM NEW.data->'players' THEN
    DELETE FROM eights_private.host_assists WHERE room_id = NEW.id
      AND NOT eights_private.human_player(NEW.data,identity_id);
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.bump_room_revision() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  NEW.revision := OLD.revision + 1;
  NEW.data := jsonb_set(NEW.data, '{_revision}', to_jsonb(NEW.revision), true);
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.check_group_update() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
      RAISE EXCEPTION 'Group ownership cannot be changed' USING ERRCODE = '42501';
    END IF;
    IF OLD.owner_id IS DISTINCT FROM public.eights_current_actor() AND
       (to_jsonb(NEW) - ARRAY['tags', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['tags', 'updated_at']) THEN
      RAISE EXCEPTION 'Curators may only change tags' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.eights_admin_link_guest(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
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

CREATE FUNCTION public.eights_admin_link_guest_v1(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE item jsonb; expected bigint; existing public.rooms%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM eights_private.identities WHERE id = p_guest_id AND username IS NULL) OR
     NOT EXISTS (SELECT 1 FROM eights_private.identities WHERE id = p_user_id AND username IS NOT NULL) OR
     jsonb_typeof(p_room_updates) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid guest, account, or room updates' USING ERRCODE = '22023';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_room_updates) LOOP
    IF item->>'id' IS NULL OR item->'data'->>'id' IS DISTINCT FROM item->>'id' OR item->'data'->>'_revision' IS NULL THEN
      RAISE EXCEPTION 'Invalid room update' USING ERRCODE = '22023';
    END IF;
    expected := (item->'data'->>'_revision')::bigint;
    SELECT * INTO existing FROM public.rooms WHERE id = item->>'id' FOR UPDATE;
    IF existing.id IS NULL OR existing.revision <> expected THEN
      RAISE EXCEPTION 'A room changed; refresh and try again' USING ERRCODE = '40001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(existing.data->'players','[]'::jsonb)) p WHERE p->>'id' = p_guest_id) THEN
      RAISE EXCEPTION 'Guest is not in this game' USING ERRCODE = '22023';
    END IF;
    UPDATE public.rooms SET data = eights_private.replace_room_identity(existing.data,p_guest_id,p_user_id), updated_at = now()
      WHERE id = existing.id;
  END LOOP;
  UPDATE public.combatants SET owner_id = p_user_id, owner_name = p_owner_name, updated_at = now() WHERE owner_id = p_guest_id;
  UPDATE public.arenas SET owner_id = p_user_id, owner_name = p_owner_name, updated_at = now() WHERE owner_id = p_guest_id;
  UPDATE public.groups SET owner_id = p_user_id, owner_name = p_owner_name, updated_at = now() WHERE owner_id = p_guest_id;
  UPDATE public.arena_playlists SET owner_id = p_user_id, owner_name = p_owner_name, updated_at = now() WHERE owner_id = p_guest_id;
  UPDATE public.seasons SET owner_id = p_user_id, owner_name = p_owner_name, updated_at = now() WHERE owner_id = p_guest_id;
  UPDATE public.leagues SET owner_id = p_user_id, owner_name = p_owner_name, updated_at = now() WHERE owner_id = p_guest_id;
  DELETE FROM eights_private.identities WHERE id = p_guest_id;
END;
$$;

CREATE FUNCTION public.eights_admin_merge_tags(p_old text, p_new text) RETURNS integer
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$ SELECT eights_private.merge_tags_raw(p_old, p_new) $$;

CREATE FUNCTION public.eights_admin_reset_pin(p_username text, p_pin text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE actor_id text;
BEGIN
  IF p_username IS NULL OR p_pin IS NULL OR p_pin !~ '^[0-9]{5}$' THEN RETURN false; END IF;
  UPDATE eights_private.identities SET pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 10))
    WHERE lower(username) = lower(trim(p_username))
    RETURNING id INTO actor_id;
  IF actor_id IS NULL THEN RETURN false; END IF;
  DELETE FROM eights_private.sessions WHERE identity_id = actor_id;
  DELETE FROM eights_private.login_attempts WHERE username_key = lower(trim(p_username));
  UPDATE public.users SET needs_reset = false, updated_at = now() WHERE id = actor_id;
  RETURN true;
END;
$_$;

CREATE FUNCTION public.eights_can_edit_membership(p_group_id text, p_combatant_id text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT public.eights_current_actor() IS NOT NULL AND (
    public.eights_is_super_host() OR
    EXISTS (SELECT 1 FROM public.groups WHERE id = p_group_id AND owner_id = public.eights_current_actor()) OR
    EXISTS (SELECT 1 FROM public.combatants WHERE id = p_combatant_id AND owner_id = public.eights_current_actor())
  )
$$;

CREATE FUNCTION public.eights_claim_host_assistance(p_room_id text) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT eights_private.host_status(p_room_id,true)
$$;

CREATE FUNCTION public.eights_continue_series(p_previous_id text, p_expected_revision bigint, p_new_room jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor(); previous public.rooms%ROWTYPE;
DECLARE next_id text := p_new_room->>'id'; series_id text; series_owner text; series_index integer; created jsonb;
BEGIN
  SELECT * INTO previous FROM public.rooms WHERE id = p_previous_id FOR UPDATE;
  IF previous.id IS NULL OR p_expected_revision IS NULL OR previous.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  series_id := COALESCE(previous.data->>'seriesId', previous.id);
  series_owner := COALESCE(previous.data->>'seriesOwnerId', previous.data->>'host');
  series_index := COALESCE((previous.data->>'seriesIndex')::integer, 1);
  IF actor IS NULL OR previous.data->>'host' IS DISTINCT FROM actor OR
     COALESCE(previous.data->>'phase','') NOT IN ('battle','ended') OR previous.data->>'nextRoomId' IS NOT NULL OR
     next_id IS NULL OR next_id = '' OR next_id = previous.id OR
     p_new_room->>'host' IS DISTINCT FROM actor OR p_new_room->>'phase' IS DISTINCT FROM 'draft' OR
     p_new_room->>'prevRoomId' IS DISTINCT FROM previous.id OR p_new_room->>'seriesId' IS DISTINCT FROM series_id OR
     p_new_room->>'seriesOwnerId' IS DISTINCT FROM series_owner OR
     (p_new_room->>'seriesIndex')::integer IS DISTINCT FROM series_index + 1 OR
     p_new_room->'players' IS DISTINCT FROM previous.data->'players' THEN
    RAISE EXCEPTION 'Invalid series continuation' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.rooms (id,data,revision,updated_at)
    VALUES (next_id,jsonb_set(p_new_room,'{_revision}','0'::jsonb,true),0,now())
    ON CONFLICT (id) DO NOTHING RETURNING data INTO created;
  IF created IS NULL THEN RAISE EXCEPTION 'The next game code is already in use' USING ERRCODE = '23505'; END IF;
  UPDATE public.rooms SET data = data || jsonb_build_object('phase','ended','nextRoomId',next_id,
    'seriesId',series_id,'seriesIndex',series_index,'seriesOwnerId',series_owner), updated_at = now()
    WHERE id = previous.id;
  RETURN created;
END;
$$;

CREATE FUNCTION public.eights_current_actor() RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT eights_private.session_identity(
    COALESCE(NULLIF(current_setting('request.headers', true), ''), '{}')::jsonb->>'x-eights-session'
  )
$$;

CREATE FUNCTION public.eights_delete_stashed_combatant(p_id text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor();
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION 'Invalid session' USING ERRCODE = '42501'; END IF;
  PERFORM 1 FROM public.combatants WHERE id = p_id AND owner_id = actor AND status = 'stashed' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM public.combatant_groups WHERE combatant_id = p_id;
  DELETE FROM public.combatants WHERE id = p_id AND owner_id = actor AND status = 'stashed';
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.eights_delete_stashed_group(p_id text) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM 1 FROM public.groups WHERE id = p_id AND owner_id = public.eights_current_actor() AND status = 'stashed' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM public.combatant_groups WHERE group_id = p_id;
  DELETE FROM public.groups WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Group could not be deleted' USING ERRCODE = '40001'; END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION public.eights_delete_stashed_playlist(p_id uuid) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM 1 FROM public.arena_playlists WHERE id = p_id AND owner_id = public.eights_current_actor() AND status = 'stashed' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM public.arena_playlist_slots WHERE playlist_id = p_id;
  DELETE FROM public.arena_playlists WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Playlist could not be deleted' USING ERRCODE = '40001'; END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION public.eights_end_series_draft(p_room_id text, p_expected_revision bigint) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor(); current_room public.rooms%ROWTYPE; previous_room public.rooms%ROWTYPE;
BEGIN
  SELECT * INTO current_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF current_room.id IS NULL OR p_expected_revision IS NULL OR current_room.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  IF actor IS NULL OR actor IS DISTINCT FROM COALESCE(current_room.data->>'seriesOwnerId', current_room.data->>'host') OR
     current_room.data->>'phase' IS DISTINCT FROM 'draft' OR current_room.data->>'prevRoomId' IS NULL THEN
    RAISE EXCEPTION 'Only the series owner can close this series' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO previous_room FROM public.rooms WHERE id = current_room.data->>'prevRoomId' FOR UPDATE;
  IF previous_room.id IS NULL OR previous_room.data->>'phase' IS DISTINCT FROM 'ended' OR
     previous_room.data->>'nextRoomId' IS DISTINCT FROM p_room_id OR
     COALESCE(previous_room.data->>'seriesOwnerId',previous_room.data->>'host') IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'Series history changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  UPDATE public.rooms SET data = jsonb_set(jsonb_set(data,'{phase}','"ended"'::jsonb),'{cancelledAt}',to_jsonb(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)), updated_at = now() WHERE id = p_room_id;
  UPDATE public.rooms SET data = data - 'nextRoomId', updated_at = now() WHERE id = previous_room.id;
END;
$$;

CREATE FUNCTION public.eights_guest_session() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor_id text := gen_random_uuid()::text;
BEGIN
  INSERT INTO eights_private.identities (id) VALUES (actor_id);
  RETURN jsonb_build_object('id', actor_id, 'token', eights_private.new_session(actor_id));
END;
$$;

CREATE FUNCTION public.eights_is_super_host() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$ SELECT EXISTS (SELECT 1 FROM public.users WHERE id = public.eights_current_actor() AND is_super_host) $$;

CREATE FUNCTION public.eights_issue_guest_recovery(p_token text, p_room_id text, p_guest_id text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE room_data jsonb;
DECLARE recovery_token text := encode(extensions.gen_random_bytes(32), 'hex');
BEGIN
  SELECT data INTO room_data FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF room_data->>'host' IS NULL OR room_data->>'host' IS DISTINCT FROM eights_private.session_identity(p_token)
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(room_data->'players') p
                    WHERE p->>'id' = p_guest_id AND NOT COALESCE((p->>'isBot')::boolean, false))
     OR NOT EXISTS (SELECT 1 FROM eights_private.room_presence WHERE room_id = p_room_id AND identity_id = p_guest_id)
  THEN RETURN jsonb_build_object('error', 'Guest must have connected as a player in this game'); END IF;
  PERFORM 1 FROM eights_private.identities WHERE id = p_guest_id AND username IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Guest recovery is not available'); END IF;
  DELETE FROM eights_private.guest_recovery WHERE room_id = p_room_id AND identity_id = p_guest_id;
  INSERT INTO eights_private.guest_recovery (token_hash, room_id, identity_id, expires_at)
    VALUES (encode(extensions.digest(recovery_token, 'sha256'), 'hex'), p_room_id, p_guest_id, now() + interval '1 hour');
  RETURN jsonb_build_object('token', recovery_token);
END;
$$;

CREATE FUNCTION public.eights_link_room_identity(p_room_id text, p_guest_token text, p_expected_revision bigint) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor();
DECLARE guest text := eights_private.session_identity(p_guest_token);
DECLARE existing public.rooms%ROWTYPE; previous public.rooms%ROWTYPE; updated jsonb;
DECLARE previous_id text; series_id text; visited text[] := ARRAY[p_room_id]; actor_name text;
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
  IF actor <> guest AND existing.data->>'seriesOwnerId' = guest THEN
    previous_id := existing.data->>'prevRoomId';
    series_id := COALESCE(existing.data->>'seriesId',existing.id);
    WHILE previous_id IS NOT NULL LOOP
      IF previous_id = ANY(visited) OR cardinality(visited) >= 1000 THEN
        RAISE EXCEPTION 'Series history contains a cycle' USING ERRCODE = '22023';
      END IF;
      visited := array_append(visited,previous_id);
      SELECT * INTO previous FROM public.rooms WHERE id = previous_id FOR UPDATE;
      IF previous.id IS NULL OR COALESCE(previous.data->>'seriesId',previous.id) IS DISTINCT FROM series_id OR
         previous.data->>'seriesOwnerId' IS DISTINCT FROM guest THEN
        RAISE EXCEPTION 'Series ownership history changed' USING ERRCODE = '40001';
      END IF;
      UPDATE public.rooms SET data = jsonb_set(data,'{seriesOwnerId}',to_jsonb(actor)), updated_at = now() WHERE id = previous.id;
      previous_id := previous.data->>'prevRoomId';
    END LOOP;
  END IF;
  updated := eights_private.replace_room_identity(existing.data,guest,actor);
  UPDATE public.rooms SET data = updated, updated_at = now() WHERE id = p_room_id RETURNING data INTO updated;
  IF actor <> guest THEN
    SELECT username INTO actor_name FROM eights_private.identities WHERE id = actor;
    UPDATE public.combatants c SET owner_id = actor, owner_name = actor_name, updated_at = now()
      WHERE c.owner_id = guest AND (
        EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(existing.data->'combatants'->guest,'[]'::jsonb)) f WHERE f->>'id' = c.id) OR
        EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(existing.data->'rounds','[]'::jsonb)) round
          WHERE (round->'evolution'->>'toId' = c.id AND round->'evolution'->>'ownerId' = guest)
             OR (round->'merge'->>'toId' = c.id AND round->'merge'->>'primaryOwnerId' = guest))
      );
    UPDATE public.arenas a SET owner_id = actor, owner_name = actor_name, updated_at = now()
      WHERE a.owner_id = guest AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(existing.data->'rounds','[]'::jsonb)) round
          WHERE round->'arena'->>'id' = a.id OR round->'arenaEvolution'->>'variantId' = a.id
      );
  END IF;
  RETURN updated;
END;
$$;

CREATE FUNCTION public.eights_login(p_username text, p_pin text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE name_key text := lower(trim(COALESCE(p_username, '')));
DECLARE attempts integer;
DECLARE account eights_private.identities%ROWTYPE;
BEGIN
  IF length(name_key) NOT BETWEEN 1 AND 40 OR p_pin IS NULL OR p_pin !~ '^[0-9]{5}$' THEN
    RETURN jsonb_build_object('error', 'Invalid username or PIN');
  END IF;
  INSERT INTO eights_private.login_attempts AS a (username_key, count, window_started)
    VALUES (name_key, 1, now())
    ON CONFLICT (username_key) DO UPDATE SET
      count = CASE WHEN a.window_started < now() - interval '15 minutes' THEN 1 ELSE a.count + 1 END,
      window_started = CASE WHEN a.window_started < now() - interval '15 minutes' THEN now() ELSE a.window_started END
    RETURNING count INTO attempts;
  IF attempts > 5 THEN RETURN jsonb_build_object('error', 'Too many attempts. Try again later.'); END IF;
  SELECT * INTO account FROM eights_private.identities WHERE lower(username) = name_key;
  IF account.id IS NULL OR account.pin_hash IS DISTINCT FROM extensions.crypt(p_pin, account.pin_hash) THEN
    RETURN jsonb_build_object('error', 'Invalid username or PIN');
  END IF;
  DELETE FROM eights_private.login_attempts WHERE username_key = name_key;
  RETURN jsonb_build_object('id', account.id, 'username', account.username, 'token', eights_private.new_session(account.id));
END;
$_$;

CREATE FUNCTION public.eights_open_room_ballot(p_room_id text, p_revision bigint, p_kind text, p_pool text DEFAULT 'full'::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE r public.rooms%ROWTYPE; actor text := public.eights_current_actor(); aid text; field text; history jsonb; root_id text;
BEGIN
  SELECT * INTO r FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF r.id IS NULL OR p_revision IS DISTINCT FROM r.revision THEN
    RAISE EXCEPTION 'Game changed. Refresh before opening a ballot.' USING ERRCODE = '40001';
  END IF;
  IF actor IS NULL THEN RAISE EXCEPTION 'Session required' USING ERRCODE = '42501'; END IF;
  IF p_kind = 'mvp' AND r.data->>'phase' = 'battle' AND p_pool IN ('winners','full')
     AND (actor = r.data->>'host' OR eights_private.current_assistant(r.id,actor,r.data->>'host')) THEN
    aid := eights_private.open_ballot('game',r.id,p_kind,r.id,jsonb_build_array(r.data),p_pool);
    r.data := r.data || jsonb_build_object('mvpVote',jsonb_build_object('awardId',aid,'pool',p_pool));
  ELSIF p_kind IN ('favorite_combatant','best_evolution') AND r.data->>'phase' = 'draft'
    AND r.data->>'prevRoomId' IS NOT NULL AND jsonb_typeof(r.data->'seriesVotes') = 'object'
    AND actor = COALESCE(r.data->>'seriesOwnerId',r.data->>'host') THEN
    -- Follow reciprocal links, never just a client-supplied series ID.
    WITH RECURSIVE chain AS (
      SELECT r.id id,r.data data
      UNION
      SELECT prev.id,prev.data FROM chain c JOIN public.rooms prev ON prev.id = c.data->>'prevRoomId'
        AND prev.data->>'nextRoomId' = c.id AND prev.data->>'phase' = 'ended'
        AND COALESCE(prev.data->>'seriesOwnerId',prev.data->>'host') = actor
    )
    SELECT jsonb_agg(data),max(id) FILTER (WHERE data->>'prevRoomId' IS NULL) INTO history,root_id
      FROM chain WHERE id <> r.id;
    IF root_id IS NULL THEN RAISE EXCEPTION 'Series history is incomplete'; END IF;
    field := CASE WHEN p_kind = 'best_evolution' THEN 'bestEvolutionAwardId' ELSE 'bestCombatantAwardId' END;
    aid := eights_private.open_ballot('series',root_id,p_kind,r.id,history);
    r.data := jsonb_set(r.data,ARRAY['seriesVotes',field],to_jsonb(aid));
  ELSE RAISE EXCEPTION 'Cannot open this ballot' USING ERRCODE = '42501'; END IF;
  IF aid IS NULL THEN RAISE EXCEPTION 'No eligible nominees in this pool'; END IF;
  UPDATE public.rooms SET data = r.data, updated_at = now() WHERE id = r.id RETURNING data INTO history;
  RETURN history;
END;
$$;

CREATE FUNCTION public.eights_owns_playlist(p_playlist_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (SELECT 1 FROM public.arena_playlists WHERE id = p_playlist_id AND owner_id = public.eights_current_actor())
$$;

CREATE FUNCTION public.eights_pick_round(p_room_id text, p_round_id text, p_fighter_id text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor(); game jsonb; rd jsonb; idx integer;
BEGIN
  SELECT data INTO game FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  idx := (game->>'currentRound')::integer - 1;
  rd := game->'rounds'->idx;
  IF p_round_id IS NULL OR rd->>'id' IS DISTINCT FROM p_round_id OR idx < 0
     OR COALESCE(game->>'phase','') NOT IN ('vote','voting') OR rd->>'winner' IS NOT NULL
     OR COALESCE(rd->>'draw','false') <> 'false' THEN
    RAISE EXCEPTION 'This matchup is no longer open' USING ERRCODE = '40001';
  END IF;
  IF actor IS NULL OR NOT EXISTS (SELECT FROM jsonb_array_elements(game->'players') p
       WHERE p->>'id' = actor AND NOT COALESCE((p->>'isBot')::boolean,false))
     OR NOT EXISTS (SELECT FROM jsonb_array_elements(rd->'combatants') c WHERE c->>'id' = p_fighter_id) THEN
    RAISE EXCEPTION 'Invalid voter or pick' USING ERRCODE = '42501';
  END IF;
  UPDATE public.rooms SET data = jsonb_set(game,ARRAY['rounds',idx::text,'picks'],
    COALESCE(rd->'picks','{}'::jsonb) || jsonb_build_object(actor,p_fighter_id)), updated_at = now()
    WHERE id = p_room_id RETURNING data INTO game;
  RETURN game;
END;
$$;

CREATE FUNCTION public.eights_publish_game_arenas(p_room_id text, p_ids text[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor(); room_data jsonb;
BEGIN
  SELECT data INTO room_data FROM public.rooms WHERE id = p_room_id;
  IF actor IS NULL OR p_ids IS NULL OR room_data IS NULL OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(room_data->'players','[]'::jsonb)) p
      WHERE p->>'id' = actor AND COALESCE((p->>'isBot')::boolean,false) = false
  ) OR EXISTS (SELECT 1 FROM unnest(p_ids) id WHERE id IS NULL OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(room_data->'rounds','[]'::jsonb)) round WHERE round->'arena'->>'id' = id
  )) THEN RAISE EXCEPTION 'Arenas are not part of this game' USING ERRCODE = '42501'; END IF;
  UPDATE public.arenas SET status = 'published', updated_at = now() WHERE id = ANY(p_ids);
END;
$$;

CREATE FUNCTION public.eights_publish_game_combatants(p_room_id text, p_ids text[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor(); room_data jsonb;
BEGIN
  SELECT data INTO room_data FROM public.rooms WHERE id = p_room_id;
  IF actor IS NULL OR p_ids IS NULL OR room_data IS NULL OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(room_data->'players','[]'::jsonb)) p
      WHERE p->>'id' = actor AND COALESCE((p->>'isBot')::boolean,false) = false
  ) OR EXISTS (SELECT 1 FROM unnest(p_ids) id WHERE id IS NULL OR NOT (
    EXISTS (SELECT 1 FROM jsonb_each(COALESCE(room_data->'combatants','{}'::jsonb)) roster,
      LATERAL jsonb_array_elements(roster.value) fighter WHERE fighter->>'id' = id) OR
    EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(room_data->'rounds','[]'::jsonb)) round
      WHERE round->'evolution'->>'toId' = id OR round->'merge'->>'toId' = id)
  )) THEN RAISE EXCEPTION 'Combatants are not part of this game' USING ERRCODE = '42501'; END IF;
  UPDATE public.combatants SET status = 'published', updated_at = now() WHERE id = ANY(p_ids);
END;
$$;

CREATE FUNCTION public.eights_redeem_guest_recovery(p_room_id text, p_recovery_token text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE guest_id text;
DECLARE session_token text;
DECLARE room_data jsonb;
DECLARE link_hash text := encode(extensions.digest(p_recovery_token, 'sha256'), 'hex');
BEGIN
  SELECT data INTO room_data FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  SELECT i.id INTO guest_id FROM eights_private.guest_recovery r
    JOIN eights_private.identities i ON i.id = r.identity_id
    JOIN eights_private.room_presence h ON h.room_id = r.room_id AND h.identity_id = i.id
    WHERE r.token_hash = link_hash AND r.room_id = p_room_id AND r.expires_at > now()
      AND i.username IS NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(room_data->'players') p
        WHERE p->>'id' = i.id AND NOT COALESCE((p->>'isBot')::boolean, false))
    FOR UPDATE OF i;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'This rejoin link is invalid or expired'); END IF;
  DELETE FROM eights_private.guest_recovery WHERE token_hash = link_hash;
  session_token := eights_private.new_session(guest_id);
  UPDATE eights_private.sessions SET recovery_room_id = p_room_id
    WHERE token_hash = encode(extensions.digest(session_token, 'sha256'), 'hex');
  RETURN jsonb_build_object('id', guest_id, 'token', session_token);
END;
$$;

CREATE FUNCTION public.eights_register(p_token text, p_username text, p_pin text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE actor_id text := eights_private.session_identity(p_token);
DECLARE clean_name text := trim(p_username);
BEGIN
  IF actor_id IS NULL THEN RETURN jsonb_build_object('error', 'Invalid session'); END IF;
  IF clean_name IS NULL OR length(clean_name) NOT BETWEEN 1 AND 40 OR p_pin IS NULL OR p_pin !~ '^[0-9]{5}$' THEN
    RETURN jsonb_build_object('error', 'Enter a username and a five-digit PIN');
  END IF;
  PERFORM 1 FROM eights_private.identities WHERE id = actor_id FOR UPDATE;
  IF eights_private.session_identity(p_token) IS DISTINCT FROM actor_id THEN
    RETURN jsonb_build_object('error', 'Invalid session');
  END IF;
  UPDATE eights_private.identities SET username = clean_name, pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 10))
    WHERE id = actor_id AND username IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Session is already registered'); END IF;
  DELETE FROM eights_private.guest_recovery WHERE identity_id = actor_id;
  DELETE FROM eights_private.sessions WHERE identity_id = actor_id
    AND token_hash <> encode(extensions.digest(p_token, 'sha256'), 'hex');
  UPDATE eights_private.sessions SET recovery_room_id = NULL WHERE identity_id = actor_id;
  INSERT INTO public.users (id, username) VALUES (actor_id, clean_name);
  RETURN jsonb_build_object('id', actor_id, 'username', clean_name, 'is_super_host', false);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('error', 'Username already taken');
END;
$_$;

CREATE FUNCTION public.eights_remove_draft_player(p_room_id text, p_player_id text, p_expected_revision bigint) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor(); current_room public.rooms%ROWTYPE;
DECLARE player jsonb; fighter jsonb; players jsonb; updated jsonb;
BEGIN
  SELECT * INTO current_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF current_room.id IS NULL OR p_expected_revision IS NULL OR current_room.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  SELECT value INTO player FROM jsonb_array_elements(COALESCE(current_room.data->'players','[]'::jsonb))
    WHERE value->>'id' = p_player_id;
  IF actor IS NULL OR current_room.data->>'host' IS DISTINCT FROM actor OR actor = p_player_id OR
     current_room.data->>'phase' IS DISTINCT FROM 'draft' OR player IS NULL THEN
    RAISE EXCEPTION 'Only the game host can remove another player during the draft' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM eights_private.identities WHERE id = p_player_id AND username IS NOT NULL) THEN
    FOR fighter IN SELECT value FROM jsonb_array_elements(COALESCE(current_room.data->'combatants'->p_player_id,'[]'::jsonb)) LOOP
      IF fighter->>'id' IS NULL OR fighter->>'ownerId' IS DISTINCT FROM p_player_id THEN
        RAISE EXCEPTION 'Invalid draft combatant' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.combatants (id,name,bio,owner_id,owner_name,source,status,updated_at)
        VALUES (fighter->>'id',fighter->>'name',COALESCE(fighter->>'bio',''),p_player_id,COALESCE(fighter->>'ownerName',''),'created','stashed',now())
        ON CONFLICT (id) DO UPDATE SET source = 'created', updated_at = now()
          WHERE public.combatants.owner_id = p_player_id AND public.combatants.status = 'stashed';
    END LOOP;
  END IF;
  SELECT COALESCE(jsonb_agg(value ORDER BY ord),'[]'::jsonb) INTO players
    FROM jsonb_array_elements(current_room.data->'players') WITH ORDINALITY AS p(value,ord) WHERE value->>'id' <> p_player_id;
  updated := jsonb_set(current_room.data,'{players}',players);
  updated := jsonb_set(updated,'{combatants}',COALESCE(updated->'combatants','{}'::jsonb) - p_player_id);
  IF updated ? 'drafts' THEN updated := jsonb_set(updated,'{drafts}',(updated->'drafts') - p_player_id); END IF;
  UPDATE public.rooms SET data = updated, updated_at = now() WHERE id = p_room_id RETURNING data INTO updated;
  RETURN updated;
END;
$$;

CREATE FUNCTION public.eights_replace_combatant_groups(p_combatant_id text, p_group_ids text[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor_id text := public.eights_current_actor();
BEGIN
  IF actor_id IS NULL OR p_group_ids IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.combatants WHERE id = p_combatant_id AND (owner_id = actor_id OR public.eights_is_super_host())
  ) THEN RAISE EXCEPTION 'Combatant is not available' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_group_ids) x WHERE x IS NULL OR NOT EXISTS (SELECT 1 FROM public.groups WHERE id = x AND (status = 'published' OR owner_id = actor_id OR public.eights_is_super_host()))) THEN
    RAISE EXCEPTION 'Group not found' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.combatants WHERE id = p_combatant_id FOR UPDATE;
  DELETE FROM public.combatant_groups WHERE combatant_id = p_combatant_id;
  INSERT INTO public.combatant_groups (combatant_id, group_id, added_by)
    SELECT DISTINCT p_combatant_id, item, actor_id FROM unnest(p_group_ids) item;
END;
$$;

CREATE FUNCTION public.eights_replace_group_combatants(p_group_id text, p_combatant_ids text[]) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE actor_id text := public.eights_current_actor();
BEGIN
  IF actor_id IS NULL OR p_combatant_ids IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.groups WHERE id = p_group_id AND
      (owner_id = actor_id OR (status = 'published' AND public.eights_is_super_host()))
  ) THEN RAISE EXCEPTION 'Group is not available' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_combatant_ids) x WHERE x IS NULL OR NOT EXISTS (SELECT 1 FROM public.combatants WHERE id = x)) THEN
    RAISE EXCEPTION 'Combatant not found' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.groups WHERE id = p_group_id FOR UPDATE;
  DELETE FROM public.combatant_groups WHERE group_id = p_group_id;
  INSERT INTO public.combatant_groups (combatant_id, group_id, added_by)
    SELECT DISTINCT item, p_group_id, actor_id FROM unnest(p_combatant_ids) item;
END;
$$;

CREATE FUNCTION public.eights_replace_playlist_slots(p_playlist_id uuid, p_arena_ids text[]) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF p_arena_ids IS NULL OR NOT public.eights_owns_playlist(p_playlist_id) THEN
    RAISE EXCEPTION 'Playlist is not available' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.arena_playlists WHERE id = p_playlist_id FOR UPDATE;
  DELETE FROM public.arena_playlist_slots WHERE playlist_id = p_playlist_id;
  INSERT INTO public.arena_playlist_slots (playlist_id, arena_id, position)
    SELECT p_playlist_id, item.arena_id, item.position::integer
    FROM unnest(p_arena_ids) WITH ORDINALITY AS item(arena_id, position);
END;
$$;

CREATE FUNCTION public.eights_revoke_guest_recovery(p_token text, p_room_id text, p_guest_id text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE host_id text;
DECLARE removed_link boolean;
BEGIN
  SELECT data->>'host' INTO host_id FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF host_id IS NULL OR host_id IS DISTINCT FROM eights_private.session_identity(p_token) THEN RETURN false; END IF;
  PERFORM 1 FROM eights_private.identities WHERE id = p_guest_id AND username IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM eights_private.guest_recovery WHERE room_id = p_room_id AND identity_id = p_guest_id;
  removed_link := FOUND;
  DELETE FROM eights_private.sessions WHERE recovery_room_id = p_room_id AND identity_id = p_guest_id;
  RETURN removed_link OR FOUND;
END;
$$;

CREATE FUNCTION public.eights_revoke_session(p_token text) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  DELETE FROM eights_private.sessions
  WHERE token_hash = encode(extensions.digest(COALESCE(p_token, ''), 'sha256'), 'hex')
$$;

CREATE FUNCTION public.eights_room_heartbeat(p_room_id text) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT eights_private.host_status(p_room_id,false)
$$;

CREATE FUNCTION public.eights_save_arena_variant(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor(); existing public.rooms%ROWTYPE; idx integer;
DECLARE old_round jsonb; new_round jsonb; snapshot jsonb; revision_out bigint;
BEGIN
  SELECT * INTO existing FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF existing.id IS NULL OR p_expected_revision IS NULL OR existing.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  idx := COALESCE((existing.data->>'currentRound')::integer,0) - 1;
  IF actor IS NULL OR existing.data->>'host' IS DISTINCT FROM actor OR idx < 0 OR p_data->>'id' IS DISTINCT FROM p_room_id OR
     (existing.data - ARRAY['_revision','rounds','arenaEvolutionOverride']) IS DISTINCT FROM
     (p_data - ARRAY['_revision','rounds','arenaEvolutionOverride']) OR
     jsonb_array_length(existing.data->'rounds') <> jsonb_array_length(p_data->'rounds') THEN
    RAISE EXCEPTION 'Arena evolution is not permitted' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM generate_series(0,jsonb_array_length(existing.data->'rounds') - 1) i
    WHERE i <> idx AND existing.data->'rounds'->i IS DISTINCT FROM p_data->'rounds'->i) THEN
    RAISE EXCEPTION 'Arena evolution changed another round' USING ERRCODE = '42501';
  END IF;
  old_round := existing.data->'rounds'->idx; new_round := p_data->'rounds'->idx;
  snapshot := new_round->'arenaEvolution'->'snapshot';
  IF old_round->'arena'->>'id' IS NULL OR old_round ? 'arenaEvolution' OR
     (old_round - 'arenaEvolution') IS DISTINCT FROM (new_round - 'arenaEvolution') OR
     p_variant->>'id' IS DISTINCT FROM new_round->'arenaEvolution'->>'variantId' OR
     p_variant->>'name' IS DISTINCT FROM new_round->'arenaEvolution'->>'variantName' OR
     p_variant->>'id' IS DISTINCT FROM snapshot->>'id' OR p_variant->>'name' IS DISTINCT FROM snapshot->>'name' OR
     p_variant->>'bio' IS DISTINCT FROM snapshot->>'description' OR
     p_variant->>'parentId' IS DISTINCT FROM old_round->'arena'->>'id' OR
     p_variant->>'ownerId' IS DISTINCT FROM actor OR
     p_variant->'bornFrom'->>'gameCode' IS DISTINCT FROM existing.data->>'code' OR
     p_data->'arenaEvolutionOverride' IS DISTINCT FROM jsonb_build_object('id',p_variant->>'id','snapshot',snapshot) THEN
    RAISE EXCEPTION 'Arena variant does not match this round' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.arenas (id,name,bio,rules,tags,owner_id,owner_name,root_id,parent_id,generation,born_from,status,updated_at)
    VALUES (p_variant->>'id',p_variant->>'name',p_variant->>'bio',p_variant->>'rules',
      ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_variant->'tags','[]'::jsonb))),actor,p_variant->>'ownerName',
      p_variant->>'rootId',p_variant->>'parentId',(p_variant->>'generation')::integer,p_variant->'bornFrom','stashed',now());
  revision_out := public.eights_save_room_authorized(p_room_id,p_data,p_expected_revision);
  RETURN revision_out;
END;
$$;

CREATE FUNCTION public.eights_save_room_authorized(p_id text, p_data jsonb, p_expected_revision bigint DEFAULT NULL::bigint) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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

CREATE FUNCTION public.eights_save_room_authorized_v1(p_id text, p_data jsonb, p_expected_revision bigint DEFAULT NULL::bigint) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor();
DECLARE existing public.rooms%ROWTYPE;
DECLARE revision_out bigint;
DECLARE allowed boolean := false;
BEGIN
  IF actor IS NULL OR p_id IS NULL OR p_id = '' OR p_data IS NULL OR p_data->>'id' IS DISTINCT FROM p_id THEN
    RAISE EXCEPTION 'Invalid session or room data' USING ERRCODE = '42501';
  END IF;
  IF p_expected_revision IS NULL THEN
    IF p_data->>'host' IS DISTINCT FROM actor OR NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(p_data->'players','[]'::jsonb)) p
      WHERE p->>'id' = actor AND COALESCE((p->>'isBot')::boolean,false) = false
    ) THEN RAISE EXCEPTION 'Only the host may create a game' USING ERRCODE = '42501'; END IF;
    INSERT INTO public.rooms (id, data, revision, updated_at)
      VALUES (p_id, jsonb_set(p_data,'{_revision}','0'::jsonb,true), 0, now())
      ON CONFLICT (id) DO NOTHING RETURNING revision INTO revision_out;
  ELSE
    SELECT * INTO existing FROM public.rooms WHERE id = p_id FOR UPDATE;
    IF existing.id IS NULL OR existing.revision IS DISTINCT FROM p_expected_revision THEN
      RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
    END IF;
    IF existing.data->>'host' = actor THEN
      IF existing.data->>'host' IS DISTINCT FROM p_data->>'host' THEN
        RAISE EXCEPTION 'Use the host transfer control' USING ERRCODE = '42501';
      END IF;
      INSERT INTO eights_private.room_presence (room_id, identity_id, last_seen) VALUES (p_id, actor, now())
        ON CONFLICT (room_id, identity_id) DO UPDATE SET last_seen = EXCLUDED.last_seen;
      DELETE FROM eights_private.host_assists WHERE room_id = p_id;
      IF existing.data->>'phase' = 'ended' THEN
        allowed := COALESCE(existing.data->'nextRoomId','null'::jsonb) = 'null'::jsonb AND
          (existing.data - ARRAY['_revision','nextRoomId','seriesId','seriesIndex']) = (p_data - ARRAY['_revision','nextRoomId','seriesId','seriesIndex']);
      ELSE allowed := true; END IF;
    ELSE
      allowed := eights_private.player_room_change_allowed(existing.data,p_data,actor) OR
        eights_private.room_join_allowed(existing.data,p_data,actor) OR
        (eights_private.current_assistant(p_id,actor,existing.data->>'host') AND
          (eights_private.assistant_room_change_allowed(existing.data,p_data) OR
           eights_private.assistant_result_allowed(existing.data,p_data,actor)));
    END IF;
    IF NOT COALESCE(allowed,false) THEN RAISE EXCEPTION 'This game action is not permitted' USING ERRCODE = '42501'; END IF;
    UPDATE public.rooms SET data = p_data, updated_at = now() WHERE id = p_id AND revision = p_expected_revision
      RETURNING revision INTO revision_out;
  END IF;
  IF revision_out IS NULL THEN RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001'; END IF;
  RETURN revision_out;
END;
$$;

CREATE FUNCTION public.eights_save_room_authorized_v2(p_id text, p_data jsonb, p_expected_revision bigint DEFAULT NULL::bigint) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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

CREATE FUNCTION public.eights_save_room_authorized_v3(p_id text, p_data jsonb, p_expected_revision bigint DEFAULT NULL::bigint) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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

CREATE FUNCTION public.eights_save_room_authorized_v4(p_id text, p_data jsonb, p_expected_revision bigint DEFAULT NULL::bigint) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor(); existing public.rooms%ROWTYPE; revision_out bigint;
BEGIN
  IF p_expected_revision IS NULL THEN
    IF p_data->>'prevRoomId' IS NULL THEN
      IF p_data->>'seriesOwnerId' IS NOT NULL AND p_data->>'seriesOwnerId' IS DISTINCT FROM actor THEN
        RAISE EXCEPTION 'Series owner must match the creator' USING ERRCODE = '42501';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.rooms previous WHERE previous.id = p_data->>'prevRoomId'
      AND previous.data->>'phase' IN ('battle','ended') AND previous.data->>'nextRoomId' IS NULL AND previous.data->>'host' = actor
      AND p_data->>'seriesOwnerId' = COALESCE(previous.data->>'seriesOwnerId',previous.data->>'host')) THEN
      RAISE EXCEPTION 'Invalid series continuation' USING ERRCODE = '42501';
    END IF;
  ELSE
    SELECT * INTO existing FROM public.rooms WHERE id = p_id FOR UPDATE;
    IF existing.id IS NOT NULL AND existing.revision = p_expected_revision THEN
      IF existing.data->'seriesOwnerId' IS DISTINCT FROM p_data->'seriesOwnerId' THEN
        RAISE EXCEPTION 'Series ownership cannot be transferred with a game' USING ERRCODE = '42501';
      END IF;
      IF existing.data->>'prevRoomId' IS NOT NULL AND existing.data->>'phase' = 'draft' THEN
        IF p_data->>'phase' = 'ended' THEN RAISE EXCEPTION 'Use the series closure control' USING ERRCODE = '42501'; END IF;
        IF existing.data->'seriesVotes' IS DISTINCT FROM p_data->'seriesVotes' THEN
          IF actor IS NULL OR actor IS DISTINCT FROM COALESCE(existing.data->>'seriesOwnerId',existing.data->>'host') OR
             (existing.data - ARRAY['_revision','seriesVotes']) IS DISTINCT FROM (p_data - ARRAY['_revision','seriesVotes']) THEN
            RAISE EXCEPTION 'Only the series owner can manage series votes' USING ERRCODE = '42501';
          END IF;
          UPDATE public.rooms SET data = p_data, updated_at = now() WHERE id = p_id RETURNING revision INTO revision_out;
          RETURN revision_out;
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN public.eights_save_room_authorized_v3(p_id,p_data,p_expected_revision);
END;
$$;

CREATE FUNCTION public.eights_save_room_variant(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE current_room public.rooms%ROWTYPE; idx integer; current_round jsonb;
BEGIN
  SELECT * INTO current_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF current_room.id IS NULL OR p_expected_revision IS NULL OR current_room.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  idx := COALESCE((current_room.data->>'currentRound')::integer,0) - 1;
  current_round := current_room.data->'rounds'->idx;
  IF COALESCE(current_room.data->>'phase','') NOT IN ('vote','voting') OR idx < 0 OR current_round IS NULL OR
     COALESCE(current_round->'winner','null'::jsonb) <> 'null'::jsonb OR
     COALESCE(current_round->'draw','null'::jsonb) NOT IN ('null'::jsonb,'false'::jsonb) THEN
    RAISE EXCEPTION 'The round is no longer awaiting a result' USING ERRCODE = '42501';
  END IF;
  RETURN public.eights_save_room_variant_v1(p_room_id,p_expected_revision,p_data,p_variant);
END;
$$;

CREATE FUNCTION public.eights_save_room_variant_v1(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor(); existing public.rooms%ROWTYPE; idx integer;
DECLARE old_round jsonb; story jsonb; parent jsonb; parent_ids jsonb; revision_out bigint;
BEGIN
  SELECT * INTO existing FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF existing.id IS NULL OR p_expected_revision IS NULL OR existing.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  idx := COALESCE((existing.data->>'currentRound')::integer,0) - 1;
  IF actor IS NULL OR idx < 0 OR p_data->>'id' IS DISTINCT FROM p_room_id OR
     p_data->>'phase' IS DISTINCT FROM 'battle' OR NOT (
       existing.data->>'host' = actor OR
       eights_private.delegated_evolution_allowed(existing.data,p_data,actor) OR
       eights_private.delegated_merge_allowed(existing.data,p_data,actor)
     ) THEN RAISE EXCEPTION 'Variant action is not permitted' USING ERRCODE = '42501'; END IF;
  old_round := existing.data->'rounds'->idx;
  story := COALESCE(p_data->'rounds'->idx->'evolution', p_data->'rounds'->idx->'merge');
  parent_ids := COALESCE(story->'fromIds',jsonb_build_array(story->>'fromId'));
  IF jsonb_typeof(parent_ids) IS DISTINCT FROM 'array' OR EXISTS (
    SELECT 1 FROM jsonb_array_elements_text(parent_ids) id WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(old_round->'combatants','[]'::jsonb)) c WHERE c->>'id' = id
    )
  ) THEN RAISE EXCEPTION 'Variant parents are not in this round' USING ERRCODE = '22023'; END IF;
  SELECT c INTO parent FROM jsonb_array_elements(COALESCE(old_round->'combatants','[]'::jsonb)) c
    WHERE c->>'id' = p_variant->'lineage'->>'parentId' AND parent_ids ? (c->>'id');
  IF story IS NULL OR parent IS NULL OR p_variant->>'id' IS DISTINCT FROM story->>'toId' OR
     p_variant->>'name' IS DISTINCT FROM story->>'toName' OR p_variant->>'bio' IS DISTINCT FROM story->>'toBio' OR
     p_variant->>'ownerId' IS DISTINCT FROM parent->>'ownerId' OR p_variant->>'ownerName' IS DISTINCT FROM parent->>'ownerName' OR
     COALESCE(story->>'ownerId',story->>'primaryOwnerId') IS DISTINCT FROM parent->>'ownerId' OR
     p_variant->'lineage'->'bornFrom'->>'gameCode' IS DISTINCT FROM existing.data->>'code' THEN
    RAISE EXCEPTION 'Variant does not match this round' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.combatants (id,name,bio,owner_id,owner_name,lineage,status,updated_at)
    VALUES (p_variant->>'id',p_variant->>'name',p_variant->>'bio',p_variant->>'ownerId',p_variant->>'ownerName',p_variant->'lineage','stashed',now());
  INSERT INTO public.combatant_groups (combatant_id,group_id,added_by)
    SELECT DISTINCT p_variant->>'id',cg.group_id,actor FROM public.combatant_groups cg
    WHERE parent_ids ? cg.combatant_id;
  revision_out := public.eights_save_room_authorized(p_room_id,p_data,p_expected_revision);
  RETURN revision_out;
END;
$$;

CREATE FUNCTION public.eights_save_workshop_combatant(p_id text, p_name text, p_bio text, p_tags text[], p_group_ids text[], p_create boolean, p_status text DEFAULT 'stashed'::text, p_bio_history jsonb DEFAULT '[]'::jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor(); actor_name text;
BEGIN
  SELECT username INTO actor_name FROM eights_private.identities WHERE id = actor;
  IF actor IS NULL OR actor_name IS NULL OR COALESCE(trim(p_id),'') = '' OR COALESCE(trim(p_name),'') = '' OR
     p_tags IS NULL OR p_group_ids IS NULL OR p_create IS NULL OR p_status NOT IN ('stashed','published') OR
     jsonb_typeof(p_bio_history) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid workshop combatant' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_group_ids) AS requested(group_id) WHERE requested.group_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.groups WHERE groups.id = requested.group_id AND (status = 'published' OR owner_id = actor OR public.eights_is_super_host())
  )) THEN RAISE EXCEPTION 'Group not found' USING ERRCODE = '22023'; END IF;
  IF p_create THEN
    INSERT INTO public.combatants (id,name,bio,tags,owner_id,owner_name,source,status,updated_at)
      VALUES (p_id,p_name,COALESCE(p_bio,''),p_tags,actor,actor_name,'created',p_status,now());
  ELSE
    UPDATE public.combatants SET name = p_name, bio = COALESCE(p_bio,''), tags = p_tags,
      bio_history = p_bio_history, updated_at = now()
      WHERE id = p_id AND owner_id = actor AND source = 'created';
    IF NOT FOUND THEN RAISE EXCEPTION 'Combatant not available' USING ERRCODE = '42501'; END IF;
  END IF;
  DELETE FROM public.combatant_groups WHERE combatant_id = p_id;
  INSERT INTO public.combatant_groups (combatant_id,group_id,added_by)
    SELECT DISTINCT p_id,id,actor FROM unnest(p_group_ids) id;
END;
$$;

CREATE FUNCTION public.eights_session(p_token text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor_id text := eights_private.session_identity(p_token);
DECLARE actor eights_private.identities%ROWTYPE;
DECLARE super_host boolean;
BEGIN
  IF actor_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO actor FROM eights_private.identities WHERE id = actor_id;
  SELECT is_super_host INTO super_host FROM public.users WHERE id = actor_id;
  RETURN jsonb_build_object('id', actor.id, 'username', actor.username, 'is_super_host', COALESCE(super_host, false));
END;
$$;

CREATE FUNCTION public.eights_spectator_host_status(p_room_id text) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT jsonb_build_object('acting_host_id',
    CASE WHEN eights_private.current_assistant(r.id,a.identity_id,r.data->>'host') THEN a.identity_id END)
  FROM public.rooms r LEFT JOIN eights_private.host_assists a ON a.room_id = r.id
  WHERE r.id = p_room_id AND EXISTS (
    SELECT FROM jsonb_array_elements(r.data->'spectators') s WHERE s->>'id' = public.eights_current_actor())
$$;

SET default_tablespace = '';

SET default_table_access_method = heap;

CREATE TABLE public.awards (
    id text NOT NULL,
    type text NOT NULL,
    layer text NOT NULL,
    scope_id text NOT NULL,
    scope_type text NOT NULL,
    recipient_type text NOT NULL,
    recipient_id text,
    recipient_name text,
    value numeric,
    co_award boolean DEFAULT false NOT NULL,
    awarded_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    ballot_state jsonb,
    ballot_room_id text,
    result jsonb,
    CONSTRAINT awards_layer_check CHECK ((layer = ANY (ARRAY['game'::text, 'series'::text, 'season'::text, 'league'::text]))),
    CONSTRAINT awards_recipient_type_check CHECK ((recipient_type = ANY (ARRAY['combatant'::text, 'player'::text]))),
    CONSTRAINT awards_scope_type_check CHECK ((scope_type = ANY (ARRAY['game'::text, 'series'::text, 'season'::text, 'league'::text])))
);

CREATE FUNCTION public.eights_submit_ballot(p_award_id text, p_phase text, p_nominee_id text DEFAULT NULL::text, p_close boolean DEFAULT false) RETURNS public.awards
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE a public.awards%ROWTYPE; actor text := public.eights_current_actor(); authority text; room_data jsonb;
DECLARE bs jsonb; voters jsonb; choices jsonb; nominee jsonb; leaders jsonb; winner jsonb; shared boolean;
DECLARE total integer; support integer; stamp timestamptz := clock_timestamp(); context_room text; season_id text;
BEGIN
  -- Lock in parent -> award order, including host return and transfer.
  SELECT ballot_room_id, CASE WHEN layer = 'season' THEN scope_id END INTO context_room, season_id
    FROM public.awards WHERE id = p_award_id;
  IF season_id IS NOT NULL THEN
    SELECT owner_id INTO authority FROM public.seasons WHERE id = season_id AND status = 'ended' FOR UPDATE;
  ELSE
    SELECT data INTO room_data FROM public.rooms WHERE id = context_room FOR UPDATE;
  END IF;
  SELECT * INTO a FROM public.awards WHERE id = p_award_id FOR UPDATE;
  bs := a.ballot_state;
  IF actor IS NULL OR bs IS NULL OR p_phase IS DISTINCT FROM bs->>'phase' OR p_close IS NULL THEN
    RAISE EXCEPTION 'Session or ballot changed. Refresh the ballot.' USING ERRCODE = '40001';
  END IF;
  IF a.layer = 'game' AND room_data->>'phase' = 'battle' AND room_data#>>'{mvpVote,awardId}' = a.id THEN
    authority := room_data->>'host';
    IF eights_private.current_assistant(context_room,actor,authority) THEN authority := actor; END IF;
  ELSIF a.layer = 'series' AND room_data->>'phase' = 'draft' AND
    a.id IN (room_data#>>'{seriesVotes,bestCombatantAwardId}',room_data#>>'{seriesVotes,bestEvolutionAwardId}') THEN
    authority := COALESCE(room_data->>'seriesOwnerId',room_data->>'host');
  END IF;
  IF authority IS NULL THEN RAISE EXCEPTION 'This ballot is inactive' USING ERRCODE = '42501'; END IF;
  voters := bs->'voters';
  choices := COALESCE(bs->'runoffPool',bs->'nominees');
  IF p_close THEN
    IF actor <> authority OR p_nominee_id IS NOT NULL THEN RAISE EXCEPTION 'Only the ballot host can close' USING ERRCODE = '42501'; END IF;
  ELSE
    IF voters IS NULL OR NOT voters ? actor OR bs->'lockedVoterIds' ? actor THEN
      RAISE EXCEPTION 'Ineligible or already locked in' USING ERRCODE = '42501';
    END IF;
    IF p_nominee_id IS NOT NULL THEN
      SELECT value INTO nominee FROM jsonb_array_elements(choices) WHERE value->>'id' = p_nominee_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'Invalid nominee' USING ERRCODE = '22023'; END IF;
      INSERT INTO public.votes(id,award_id,voter_id,voter_name,nominee_id,nominee_type,nominee_name,phase)
        VALUES(gen_random_uuid()::text,a.id,actor,voters->>actor,p_nominee_id,'combatant',nominee->>'name',p_phase);
    END IF;
    bs := jsonb_set(bs,'{lockedVoterIds}',(bs->'lockedVoterIds') || to_jsonb(actor));
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(voters) v WHERE NOT (bs->'lockedVoterIds' ? v)) THEN
      UPDATE public.awards SET ballot_state = bs,updated_at = stamp WHERE id = a.id RETURNING * INTO a;
      RETURN a;
    END IF;
  END IF;

  IF p_close AND p_phase = 'runoff' THEN leaders := choices;
  ELSE
    WITH counts AS (SELECT nominee_id,count(*) n FROM public.votes WHERE award_id = a.id AND phase = p_phase GROUP BY nominee_id)
    SELECT jsonb_agg(c ORDER BY c->>'id') INTO leaders FROM jsonb_array_elements(choices) c
      JOIN counts ON nominee_id = c->>'id' WHERE n = (SELECT max(n) FROM counts);
  END IF;
  shared := COALESCE(jsonb_array_length(leaders),0) > 1;
  IF shared AND p_phase = 'nomination' AND NOT p_close THEN
    UPDATE public.awards SET ballot_state = jsonb_build_object('phase','runoff','lockedVoterIds','[]'::jsonb,'runoffPool',leaders,'voters',voters),
      updated_at = stamp WHERE id = a.id RETURNING * INTO a;
    RETURN a;
  END IF;

  -- [] is a completed ballot with no nominations, never a pending vote.
  UPDATE public.awards SET result = COALESCE(leaders,'[]'::jsonb),ballot_state = NULL,
    recipient_id = leaders#>>'{0,id}',recipient_name = leaders#>>'{0,name}',co_award = shared,
    awarded_at = CASE WHEN leaders IS NOT NULL THEN stamp END,updated_at = stamp
    WHERE id = a.id RETURNING * INTO a;
  FOR winner IN SELECT value FROM jsonb_array_elements(leaders) LOOP
    IF winner->>'id' <> a.recipient_id THEN
      INSERT INTO public.awards(id,type,layer,scope_id,scope_type,recipient_type,recipient_id,recipient_name,co_award,awarded_at)
        VALUES(gen_random_uuid()::text,a.type,a.layer,a.scope_id,a.scope_type,'combatant',winner->>'id',winner->>'name',true,stamp);
    END IF;
    IF a.type = 'mvp' THEN
      SELECT count(*),count(*) FILTER (WHERE nominee_id = winner->>'id') INTO total,support
        FROM public.votes WHERE award_id = a.id AND phase = p_phase;
      INSERT INTO eights_private.game_mvp_records VALUES (a.scope_id,a.id,winner->>'id');
      -- Room-only fighters still get their award even without a global profile.
      UPDATE public.combatants SET mvp_record = COALESCE(mvp_record,'[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'gameCode',room_data->>'code','voteShare',COALESCE(round(100.0 * support / NULLIF(total,0)),0),'coMvp',shared)),
        updated_at = stamp WHERE id = winner->>'id';
    END IF;
  END LOOP;
  RETURN a;
END;
$$;

CREATE FUNCTION public.eights_superhost_arena_metadata(p_id text, p_tags text[] DEFAULT NULL::text[], p_pools text[] DEFAULT NULL::text[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF NOT public.eights_is_super_host() THEN RAISE EXCEPTION 'Super Host required' USING ERRCODE = '42501'; END IF;
  UPDATE public.arenas SET tags = COALESCE(p_tags,tags), pools = COALESCE(p_pools,pools), updated_at = now()
    WHERE id = p_id AND status = 'published';
  IF NOT FOUND THEN RAISE EXCEPTION 'Published arena not found' USING ERRCODE = '22023'; END IF;
END;
$$;

CREATE FUNCTION public.eights_superhost_combatant_action(p_id text, p_action text, p_tags text[] DEFAULT NULL::text[], p_note text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor(); actor_name text;
BEGIN
  IF NOT public.eights_is_super_host() OR actor IS NULL THEN
    RAISE EXCEPTION 'Super Host required' USING ERRCODE = '42501';
  END IF;
  SELECT username INTO actor_name FROM public.users WHERE id = actor;
  IF p_action = 'tags' AND p_tags IS NOT NULL THEN
    UPDATE public.combatants SET tags = p_tags, updated_at = now() WHERE id = p_id AND status = 'published';
  ELSIF p_action = 'induct' THEN
    UPDATE public.combatants SET hall_of_fame = true, inducted_at = now(), inducted_by = actor_name,
      induction_note = COALESCE(p_note,''), removed_at = NULL, removed_by = NULL, updated_at = now()
      WHERE id = p_id AND status = 'published';
  ELSIF p_action = 'remove' THEN
    UPDATE public.combatants SET hall_of_fame = false, removed_at = now(), removed_by = actor_name, updated_at = now()
      WHERE id = p_id AND status = 'published';
  ELSIF p_action = 'note' THEN
    UPDATE public.combatants SET induction_note = COALESCE(p_note,''), updated_at = now()
      WHERE id = p_id AND status = 'published';
  ELSE RAISE EXCEPTION 'Invalid curation action' USING ERRCODE = '22023';
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Published combatant not found' USING ERRCODE = '22023'; END IF;
END;
$$;

CREATE FUNCTION public.eights_transfer_game_host(p_room_id text, p_new_host text, p_expected_revision bigint) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor_id text := public.eights_current_actor();
DECLARE current_room public.rooms%ROWTYPE;
DECLARE transition jsonb;
BEGIN
  SELECT * INTO current_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF actor_id IS NULL OR current_room.id IS NULL OR current_room.data->>'host' IS DISTINCT FROM actor_id OR
     p_new_host IS NULL OR p_new_host = actor_id OR current_room.data->>'phase' = 'ended' OR
     NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(current_room.data->'players', '[]'::jsonb)) p
       WHERE p->>'id' = p_new_host AND COALESCE((p->>'isBot')::boolean, false) = false)
  THEN RETURN jsonb_build_object('error', 'Host transfer is not available'); END IF;
  IF current_room.revision IS DISTINCT FROM p_expected_revision THEN
    RETURN jsonb_build_object('error', 'The game changed. Refresh and try again.');
  END IF;
  transition := jsonb_build_object('from', actor_id, 'to', p_new_host, 'at', now());
  UPDATE public.rooms SET data = jsonb_set(
    jsonb_set(current_room.data, '{host}', to_jsonb(p_new_host), true),
    '{hostTransitions}', COALESCE(current_room.data->'hostTransitions', '[]'::jsonb) || jsonb_build_array(transition), true
  ), updated_at = now() WHERE id = p_room_id;
  DELETE FROM eights_private.host_assists WHERE room_id = p_room_id;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE FUNCTION public.eights_upsert_own_draft_combatant(p_id text, p_name text, p_bio text, p_owner_id text, p_owner_name text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor(); changed text;
BEGIN
  IF actor IS NULL OR actor IS DISTINCT FROM p_owner_id OR COALESCE(p_id,'') = '' OR COALESCE(trim(p_name),'') = '' THEN
    RAISE EXCEPTION 'Only the owner can save this combatant' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.combatants (id,name,bio,owner_id,owner_name,updated_at)
    VALUES (p_id,p_name,COALESCE(p_bio,''),actor,COALESCE(p_owner_name,''),now())
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, bio = EXCLUDED.bio,
      owner_name = EXCLUDED.owner_name, updated_at = now()
    WHERE public.combatants.owner_id = actor RETURNING id INTO changed;
  RETURN changed IS NOT NULL;
END;
$$;

CREATE FUNCTION public.get_tag_suggestions(prefix text, limit_n integer DEFAULT 10) RETURNS SETOF text
    LANGUAGE sql STABLE
    AS $$
  select distinct t
  from combatants, unnest(tags) as t
  where status = 'published'
    and (prefix = '' or t ilike prefix || '%')
  order by t
  limit limit_n;
$$;

CREATE FUNCTION public.increment_combatant_stats(p_id text, p_wins integer, p_losses integer, p_draws integer, p_heart integer, p_angry integer, p_cry integer) RETURNS void
    LANGUAGE sql
    AS $$
  update combatants set
    wins            = greatest(0, wins            + p_wins),
    losses          = greatest(0, losses          + p_losses),
    draws           = greatest(0, draws           + p_draws),
    reactions_heart = greatest(0, reactions_heart + p_heart),
    reactions_angry = greatest(0, reactions_angry + p_angry),
    reactions_cry   = greatest(0, reactions_cry   + p_cry),
    updated_at      = now()
  where id = p_id;
$$;

CREATE FUNCTION public.merge_tags(old_tag text, new_tag text) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF NOT public.eights_is_super_host() THEN
    RAISE EXCEPTION 'Super Host access required' USING ERRCODE = '42501';
  END IF;
  RETURN eights_private.merge_tags_raw(old_tag, new_tag);
END;
$$;

CREATE FUNCTION public.save_room(p_id text, p_data jsonb, p_expected_revision bigint DEFAULT NULL::bigint) RETURNS bigint
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  next_revision bigint;
BEGIN
  IF p_id IS NULL OR p_id = '' OR p_data IS NULL OR p_data->>'id' IS DISTINCT FROM p_id THEN
    RAISE EXCEPTION 'Invalid room data' USING ERRCODE = '22023';
  END IF;

  IF p_expected_revision IS NULL THEN
    INSERT INTO public.rooms (id, data, revision, updated_at)
    VALUES (p_id, jsonb_set(p_data, '{_revision}', '0'::jsonb, true), 0, now())
    ON CONFLICT (id) DO NOTHING
    RETURNING revision INTO next_revision;
  ELSE
    UPDATE public.rooms
    SET revision = revision + 1,
        data = jsonb_set(p_data, '{_revision}', to_jsonb(revision + 1), true),
        updated_at = now()
    WHERE id = p_id AND revision = p_expected_revision
    RETURNING revision INTO next_revision;
  END IF;

  IF next_revision IS NULL THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  RETURN next_revision;
END;
$$;

CREATE FUNCTION public.sync_arena_reaction_counts() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.arena_id = NEW.arena_id AND OLD.reaction = NEW.reaction THEN
    RETURN NULL;
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    UPDATE public.arenas SET
      likes = greatest(0, likes - CASE WHEN OLD.reaction = 'like' THEN 1 ELSE 0 END),
      dislikes = greatest(0, dislikes - CASE WHEN OLD.reaction = 'dislike' THEN 1 ELSE 0 END)
    WHERE id = OLD.arena_id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE public.arenas SET
      likes = likes + CASE WHEN NEW.reaction = 'like' THEN 1 ELSE 0 END,
      dislikes = dislikes + CASE WHEN NEW.reaction = 'dislike' THEN 1 ELSE 0 END
    WHERE id = NEW.arena_id;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TABLE eights_private.game_mvp_records (
    room_id text NOT NULL,
    award_id text NOT NULL,
    combatant_id text NOT NULL
);

CREATE TABLE eights_private.guest_recovery (
    token_hash text NOT NULL,
    room_id text NOT NULL,
    identity_id text NOT NULL,
    expires_at timestamp with time zone NOT NULL
);

CREATE TABLE eights_private.host_assists (
    room_id text NOT NULL,
    identity_id text NOT NULL,
    claimed_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE eights_private.host_watch (
    room_id text NOT NULL,
    since timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

CREATE TABLE eights_private.identities (
    id text NOT NULL,
    username text,
    pin_hash text,
    CONSTRAINT identities_check CHECK (((username IS NULL) = (pin_hash IS NULL)))
);

CREATE TABLE eights_private.login_attempts (
    username_key text NOT NULL,
    count integer NOT NULL,
    window_started timestamp with time zone NOT NULL
);

CREATE TABLE eights_private.room_presence (
    room_id text NOT NULL,
    identity_id text NOT NULL,
    last_seen timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE eights_private.sessions (
    token_hash text NOT NULL,
    identity_id text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    recovery_room_id text
);

CREATE TABLE public.arena_playlist_slots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    playlist_id uuid NOT NULL,
    arena_id text NOT NULL,
    "position" integer NOT NULL
);

CREATE TABLE public.arena_playlists (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    owner_id text NOT NULL,
    owner_name text NOT NULL,
    status text DEFAULT 'stashed'::text NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT arena_playlists_status_check CHECK ((status = ANY (ARRAY['stashed'::text, 'published'::text])))
);

CREATE TABLE public.arena_reactions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    arena_id text NOT NULL,
    user_id text NOT NULL,
    reaction text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT arena_reactions_reaction_check CHECK ((reaction = ANY (ARRAY['like'::text, 'dislike'::text])))
);

CREATE TABLE public.arenas (
    id text NOT NULL,
    name text NOT NULL,
    bio text DEFAULT ''::text NOT NULL,
    rules text DEFAULT ''::text NOT NULL,
    owner_id text NOT NULL,
    owner_name text NOT NULL,
    status text DEFAULT 'stashed'::text NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    root_id text,
    parent_id text,
    generation integer DEFAULT 0 NOT NULL,
    born_from jsonb,
    likes integer DEFAULT 0 NOT NULL,
    dislikes integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_played_at timestamp with time zone,
    pools text[] DEFAULT '{}'::text[] NOT NULL
);

CREATE TABLE public.combatant_groups (
    combatant_id text NOT NULL,
    group_id text NOT NULL,
    added_at timestamp with time zone DEFAULT now() NOT NULL,
    added_by text NOT NULL
);

CREATE TABLE public.combatants (
    id text NOT NULL,
    name text NOT NULL,
    bio text DEFAULT ''::text NOT NULL,
    bio_history jsonb DEFAULT '[]'::jsonb NOT NULL,
    owner_id text DEFAULT ''::text NOT NULL,
    owner_name text DEFAULT ''::text NOT NULL,
    wins integer DEFAULT 0 NOT NULL,
    losses integer DEFAULT 0 NOT NULL,
    draws integer DEFAULT 0 NOT NULL,
    reactions_heart integer DEFAULT 0 NOT NULL,
    reactions_angry integer DEFAULT 0 NOT NULL,
    reactions_cry integer DEFAULT 0 NOT NULL,
    source text DEFAULT 'game'::text NOT NULL,
    status text DEFAULT 'stashed'::text NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    mvp_record jsonb DEFAULT '[]'::jsonb NOT NULL,
    lineage jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    hall_of_fame boolean DEFAULT false NOT NULL,
    inducted_at timestamp with time zone,
    inducted_by text,
    induction_note text DEFAULT ''::text NOT NULL,
    removed_at timestamp with time zone,
    removed_by text
);

CREATE TABLE public.groups (
    id text NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    owner_id text NOT NULL,
    owner_name text NOT NULL,
    status text DEFAULT 'stashed'::text NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.leagues (
    id text NOT NULL,
    name text NOT NULL,
    owner_id text NOT NULL,
    owner_name text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    season_count integer NOT NULL,
    seasons_played integer DEFAULT 0 NOT NULL,
    efficient_trapper_min_threshold integer DEFAULT 3 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT leagues_status_check CHECK ((status = ANY (ARRAY['active'::text, 'ended'::text, 'cancelled'::text])))
);

CREATE TABLE public.room_invitations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    room_id text NOT NULL,
    invitee_id text NOT NULL,
    invitee_name text NOT NULL,
    invited_by text NOT NULL,
    invited_at timestamp with time zone DEFAULT now() NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    CONSTRAINT room_invitations_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'declined'::text])))
);

CREATE TABLE public.rooms (
    id text NOT NULL,
    data jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    tone jsonb,
    revision bigint DEFAULT 0 NOT NULL
);

CREATE TABLE public.seasons (
    id text NOT NULL,
    name text NOT NULL,
    league_id text,
    owner_id text NOT NULL,
    owner_name text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    series_count integer NOT NULL,
    series_played integer DEFAULT 0 NOT NULL,
    latest_evolutions_only boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    players jsonb DEFAULT '[]'::jsonb NOT NULL,
    votes jsonb,
    tone jsonb,
    CONSTRAINT seasons_status_check CHECK ((status = ANY (ARRAY['active'::text, 'ended'::text, 'cancelled'::text])))
);

CREATE TABLE public.users (
    id text NOT NULL,
    username text NOT NULL,
    needs_reset boolean DEFAULT false NOT NULL,
    favorite_combatant_id text,
    favorite_combatant_name text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_super_host boolean DEFAULT false NOT NULL
);

CREATE TABLE public.votes (
    id text NOT NULL,
    award_id text NOT NULL,
    voter_id text NOT NULL,
    voter_name text NOT NULL,
    nominee_id text NOT NULL,
    nominee_type text NOT NULL,
    nominee_name text NOT NULL,
    phase text NOT NULL,
    cast_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT votes_nominee_type_check CHECK ((nominee_type = ANY (ARRAY['combatant'::text, 'player'::text]))),
    CONSTRAINT votes_phase_check CHECK ((phase = ANY (ARRAY['nomination'::text, 'runoff'::text])))
);

ALTER TABLE ONLY eights_private.game_mvp_records
    ADD CONSTRAINT game_mvp_records_pkey PRIMARY KEY (room_id, award_id, combatant_id);

ALTER TABLE ONLY eights_private.guest_recovery
    ADD CONSTRAINT guest_recovery_pkey PRIMARY KEY (token_hash);

ALTER TABLE ONLY eights_private.guest_recovery
    ADD CONSTRAINT guest_recovery_room_id_identity_id_key UNIQUE (room_id, identity_id);

ALTER TABLE ONLY eights_private.host_assists
    ADD CONSTRAINT host_assists_pkey PRIMARY KEY (room_id);

ALTER TABLE ONLY eights_private.host_watch
    ADD CONSTRAINT host_watch_pkey PRIMARY KEY (room_id);

ALTER TABLE ONLY eights_private.identities
    ADD CONSTRAINT identities_pkey PRIMARY KEY (id);

ALTER TABLE ONLY eights_private.login_attempts
    ADD CONSTRAINT login_attempts_pkey PRIMARY KEY (username_key);

ALTER TABLE ONLY eights_private.room_presence
    ADD CONSTRAINT room_presence_pkey PRIMARY KEY (room_id, identity_id);

ALTER TABLE ONLY eights_private.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (token_hash);

ALTER TABLE ONLY public.arena_playlist_slots
    ADD CONSTRAINT arena_playlist_slots_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.arena_playlist_slots
    ADD CONSTRAINT arena_playlist_slots_playlist_id_position_key UNIQUE (playlist_id, "position");

ALTER TABLE ONLY public.arena_playlists
    ADD CONSTRAINT arena_playlists_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.arena_reactions
    ADD CONSTRAINT arena_reactions_arena_id_user_id_key UNIQUE (arena_id, user_id);

ALTER TABLE ONLY public.arena_reactions
    ADD CONSTRAINT arena_reactions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.arenas
    ADD CONSTRAINT arenas_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.awards
    ADD CONSTRAINT awards_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.combatant_groups
    ADD CONSTRAINT combatant_groups_pkey PRIMARY KEY (combatant_id, group_id);

ALTER TABLE ONLY public.combatants
    ADD CONSTRAINT combatants_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.groups
    ADD CONSTRAINT groups_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.leagues
    ADD CONSTRAINT leagues_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.room_invitations
    ADD CONSTRAINT room_invitations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.rooms
    ADD CONSTRAINT rooms_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.seasons
    ADD CONSTRAINT seasons_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.votes
    ADD CONSTRAINT votes_pkey PRIMARY KEY (id);

CREATE UNIQUE INDEX identities_username_lower_idx ON eights_private.identities USING btree (lower(username));

CREATE INDEX recovered_sessions_idx ON eights_private.sessions USING btree (recovery_room_id, identity_id) WHERE (recovery_room_id IS NOT NULL);

CREATE INDEX arena_playlist_slots_playlist_idx ON public.arena_playlist_slots USING btree (playlist_id);

CREATE INDEX arena_playlists_owner_idx ON public.arena_playlists USING btree (owner_id);

CREATE INDEX arena_playlists_status_idx ON public.arena_playlists USING btree (status) WHERE (status = 'published'::text);

CREATE INDEX arena_reactions_arena_idx ON public.arena_reactions USING btree (arena_id);

CREATE INDEX arenas_last_played_at_idx ON public.arenas USING btree (last_played_at DESC NULLS LAST) WHERE (status = 'published'::text);

CREATE INDEX arenas_lineage_root_idx ON public.arenas USING btree (root_id) WHERE (root_id IS NOT NULL);

CREATE INDEX arenas_owner_idx ON public.arenas USING btree (owner_id);

CREATE INDEX arenas_status_idx ON public.arenas USING btree (status) WHERE (status = 'published'::text);

CREATE UNIQUE INDEX automatic_recipient ON public.awards USING btree (layer, scope_id, type, recipient_id) WHERE (type = ANY (ARRAY['most_wins'::text, 'most_evolutions'::text, 'most_reactions'::text, 'undefeated'::text, 'shutout'::text]));

CREATE INDEX awards_pending_idx ON public.awards USING btree (scope_id) WHERE (recipient_id IS NULL);

CREATE INDEX awards_recipient_idx ON public.awards USING btree (recipient_id, recipient_type) WHERE (recipient_id IS NOT NULL);

CREATE INDEX awards_scope_idx ON public.awards USING btree (scope_id, scope_type);

CREATE INDEX combatant_groups_group_idx ON public.combatant_groups USING btree (group_id);

CREATE INDEX combatants_hof_idx ON public.combatants USING btree (hall_of_fame) WHERE (hall_of_fame = true);

CREATE INDEX combatants_lineage_root_idx ON public.combatants USING btree (((lineage ->> 'rootId'::text))) WHERE (lineage IS NOT NULL);

CREATE INDEX combatants_name_idx ON public.combatants USING btree (name);

CREATE INDEX combatants_owner_idx ON public.combatants USING btree (owner_id);

CREATE INDEX combatants_status_idx ON public.combatants USING btree (status) WHERE (status = 'published'::text);

CREATE INDEX combatants_wins_idx ON public.combatants USING btree (wins DESC);

CREATE INDEX groups_owner_idx ON public.groups USING btree (owner_id);

CREATE INDEX groups_status_idx ON public.groups USING btree (status) WHERE (status = 'published'::text);

CREATE INDEX leagues_owner_idx ON public.leagues USING btree (owner_id);

CREATE INDEX leagues_status_idx ON public.leagues USING btree (status) WHERE (status = 'active'::text);

CREATE UNIQUE INDEX one_primary_ballot ON public.awards USING btree (layer, scope_id, type) WHERE ((ballot_state IS NOT NULL) OR (result IS NOT NULL));

CREATE UNIQUE INDEX one_vote_per_phase ON public.votes USING btree (award_id, phase, voter_id);

CREATE INDEX room_invitations_invitee_idx ON public.room_invitations USING btree (invitee_id) WHERE (status = 'pending'::text);

CREATE INDEX room_invitations_room_idx ON public.room_invitations USING btree (room_id);

CREATE INDEX rooms_updated_at_idx ON public.rooms USING btree (updated_at DESC);

CREATE INDEX seasons_league_idx ON public.seasons USING btree (league_id) WHERE (league_id IS NOT NULL);

CREATE INDEX seasons_owner_idx ON public.seasons USING btree (owner_id);

CREATE INDEX seasons_status_idx ON public.seasons USING btree (status) WHERE (status = 'active'::text);

CREATE UNIQUE INDEX users_username_lower_idx ON public.users USING btree (lower(username));

CREATE INDEX votes_award_idx ON public.votes USING btree (award_id);

CREATE INDEX votes_voter_idx ON public.votes USING btree (voter_id);

CREATE TRIGGER arena_reaction_count_sync AFTER INSERT OR DELETE OR UPDATE ON public.arena_reactions FOR EACH ROW EXECUTE FUNCTION public.sync_arena_reaction_counts();

CREATE TRIGGER ballot_voters BEFORE INSERT ON public.awards FOR EACH ROW WHEN ((new.ballot_state IS NOT NULL)) EXECUTE FUNCTION eights_private.ballot_voters();

CREATE TRIGGER clear_undone_mvp BEFORE UPDATE ON public.rooms FOR EACH ROW WHEN ((old.data ? 'mvpVote'::text)) EXECUTE FUNCTION eights_private.clear_undone_mvp();

CREATE TRIGGER completed_room_awards AFTER UPDATE ON public.rooms FOR EACH ROW EXECUTE FUNCTION eights_private.completed_room_awards();

CREATE TRIGGER completed_season_awards AFTER UPDATE ON public.seasons FOR EACH ROW WHEN (((old.status <> 'ended'::text) AND (new.status = 'ended'::text))) EXECUTE FUNCTION eights_private.completed_season_awards();

CREATE TRIGGER eights_sync_round_stats AFTER UPDATE OF data ON public.rooms FOR EACH ROW EXECUTE FUNCTION eights_private.sync_room_round_stats();

CREATE TRIGGER groups_check_update BEFORE UPDATE ON public.groups FOR EACH ROW EXECUTE FUNCTION public.check_group_update();

CREATE TRIGGER guard_game_handoff BEFORE INSERT OR UPDATE ON public.rooms FOR EACH ROW EXECUTE FUNCTION eights_private.guard_game_handoff();

CREATE TRIGGER guard_room_ballots BEFORE UPDATE ON public.rooms FOR EACH ROW EXECUTE FUNCTION eights_private.guard_room_ballots();

CREATE TRIGGER guard_round_picks BEFORE UPDATE ON public.rooms FOR EACH ROW WHEN (((old.data ->> 'phase'::text) = ANY (ARRAY['vote'::text, 'voting'::text]))) EXECUTE FUNCTION eights_private.guard_round_picks();

CREATE TRIGGER link_ballot_voter AFTER UPDATE ON public.rooms FOR EACH ROW WHEN (((old.data -> 'players'::text) IS DISTINCT FROM (new.data -> 'players'::text))) EXECUTE FUNCTION eights_private.link_ballot_voter();

CREATE TRIGGER release_demoted_helper AFTER UPDATE OF is_super_host ON public.users FOR EACH ROW WHEN ((old.is_super_host AND (NOT new.is_super_host))) EXECUTE FUNCTION eights_private.release_demoted_helper();

CREATE TRIGGER rooms_bump_revision BEFORE UPDATE ON public.rooms FOR EACH ROW EXECUTE FUNCTION public.bump_room_revision();

CREATE TRIGGER season_ballots BEFORE INSERT OR UPDATE ON public.seasons FOR EACH ROW EXECUTE FUNCTION eights_private.season_ballots();

CREATE TRIGGER watch_room_host AFTER INSERT OR UPDATE ON public.rooms FOR EACH ROW EXECUTE FUNCTION eights_private.watch_room_host();

ALTER TABLE ONLY eights_private.guest_recovery
    ADD CONSTRAINT guest_recovery_identity_id_fkey FOREIGN KEY (identity_id) REFERENCES eights_private.identities(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.host_assists
    ADD CONSTRAINT host_assists_identity_id_fkey FOREIGN KEY (identity_id) REFERENCES eights_private.identities(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.host_assists
    ADD CONSTRAINT host_assists_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.host_watch
    ADD CONSTRAINT host_watch_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.room_presence
    ADD CONSTRAINT room_presence_identity_id_fkey FOREIGN KEY (identity_id) REFERENCES eights_private.identities(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.room_presence
    ADD CONSTRAINT room_presence_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.sessions
    ADD CONSTRAINT sessions_identity_id_fkey FOREIGN KEY (identity_id) REFERENCES eights_private.identities(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.arena_playlist_slots
    ADD CONSTRAINT arena_playlist_slots_playlist_id_fkey FOREIGN KEY (playlist_id) REFERENCES public.arena_playlists(id);

ALTER TABLE ONLY public.votes
    ADD CONSTRAINT votes_award_id_fkey FOREIGN KEY (award_id) REFERENCES public.awards(id);

ALTER TABLE public.arena_playlist_slots ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.arena_playlists ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.arena_reactions ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.arenas ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.awards ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.combatant_groups ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.combatants ENABLE ROW LEVEL SECURITY;

CREATE POLICY "creator inserts leagues" ON public.leagues FOR INSERT TO anon, authenticated WITH CHECK ((owner_id = public.eights_current_actor()));

CREATE POLICY "creator inserts seasons" ON public.seasons FOR INSERT TO anon, authenticated WITH CHECK ((owner_id = public.eights_current_actor()));

CREATE POLICY "creator updates leagues" ON public.leagues FOR UPDATE TO anon, authenticated USING ((owner_id = public.eights_current_actor())) WITH CHECK ((owner_id = public.eights_current_actor()));

CREATE POLICY "creator updates seasons" ON public.seasons FOR UPDATE TO anon, authenticated USING ((owner_id = public.eights_current_actor())) WITH CHECK ((owner_id = public.eights_current_actor()));

ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.leagues ENABLE ROW LEVEL SECURITY;

CREATE POLICY "own or resolved picks" ON public.votes FOR SELECT TO anon, authenticated USING (((voter_id = public.eights_current_actor()) OR (EXISTS ( SELECT 1
   FROM public.awards a
  WHERE ((a.id = votes.award_id) AND (a.result IS NOT NULL))))));

CREATE POLICY "owners and curators update groups" ON public.groups FOR UPDATE TO anon, authenticated USING (((owner_id = public.eights_current_actor()) OR ((status = 'published'::text) AND public.eights_is_super_host()))) WITH CHECK (((owner_id = public.eights_current_actor()) OR ((status = 'published'::text) AND public.eights_is_super_host())));

CREATE POLICY "owners delete memberships" ON public.combatant_groups FOR DELETE TO anon, authenticated USING (public.eights_can_edit_membership(group_id, combatant_id));

CREATE POLICY "owners delete playlist slots" ON public.arena_playlist_slots FOR DELETE TO anon, authenticated USING (public.eights_owns_playlist(playlist_id));

CREATE POLICY "owners delete stashed arenas" ON public.arenas FOR DELETE TO anon, authenticated USING (((owner_id = public.eights_current_actor()) AND (status = 'stashed'::text)));

CREATE POLICY "owners delete stashed groups" ON public.groups FOR DELETE TO anon, authenticated USING (((owner_id = public.eights_current_actor()) AND (status = 'stashed'::text)));

CREATE POLICY "owners delete stashed playlists" ON public.arena_playlists FOR DELETE TO anon, authenticated USING (((owner_id = public.eights_current_actor()) AND (status = 'stashed'::text)));

CREATE POLICY "owners insert arenas" ON public.arenas FOR INSERT TO anon, authenticated WITH CHECK ((owner_id = public.eights_current_actor()));

CREATE POLICY "owners insert combatants" ON public.combatants FOR INSERT TO anon, authenticated WITH CHECK ((owner_id = public.eights_current_actor()));

CREATE POLICY "owners insert groups" ON public.groups FOR INSERT TO anon, authenticated WITH CHECK ((owner_id = public.eights_current_actor()));

CREATE POLICY "owners insert memberships" ON public.combatant_groups FOR INSERT TO anon, authenticated WITH CHECK (((added_by = public.eights_current_actor()) AND public.eights_can_edit_membership(group_id, combatant_id)));

CREATE POLICY "owners insert playlist slots" ON public.arena_playlist_slots FOR INSERT TO anon, authenticated WITH CHECK (public.eights_owns_playlist(playlist_id));

CREATE POLICY "owners insert playlists" ON public.arena_playlists FOR INSERT TO anon, authenticated WITH CHECK ((owner_id = public.eights_current_actor()));

CREATE POLICY "owners update arenas" ON public.arenas FOR UPDATE TO anon, authenticated USING ((owner_id = public.eights_current_actor())) WITH CHECK ((owner_id = public.eights_current_actor()));

CREATE POLICY "owners update combatants" ON public.combatants FOR UPDATE TO anon, authenticated USING ((owner_id = public.eights_current_actor())) WITH CHECK ((owner_id = public.eights_current_actor()));

CREATE POLICY "owners update memberships" ON public.combatant_groups FOR UPDATE TO anon, authenticated USING (public.eights_can_edit_membership(group_id, combatant_id)) WITH CHECK (((added_by = public.eights_current_actor()) AND public.eights_can_edit_membership(group_id, combatant_id)));

CREATE POLICY "owners update playlist slots" ON public.arena_playlist_slots FOR UPDATE TO anon, authenticated USING (public.eights_owns_playlist(playlist_id)) WITH CHECK (public.eights_owns_playlist(playlist_id));

CREATE POLICY "owners update playlists" ON public.arena_playlists FOR UPDATE TO anon, authenticated USING ((owner_id = public.eights_current_actor())) WITH CHECK ((owner_id = public.eights_current_actor()));

CREATE POLICY "players delete their reactions" ON public.arena_reactions FOR DELETE TO anon, authenticated USING ((user_id = public.eights_current_actor()));

CREATE POLICY "players insert their reactions" ON public.arena_reactions FOR INSERT TO anon, authenticated WITH CHECK ((user_id = public.eights_current_actor()));

CREATE POLICY "players update their profile" ON public.users FOR UPDATE TO anon, authenticated USING ((id = public.eights_current_actor())) WITH CHECK ((id = public.eights_current_actor()));

CREATE POLICY "players update their reactions" ON public.arena_reactions FOR UPDATE TO anon, authenticated USING ((user_id = public.eights_current_actor())) WITH CHECK ((user_id = public.eights_current_actor()));

CREATE POLICY "public delete room_invitations" ON public.room_invitations FOR DELETE USING (true);

CREATE POLICY "public insert room_invitations" ON public.room_invitations FOR INSERT WITH CHECK (true);

CREATE POLICY "public read" ON public.rooms FOR SELECT USING (true);

CREATE POLICY "public read arena_playlist_slots" ON public.arena_playlist_slots FOR SELECT USING (true);

CREATE POLICY "public read arena_playlists" ON public.arena_playlists FOR SELECT USING (true);

CREATE POLICY "public read arena_reactions" ON public.arena_reactions FOR SELECT USING (true);

CREATE POLICY "public read arenas" ON public.arenas FOR SELECT USING (true);

CREATE POLICY "public read awards" ON public.awards FOR SELECT USING (true);

CREATE POLICY "public read combatant_groups" ON public.combatant_groups FOR SELECT USING (true);

CREATE POLICY "public read combatants" ON public.combatants FOR SELECT USING (true);

CREATE POLICY "public read groups" ON public.groups FOR SELECT USING (true);

CREATE POLICY "public read leagues" ON public.leagues FOR SELECT USING (true);

CREATE POLICY "public read room_invitations" ON public.room_invitations FOR SELECT USING (true);

CREATE POLICY "public read seasons" ON public.seasons FOR SELECT USING (true);

CREATE POLICY "public read users" ON public.users FOR SELECT USING (true);

CREATE POLICY "public update room_invitations" ON public.room_invitations FOR UPDATE USING (true);

ALTER TABLE public.room_invitations ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.seasons ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.votes ENABLE ROW LEVEL SECURITY;

-- Override Supabase's automatic table grants only for Eights objects.
REVOKE ALL ON TABLE
  public.awards,
  public.arena_playlist_slots,
  public.arena_playlists,
  public.arena_reactions,
  public.arenas,
  public.combatant_groups,
  public.combatants,
  public.groups,
  public.leagues,
  public.room_invitations,
  public.rooms,
  public.seasons,
  public.users,
  public.votes
FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE
  public.awards,
  public.arena_playlist_slots,
  public.arena_playlists,
  public.arena_reactions,
  public.arenas,
  public.combatant_groups,
  public.combatants,
  public.groups,
  public.leagues,
  public.room_invitations,
  public.rooms,
  public.seasons,
  public.users,
  public.votes
TO service_role;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT EXECUTE ON FUNCTION public.get_tag_suggestions(text,integer), public.merge_tags(text,text) TO anon, authenticated;

GRANT USAGE ON SCHEMA public TO anon;
GRANT USAGE ON SCHEMA public TO authenticated;

REVOKE ALL ON FUNCTION eights_private.apply_round_stats(p_round jsonb, p_direction integer) FROM PUBLIC;

REVOKE ALL ON FUNCTION eights_private.assistant_result_allowed(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC;

REVOKE ALL ON FUNCTION eights_private.assistant_room_change_allowed(p_old jsonb, p_new jsonb) FROM PUBLIC;

REVOKE ALL ON FUNCTION eights_private.current_assistant(p_room_id text, p_actor text, p_host_id text) FROM PUBLIC;

REVOKE ALL ON FUNCTION eights_private.delegated_decline_allowed(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC;

REVOKE ALL ON FUNCTION eights_private.delegated_evolution_allowed(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC;

REVOKE ALL ON FUNCTION eights_private.delegated_merge_allowed(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC;

REVOKE ALL ON FUNCTION eights_private.delegated_variant_exists(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC;

REVOKE ALL ON FUNCTION eights_private.merge_tags_raw(old_tag text, new_tag text) FROM PUBLIC;

REVOKE ALL ON FUNCTION eights_private.new_session(p_identity_id text) FROM PUBLIC;

REVOKE ALL ON FUNCTION eights_private.player_combatant_edit_allowed(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC;

REVOKE ALL ON FUNCTION eights_private.player_room_change_allowed(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC;

REVOKE ALL ON FUNCTION eights_private.replace_room_identity(p_value jsonb, p_old text, p_new text, p_context text) FROM PUBLIC;

REVOKE ALL ON FUNCTION eights_private.room_join_allowed(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC;

REVOKE ALL ON FUNCTION eights_private.session_identity(p_token text) FROM PUBLIC;

REVOKE ALL ON FUNCTION eights_private.sync_room_round_stats() FROM PUBLIC;

REVOKE ALL ON FUNCTION public.eights_admin_link_guest(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_admin_link_guest(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.eights_admin_link_guest_v1(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.eights_admin_merge_tags(p_old text, p_new text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_admin_merge_tags(p_old text, p_new text) TO service_role;

REVOKE ALL ON FUNCTION public.eights_admin_reset_pin(p_username text, p_pin text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_admin_reset_pin(p_username text, p_pin text) TO service_role;

REVOKE ALL ON FUNCTION public.eights_can_edit_membership(p_group_id text, p_combatant_id text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_can_edit_membership(p_group_id text, p_combatant_id text) TO anon;
GRANT ALL ON FUNCTION public.eights_can_edit_membership(p_group_id text, p_combatant_id text) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_claim_host_assistance(p_room_id text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_claim_host_assistance(p_room_id text) TO anon;
GRANT ALL ON FUNCTION public.eights_claim_host_assistance(p_room_id text) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_continue_series(p_previous_id text, p_expected_revision bigint, p_new_room jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_continue_series(p_previous_id text, p_expected_revision bigint, p_new_room jsonb) TO anon;
GRANT ALL ON FUNCTION public.eights_continue_series(p_previous_id text, p_expected_revision bigint, p_new_room jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_current_actor() FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_current_actor() TO anon;
GRANT ALL ON FUNCTION public.eights_current_actor() TO authenticated;

REVOKE ALL ON FUNCTION public.eights_delete_stashed_combatant(p_id text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_delete_stashed_combatant(p_id text) TO anon;
GRANT ALL ON FUNCTION public.eights_delete_stashed_combatant(p_id text) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_delete_stashed_group(p_id text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_delete_stashed_group(p_id text) TO anon;
GRANT ALL ON FUNCTION public.eights_delete_stashed_group(p_id text) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_delete_stashed_playlist(p_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_delete_stashed_playlist(p_id uuid) TO anon;
GRANT ALL ON FUNCTION public.eights_delete_stashed_playlist(p_id uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_end_series_draft(p_room_id text, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_end_series_draft(p_room_id text, p_expected_revision bigint) TO anon;
GRANT ALL ON FUNCTION public.eights_end_series_draft(p_room_id text, p_expected_revision bigint) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_guest_session() FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_guest_session() TO anon;
GRANT ALL ON FUNCTION public.eights_guest_session() TO authenticated;

REVOKE ALL ON FUNCTION public.eights_is_super_host() FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_is_super_host() TO anon;
GRANT ALL ON FUNCTION public.eights_is_super_host() TO authenticated;

REVOKE ALL ON FUNCTION public.eights_issue_guest_recovery(p_token text, p_room_id text, p_guest_id text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_issue_guest_recovery(p_token text, p_room_id text, p_guest_id text) TO anon;
GRANT ALL ON FUNCTION public.eights_issue_guest_recovery(p_token text, p_room_id text, p_guest_id text) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_link_room_identity(p_room_id text, p_guest_token text, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_link_room_identity(p_room_id text, p_guest_token text, p_expected_revision bigint) TO anon;
GRANT ALL ON FUNCTION public.eights_link_room_identity(p_room_id text, p_guest_token text, p_expected_revision bigint) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_login(p_username text, p_pin text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_login(p_username text, p_pin text) TO anon;
GRANT ALL ON FUNCTION public.eights_login(p_username text, p_pin text) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_open_room_ballot(p_room_id text, p_revision bigint, p_kind text, p_pool text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_open_room_ballot(p_room_id text, p_revision bigint, p_kind text, p_pool text) TO anon;
GRANT ALL ON FUNCTION public.eights_open_room_ballot(p_room_id text, p_revision bigint, p_kind text, p_pool text) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_owns_playlist(p_playlist_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_owns_playlist(p_playlist_id uuid) TO anon;
GRANT ALL ON FUNCTION public.eights_owns_playlist(p_playlist_id uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_pick_round(p_room_id text, p_round_id text, p_fighter_id text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_pick_round(p_room_id text, p_round_id text, p_fighter_id text) TO anon;
GRANT ALL ON FUNCTION public.eights_pick_round(p_room_id text, p_round_id text, p_fighter_id text) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_publish_game_arenas(p_room_id text, p_ids text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_publish_game_arenas(p_room_id text, p_ids text[]) TO anon;
GRANT ALL ON FUNCTION public.eights_publish_game_arenas(p_room_id text, p_ids text[]) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_publish_game_combatants(p_room_id text, p_ids text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_publish_game_combatants(p_room_id text, p_ids text[]) TO anon;
GRANT ALL ON FUNCTION public.eights_publish_game_combatants(p_room_id text, p_ids text[]) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_redeem_guest_recovery(p_room_id text, p_recovery_token text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_redeem_guest_recovery(p_room_id text, p_recovery_token text) TO anon;
GRANT ALL ON FUNCTION public.eights_redeem_guest_recovery(p_room_id text, p_recovery_token text) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_register(p_token text, p_username text, p_pin text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_register(p_token text, p_username text, p_pin text) TO anon;
GRANT ALL ON FUNCTION public.eights_register(p_token text, p_username text, p_pin text) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_remove_draft_player(p_room_id text, p_player_id text, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_remove_draft_player(p_room_id text, p_player_id text, p_expected_revision bigint) TO anon;
GRANT ALL ON FUNCTION public.eights_remove_draft_player(p_room_id text, p_player_id text, p_expected_revision bigint) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_replace_combatant_groups(p_combatant_id text, p_group_ids text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_replace_combatant_groups(p_combatant_id text, p_group_ids text[]) TO anon;
GRANT ALL ON FUNCTION public.eights_replace_combatant_groups(p_combatant_id text, p_group_ids text[]) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_replace_group_combatants(p_group_id text, p_combatant_ids text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_replace_group_combatants(p_group_id text, p_combatant_ids text[]) TO anon;
GRANT ALL ON FUNCTION public.eights_replace_group_combatants(p_group_id text, p_combatant_ids text[]) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_replace_playlist_slots(p_playlist_id uuid, p_arena_ids text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_replace_playlist_slots(p_playlist_id uuid, p_arena_ids text[]) TO anon;
GRANT ALL ON FUNCTION public.eights_replace_playlist_slots(p_playlist_id uuid, p_arena_ids text[]) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_revoke_guest_recovery(p_token text, p_room_id text, p_guest_id text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_revoke_guest_recovery(p_token text, p_room_id text, p_guest_id text) TO anon;
GRANT ALL ON FUNCTION public.eights_revoke_guest_recovery(p_token text, p_room_id text, p_guest_id text) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_revoke_session(p_token text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_revoke_session(p_token text) TO anon;
GRANT ALL ON FUNCTION public.eights_revoke_session(p_token text) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_room_heartbeat(p_room_id text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_room_heartbeat(p_room_id text) TO anon;
GRANT ALL ON FUNCTION public.eights_room_heartbeat(p_room_id text) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_save_arena_variant(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_save_arena_variant(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) TO anon;
GRANT ALL ON FUNCTION public.eights_save_arena_variant(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_save_room_authorized(p_id text, p_data jsonb, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_save_room_authorized(p_id text, p_data jsonb, p_expected_revision bigint) TO anon;
GRANT ALL ON FUNCTION public.eights_save_room_authorized(p_id text, p_data jsonb, p_expected_revision bigint) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_save_room_authorized_v1(p_id text, p_data jsonb, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.eights_save_room_authorized_v2(p_id text, p_data jsonb, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.eights_save_room_authorized_v3(p_id text, p_data jsonb, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.eights_save_room_authorized_v4(p_id text, p_data jsonb, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.eights_save_room_variant(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_save_room_variant(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) TO anon;
GRANT ALL ON FUNCTION public.eights_save_room_variant(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_save_room_variant_v1(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.eights_save_workshop_combatant(p_id text, p_name text, p_bio text, p_tags text[], p_group_ids text[], p_create boolean, p_status text, p_bio_history jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_save_workshop_combatant(p_id text, p_name text, p_bio text, p_tags text[], p_group_ids text[], p_create boolean, p_status text, p_bio_history jsonb) TO anon;
GRANT ALL ON FUNCTION public.eights_save_workshop_combatant(p_id text, p_name text, p_bio text, p_tags text[], p_group_ids text[], p_create boolean, p_status text, p_bio_history jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_session(p_token text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_session(p_token text) TO anon;
GRANT ALL ON FUNCTION public.eights_session(p_token text) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_spectator_host_status(p_room_id text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_spectator_host_status(p_room_id text) TO anon;
GRANT ALL ON FUNCTION public.eights_spectator_host_status(p_room_id text) TO authenticated;

GRANT SELECT ON TABLE public.awards TO anon;
GRANT SELECT ON TABLE public.awards TO authenticated;

REVOKE ALL ON FUNCTION public.eights_submit_ballot(p_award_id text, p_phase text, p_nominee_id text, p_close boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_submit_ballot(p_award_id text, p_phase text, p_nominee_id text, p_close boolean) TO anon;
GRANT ALL ON FUNCTION public.eights_submit_ballot(p_award_id text, p_phase text, p_nominee_id text, p_close boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_superhost_arena_metadata(p_id text, p_tags text[], p_pools text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_superhost_arena_metadata(p_id text, p_tags text[], p_pools text[]) TO anon;
GRANT ALL ON FUNCTION public.eights_superhost_arena_metadata(p_id text, p_tags text[], p_pools text[]) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_superhost_combatant_action(p_id text, p_action text, p_tags text[], p_note text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_superhost_combatant_action(p_id text, p_action text, p_tags text[], p_note text) TO anon;
GRANT ALL ON FUNCTION public.eights_superhost_combatant_action(p_id text, p_action text, p_tags text[], p_note text) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_transfer_game_host(p_room_id text, p_new_host text, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_transfer_game_host(p_room_id text, p_new_host text, p_expected_revision bigint) TO anon;
GRANT ALL ON FUNCTION public.eights_transfer_game_host(p_room_id text, p_new_host text, p_expected_revision bigint) TO authenticated;

REVOKE ALL ON FUNCTION public.eights_upsert_own_draft_combatant(p_id text, p_name text, p_bio text, p_owner_id text, p_owner_name text) FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON FUNCTION public.eights_upsert_own_draft_combatant(p_id text, p_name text, p_bio text, p_owner_id text, p_owner_name text) TO anon;
GRANT ALL ON FUNCTION public.eights_upsert_own_draft_combatant(p_id text, p_name text, p_bio text, p_owner_id text, p_owner_name text) TO authenticated;

REVOKE ALL ON FUNCTION public.increment_combatant_stats(p_id text, p_wins integer, p_losses integer, p_draws integer, p_heart integer, p_angry integer, p_cry integer) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.save_room(p_id text, p_data jsonb, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.arena_playlist_slots TO anon;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.arena_playlist_slots TO authenticated;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.arena_playlists TO anon;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.arena_playlists TO authenticated;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.arena_reactions TO anon;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.arena_reactions TO authenticated;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.arenas TO anon;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.arenas TO authenticated;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.combatant_groups TO anon;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.combatant_groups TO authenticated;

GRANT SELECT ON TABLE public.combatants TO anon;
GRANT SELECT ON TABLE public.combatants TO authenticated;

GRANT INSERT(id) ON TABLE public.combatants TO anon;
GRANT INSERT(id) ON TABLE public.combatants TO authenticated;

GRANT INSERT(name),UPDATE(name) ON TABLE public.combatants TO anon;
GRANT INSERT(name),UPDATE(name) ON TABLE public.combatants TO authenticated;

GRANT INSERT(bio),UPDATE(bio) ON TABLE public.combatants TO anon;
GRANT INSERT(bio),UPDATE(bio) ON TABLE public.combatants TO authenticated;

GRANT UPDATE(bio_history) ON TABLE public.combatants TO anon;
GRANT UPDATE(bio_history) ON TABLE public.combatants TO authenticated;

GRANT INSERT(owner_id) ON TABLE public.combatants TO anon;
GRANT INSERT(owner_id) ON TABLE public.combatants TO authenticated;

GRANT INSERT(owner_name) ON TABLE public.combatants TO anon;
GRANT INSERT(owner_name) ON TABLE public.combatants TO authenticated;

GRANT INSERT(source),UPDATE(source) ON TABLE public.combatants TO anon;
GRANT INSERT(source),UPDATE(source) ON TABLE public.combatants TO authenticated;

GRANT INSERT(status),UPDATE(status) ON TABLE public.combatants TO anon;
GRANT INSERT(status),UPDATE(status) ON TABLE public.combatants TO authenticated;

GRANT INSERT(tags),UPDATE(tags) ON TABLE public.combatants TO anon;
GRANT INSERT(tags),UPDATE(tags) ON TABLE public.combatants TO authenticated;

GRANT INSERT(updated_at),UPDATE(updated_at) ON TABLE public.combatants TO anon;
GRANT INSERT(updated_at),UPDATE(updated_at) ON TABLE public.combatants TO authenticated;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.groups TO anon;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.groups TO authenticated;

GRANT SELECT,INSERT,UPDATE ON TABLE public.leagues TO anon;
GRANT SELECT,INSERT,UPDATE ON TABLE public.leagues TO authenticated;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.room_invitations TO anon;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.room_invitations TO authenticated;

GRANT SELECT ON TABLE public.rooms TO anon;
GRANT SELECT ON TABLE public.rooms TO authenticated;

GRANT SELECT,INSERT,UPDATE ON TABLE public.seasons TO anon;
GRANT SELECT,INSERT,UPDATE ON TABLE public.seasons TO authenticated;

GRANT SELECT ON TABLE public.users TO anon;
GRANT SELECT ON TABLE public.users TO authenticated;

GRANT UPDATE(favorite_combatant_id) ON TABLE public.users TO anon;
GRANT UPDATE(favorite_combatant_id) ON TABLE public.users TO authenticated;

GRANT UPDATE(favorite_combatant_name) ON TABLE public.users TO anon;
GRANT UPDATE(favorite_combatant_name) ON TABLE public.users TO authenticated;

GRANT UPDATE(updated_at) ON TABLE public.users TO anon;
GRANT UPDATE(updated_at) ON TABLE public.users TO authenticated;

GRANT SELECT ON TABLE public.votes TO anon;
GRANT SELECT ON TABLE public.votes TO authenticated;

ALTER PUBLICATION supabase_realtime ADD TABLE public.rooms, public.awards, public.votes;
