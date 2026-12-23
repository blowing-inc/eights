-- Eights MVP baseline, PostgreSQL 17. Apply once to an empty Supabase project.
-- Consolidates the 21 pre-MVP migrations into a single baseline.
-- Functions reference later definitions. Validate behavior with test:schema and test:stack.
SET LOCAL check_function_bodies = false;
SET LOCAL search_path = '';
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE SCHEMA eights_private;

CREATE SCHEMA IF NOT EXISTS public;

CREATE FUNCTION eights_private.apply_change(p_room text, p_actor text, p_round text, change jsonb) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare rd eights_private.bracket_rounds%rowtype; settled text;
begin
  select * into rd from eights_private.bracket_rounds where room_id = p_room and id = p_round;
  if rd.id is null or jsonb_typeof(change) is distinct from 'object' then perform eights_private.fail('invalid', 'That round could not be found.'); end if;
  if jsonb_typeof(change->'rename') = 'object' then
    perform eights_private.reword(p_room, 'combatant', change#>>'{rename,combatantId}', (change->'rename') - 'bio');
    if change->'rename' ? 'bio' then
      perform eights_private.fix_bio(p_room, change#>>'{rename,combatantId}', rd.bios->>(change#>>'{rename,combatantId}'), eights_private.clean_work(change->'rename')->>'bio');
    end if;
    return true;
  elsif jsonb_typeof(change->'arena') = 'object' then
    perform eights_private.reword(p_room, 'arena', rd.arena_id, change->'arena');
    return true;
  end if;
  select state into settled from eights_private.bracket_trace(p_room) where round_id = p_round;
  if settled <> 'resolved' then perform eights_private.fail('stale_round', 'Only a settled round can be corrected.'); end if;
  if change ? 'arenaEvolution' then
    if rd.arena_evolution is null then perform eights_private.fail('invalid', 'A correction cannot add an arena evolution.'); end if;
    update eights_private.bracket_rounds r set arena_evolution = null, superseded = superseded || jsonb_build_array(
        (to_jsonb(r) - 'superseded') || jsonb_build_object('supersededAt', eights_private.now_ms(), 'chat', '[]'::jsonb, 'reactions', '{}'::jsonb,
          'picks', '{}'::jsonb, 'prior_votes', '[]'::jsonb)) where id = p_round;
    if jsonb_typeof(change->'arenaEvolution') = 'object' then perform eights_private.evolve_arena(p_room, p_round, change->'arenaEvolution',
      -- Fixing someone's words does not make the host their writer.
      coalesce(rd.arena_evolution->>'authorId', p_actor)); end if;
    return false;
  end if;
  if change ? 'evolution' and not change ? 'winnerId' then
    if rd.outcome->>'type' <> 'win' then perform eights_private.fail('invalid', 'Only a winner can evolve.'); end if;
    change := change || jsonb_build_object('winnerId', rd.outcome->'winnerId');
  end if;
  -- Same two combatants, so what the table said and picked still describes this matchup.
  perform eights_private.archive_round(p_round, array['talk','picks']);
  perform eights_private.record_result(p_room, p_round, change, p_actor, false, true);
  update eights_private.bracket_rounds set resolved_at = rd.resolved_at where id = p_round;
  return false;
end;
$$;

CREATE FUNCTION eights_private.apply_round_stats(p_round jsonb, p_direction integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE fighter_id text; result text; heart integer; angry integer; cry integer;
BEGIN
  IF p_round#>>'{winner,id}' IS NULL
     AND p_round->'draw' IS DISTINCT FROM 'true'::jsonb
     AND jsonb_typeof(p_round->'draw') IS DISTINCT FROM 'object'
     AND jsonb_typeof(p_round->'merge') IS DISTINCT FROM 'object' THEN RETURN; END IF;
  FOR fighter_id IN
    SELECT DISTINCT value->>'id'
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_round->'combatants') = 'array' THEN p_round->'combatants' ELSE '[]'::jsonb END)
    WHERE jsonb_typeof(value) = 'object' AND value->>'id' IS NOT NULL
    ORDER BY 1
  LOOP
    result := eights_private.round_result(p_round, fighter_id);
    IF result IS NULL THEN CONTINUE; END IF;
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

CREATE FUNCTION eights_private.archive_round(p_id text, p_keep text[] DEFAULT '{}'::text[]) RETURNS void
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  update eights_private.bracket_rounds r set
    superseded = superseded || jsonb_build_array((to_jsonb(r) - 'superseded') || jsonb_build_object('supersededAt', eights_private.now_ms())
      || case when 'talk' = any (p_keep) then '{"chat":[],"reactions":{}}'::jsonb else '{}' end
      || case when 'picks' = any (p_keep) then '{"picks":{},"prior_votes":[]}'::jsonb else '{}' end),
    chat = case when 'talk' = any (p_keep) then chat else '[]' end,
    reactions = case when 'talk' = any (p_keep) then reactions else '{}' end,
    picks = case when 'picks' = any (p_keep) then picks else '{}' end,
    prior_votes = case when 'picks' = any (p_keep) then prior_votes else '[]' end,
    pending = pending - 'evolution' - 'merge', outcome = null, advance_id = null, resolved_at = null, is_revision = false
  where id = p_id
$$;

CREATE FUNCTION eights_private.as_told(p_combatant jsonb, p_bios jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select case when p_bios ? (p_combatant->>'id') then p_combatant || jsonb_build_object('bio', p_bios->(p_combatant->>'id')) else p_combatant end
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
       new_round->'picks'->>p_actor IS DISTINCT FROM winner_id OR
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
  with valid as (
    select g from jsonb_array_elements(games) g where g->>'phase' = 'ended'
      and not coalesce((g->>'devMode')::boolean,false) and not coalesce((g->>'endedEarly')::boolean,false)
  ), players as (
    select p->>'id' id, max(p->>'name') name from valid,jsonb_array_elements(g->'players') p
    where not coalesce((p->>'isBot')::boolean,false) and p->>'id' is not null group by 1
  ), rounds as (
    select rd from valid,jsonb_array_elements(g->'rounds') rd
    where rd->>'winner' is not null or rd->>'draw' is not null or jsonb_typeof(rd->'merge') = 'object'
  ), results as (
    select c->>'ownerId' owner, eights_private.round_result(rd, c->>'id') result
    from rounds,jsonb_array_elements(rd->'combatants') c
  ), scores as (
    select id,name,
      (select count(*) from results where owner = id and result = 'win') wins,
      (select count(*) from rounds where rd#>>'{winner,ownerId}' = id and rd->>'evolution' is not null) evolutions,
      exists (select from results where owner = id and result = 'loss') lost
    from players
  ), reactions as (
    select reaction.key id,count(*) n from rounds,jsonb_each(rd->'playerReactions') pr,
      jsonb_each_text(pr.value) reaction
    where target_layer = 'game' and reaction.value in ('heart','angry','cry') group by 1
  ), fighters as (
    select c->>'id' id,max(c->>'name') name from valid,jsonb_each(g->'combatants') roster,
      jsonb_array_elements(roster.value) c
    where target_layer = 'game' and not coalesce((c->>'isBot')::boolean,false) group by 1
  ), ranked as (
    select 'most_wins' kind,id,name,wins points from scores where wins > 0
    union all select 'most_evolutions',id,name,evolutions from scores where target_layer <> 'game' and evolutions > 0
    union all select 'most_reactions',id,name,n from reactions join fighters using(id) where exists (select from players)
  ), leaders as (
    select *,max(points) over (partition by kind) best from ranked
  ), awarded as (
    select kind,id,name,points,count(*) over (partition by kind) > 1 shared from leaders where points = best
    union all select 'undefeated',id,name,null,false from scores where target_layer = 'game' and wins > 0 and not lost
    union all select 'shutout',id,name,null,false from scores where target_layer = 'game' and wins = 0 and lost
  )
  insert into public.awards(id,type,layer,scope_id,scope_type,recipient_type,recipient_id,recipient_name,value,co_award,awarded_at)
    select gen_random_uuid()::text,kind,target_layer,scope,target_layer,
      case when kind = 'most_reactions' then 'combatant' else 'player' end,id,name,points,shared,now()
    from awarded on conflict do nothing
$$;

CREATE FUNCTION eights_private.ballot_nominees(p_room text, p_type text) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  with played as (
    select r.* from eights_private.bracket_trace(p_room) t join eights_private.bracket_rounds r on r.id = t.round_id where t.state = 'resolved'
  ), choices as (
    select f.id, f.snapshot->>'name' name, 'combatant' kind, '' detail from eights_private.bracket_forms f
      where p_type = 'memorable_combatant' and f.room_id = p_room and f.kind = 'combatant'
        and f.id in (select unnest(entrants) from played union select advance_id from played)
    union all
    select p.id, 'Round ' || p.number || ': ' || (select string_agg(f.snapshot->>'name', ' vs. ' order by array_position(p.entrants, f.id))
        from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant' and f.id = any (p.entrants)), 'round',
      array_to_string(p.entrants, ',') || ':' || (p.outcome->>'type') || ':' || coalesce(p.outcome->>'winnerId', '') || ':' || coalesce(p.advance_id, '') || ':' || p.arena_id
      from played p where p_type = 'memorable_round'
    union all
    select f.id, f.snapshot->>'name', 'arena', '' from eights_private.bracket_forms f
      where p_type = 'favorite_arena' and f.room_id = p_room and f.kind = 'arena' and f.id in (select arena_id from played)
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'type', kind, 'detail', detail) order by name, id), '[]') from choices
$$;

CREATE FUNCTION eights_private.ballot_subject(p_room text, p_type text) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select md5(coalesce(string_agg((n->>'id') || '=' || (n->>'detail'), ';' order by n->>'id'), '')) from jsonb_array_elements(eights_private.ballot_nominees(p_room, p_type)) n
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
      AND p->>'id' IS NOT NULL AND NOT COALESCE((p->>'isBot')::boolean,false) AND NOT COALESCE((p->>'left')::boolean,false);
  NEW.ballot_state := NEW.ballot_state || jsonb_build_object('voters',COALESCE(voters,'{}'::jsonb));
  RETURN NEW;
END;
$$;

CREATE FUNCTION eights_private.bot_picks(p_room text, p_entrants text[]) RETURNS jsonb
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  select coalesce(jsonb_object_agg(id, p_entrants[1 + floor(random() * cardinality(p_entrants))::integer]), '{}')
  from eights_private.bracket_voters(p_room) where is_bot
$$;

CREATE FUNCTION eights_private.bracket_act(p_room_id text, p_action text, p_payload jsonb, p_request_id uuid, p_expected_revision bigint) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  actor text := public.eights_current_actor(); room public.rooms%rowtype; b eights_private.brackets%rowtype;
  is_host boolean; can_host boolean; earlier text; p jsonb := coalesce(p_payload, '{}');
  host_only text[] := array['start_draft','remove_player','approve_slot','approve_all','veto_slot','block_slot','begin_opening','advance_opening',
    'skip_opening','undo_last','apply_correction','revise_round','clear_flag','publish','end_early','reopen'];
  hosting text[] := array['start_round','advance','call_vote','resolve','request_evolution','request_merge','request_arena_evolution','take_back','open_award'];
  writing text[] := array['write_evolution','write_merge','write_arena_evolution','decline_writing'];
  playing text[] := array['save_work','submit_slot','reopen_slot','pass_off','take_on','leave_draft','pick','chat','edit_bio'];
  -- Decisions that would mean something else if the bracket had moved on.
  guarded text[] := array['begin_opening','advance_opening','skip_opening','start_round','advance','resolve','undo_last','apply_correction',
    'revise_round','publish','end_early','reopen','open_award','clear_flag'];
  phases text[];
begin
  if actor is null then perform eights_private.fail('not_allowed', 'Your session has ended. Rejoin to continue.'); end if;
  select * into room from public.rooms where id = p_room_id for update;
  if room.id is null or room.data->>'mode' is distinct from 'brackets' then perform eights_private.fail('invalid', 'This bracket could not be found.'); end if;
  if p_request_id is null or p_action is null or jsonb_typeof(p) <> 'object' then perform eights_private.fail('invalid', 'This action could not be read.'); end if;
  select r.actor into earlier from eights_private.bracket_requests r where r.room_id = p_room_id and r.request_id = p_request_id;
  if earlier = actor then return eights_private.bracket_view(p_room_id, actor);
  elsif earlier is not null then perform eights_private.fail('invalid', 'This action could not be read.'); end if;

  is_host := room.data->>'host' = actor;
  can_host := is_host or eights_private.current_assistant(p_room_id, actor, room.data->>'host');
  if p_action = any (host_only) and not is_host then perform eights_private.fail('not_allowed', 'Only the host can do that.'); end if;
  if p_action = any (hosting) and not can_host then perform eights_private.fail('not_allowed', 'Only the host can do that.'); end if;
  if p_action = any (playing || writing) and not eights_private.human_player(room.data, actor) then
    perform eights_private.fail('not_allowed', 'Only players in this bracket can do that.');
  end if;
  if p_action = 'react' and not eights_private.human_player(room.data, actor) and not exists (
    select from jsonb_array_elements(coalesce(room.data->'spectators', '[]')) s where s->>'id' = actor) then
    perform eights_private.fail('not_allowed', 'Join as a spectator to react.');
  end if;

  select * into b from eights_private.brackets where room_id = p_room_id;
  phases := case
    when p_action = 'start_draft' then array['lobby']
    when p_action in ('save_work','submit_slot','reopen_slot','pass_off','take_on','leave_draft','remove_player','approve_slot','approve_all',
      'veto_slot','block_slot','begin_opening') then array['draft']
    when p_action in ('advance_opening','skip_opening') then array['opening']
    when p_action in ('start_round','advance') then array['opening','play']
    when p_action in ('pick','react','chat','edit_bio','call_vote','resolve','request_evolution','request_merge','write_evolution','write_merge','revise_round') then array['play']
    when p_action in ('request_arena_evolution','write_arena_evolution','take_back','decline_writing','undo_last','apply_correction') then array['play','review']
    when p_action in ('open_award','clear_flag','publish') then array['review']
    when p_action = 'end_early' then array['draft','opening','play','review']
    when p_action = 'reopen' then array['ended']
    when p_action = 'spectate' then array['draft','opening','play','review','ended'] end;
  if b.room_id is null and p_action <> 'start_draft' then perform eights_private.fail('stale', 'The bracket has not started.'); end if;
  if phases is null then perform eights_private.fail('invalid', 'This action could not be read.'); end if;
  if coalesce(b.phase, room.data->>'phase') <> all (phases) then
    perform eights_private.fail(case when p_action in ('pick','react','chat','edit_bio') then 'stale_round' else 'stale' end, 'The bracket has moved on.');
  end if;
  if p_action = 'start_draft' and p_expected_revision is distinct from room.revision then
    perform eights_private.fail('stale', 'The lobby just changed. Check it and start again.');
  end if;
  if p_action = any (guarded) and (p_expected_revision is null or p_expected_revision < b.structural_revision) then
    perform eights_private.fail('stale', 'The bracket just changed. Check it and try again.');
  end if;

  insert into eights_private.bracket_requests (room_id, request_id, actor, action) values (p_room_id, p_request_id, actor, p_action);
  if p_action = 'start_draft' then perform eights_private.bracket_start_draft(p_room_id, actor);
  elsif p_action = 'spectate' then perform eights_private.bracket_spectate(p_room_id, actor, p->>'name');
  elsif p_action in ('end_early','reopen') then perform eights_private.bracket_end_action(p_room_id, p_action);
  elsif p_action = 'begin_opening' then perform eights_private.bracket_begin(p_room_id);
  elsif phases = array['draft'] then perform eights_private.bracket_draft_action(p_room_id, actor, p_action, p, p_expected_revision);
  elsif p_action in ('advance_opening','skip_opening') then perform eights_private.bracket_advance_opening(p_room_id, p_action, p);
  elsif p_action in ('undo_last','apply_correction','revise_round') then perform eights_private.bracket_correct(p_room_id, actor, p_action, p);
  elsif p_action in ('open_award','clear_flag','publish') then perform eights_private.bracket_finish_action(p_room_id, actor, p_action, p);
  elsif p_action = 'edit_bio' then perform eights_private.bracket_edit_bio(p_room_id, actor, is_host, p);
  else perform eights_private.bracket_play_action(p_room_id, actor, can_host, p_action, p);
  end if;

  -- Autosaves are private to one author. Announcing them would tell the table who is typing.
  if p_action = 'save_work' then
    delete from eights_private.bracket_requests where room_id = p_room_id and action = 'save_work' and created_at < now() - interval '1 hour';
  else
    perform eights_private.bracket_commit(p_room_id, p_action not in ('pick','react','chat','edit_bio','spectate'));
  end if;
  return eights_private.bracket_view(p_room_id, actor);
end;
$$;

CREATE FUNCTION eights_private.bracket_advance_opening(p_room text, p_action text, p jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare o jsonb; steps text[]; here integer; there integer; target integer; total integer;
begin
  if p_action = 'skip_opening' then perform eights_private.set_opening(p_room, 'done', 1); return; end if;
  select opening into o from eights_private.brackets where room_id = p_room;
  steps := eights_private.opening_steps(o);
  here := array_position(steps, o->>'step'); there := array_position(steps, p->>'step');
  if there is null or jsonb_typeof(p->'index') is distinct from 'number' or (p->>'index')::numeric % 1 <> 0 then
    perform eights_private.fail('invalid', 'That part of the opening does not exist.');
  end if;
  target := (p->>'index')::integer;
  total := case when p->>'step' in ('combatants','arenas') then jsonb_array_length(o->(p->>'step')) else 1 end;
  if target not between 1 and total then perform eights_private.fail('invalid', 'That part of the opening does not exist.'); end if;
  if there < here or (there = here and target < (o->>'index')::integer) then
    perform eights_private.fail('invalid', 'The opening only moves forward. Anyone can replay it on their own screen.');
  end if;
  perform eights_private.set_opening(p_room, p->>'step', target);
end;
$$;

CREATE FUNCTION eights_private.bracket_begin(p_room text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare settings jsonb; needed integer; arena jsonb; o jsonb; deck integer[]; field integer; pool integer;
begin
  select data->'settings' into settings from public.rooms where id = p_room;
  if exists (select from eights_private.bracket_slots where room_id = p_room and status <> 'approved') then
    perform eights_private.fail('invalid', 'Every entry needs to be in and approved first.');
  end if;
  -- Draw what the Playlist owes the pool, around anything players brought themselves.
  needed := (settings->>'arenaCount')::integer - (settings->>'playerArenaCount')::integer;
  for arena in select a from eights_private.brackets b, jsonb_array_elements(b.playlist) a where b.room_id = p_room and not exists (
      select from eights_private.bracket_slots s where s.room_id = p_room and s.kind = 'arena' and s.entity_id = a->>'id') order by random() limit needed loop
    insert into eights_private.bracket_forms (room_id, kind, id, snapshot) values (p_room, 'arena', arena->>'id', arena);
    insert into eights_private.bracket_slots (room_id, kind, is_drafted, status, entity_id) values (p_room, 'arena', false, 'approved', arena->>'id');
  end loop;
  -- Shuffle the field once. Who submitted a combatant plays no part.
  update eights_private.bracket_slots s set position = drawn.n from (
    select id, row_number() over (partition by kind order by random()) n from eights_private.bracket_slots where room_id = p_room) drawn where s.id = drawn.id;
  select count(*) filter (where kind = 'combatant'), count(*) filter (where kind = 'arena') into field, pool
    from eights_private.bracket_slots where room_id = p_room;
  if field <> (settings->>'fieldSize')::integer or pool <> (settings->>'arenaCount')::integer then
    perform eights_private.fail('invalid', 'The field is not complete.');
  end if;
  deck := eights_private.deal_arenas(settings->>'arenaDeal', pool, field);
  insert into eights_private.bracket_rounds (room_id, number, stage, slot, pool_position)
    select p_room, n, stage, slot, deck[n] from (
      select row_number() over (order by stage, slot)::integer n, stage, slot
      from generate_series(0, log(2, field)::integer - 1) stage, lateral generate_series(0, field / (2 ^ (stage + 1))::integer - 1) slot) schedule;
  -- Introductions use their own shuffle, so their order says nothing about the pairings.
  o := jsonb_build_object(
    'combatants', case when settings->>'revealField' = 'meet' then '[]' else (select jsonb_agg(entity_id order by random())
      from eights_private.bracket_slots where room_id = p_room and kind = 'combatant') end,
    'arenas', case when (settings->>'hideArenaPool')::boolean then '[]' else (select jsonb_agg(entity_id order by random())
      from eights_private.bracket_slots where room_id = p_room and kind = 'arena') end);
  update eights_private.brackets set opening = o where room_id = p_room;
  perform eights_private.set_opening(p_room, (eights_private.opening_steps(o))[1], 1);
end;
$$;

CREATE FUNCTION eights_private.bracket_commit(p_room text, p_structural boolean DEFAULT true) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare b eights_private.brackets%rowtype; anonymous boolean; settled boolean; next_revision bigint;
begin
  select * into b from eights_private.brackets where room_id = p_room;
  select coalesce((data->'settings'->>'anonymousCombatants')::boolean, false) into anonymous from public.rooms where id = p_room;
  if b.phase in ('play','review') then
    perform eights_private.refresh_ballot_names(p_room);
    select bool_and(state = 'resolved') into settled from eights_private.bracket_trace(p_room);
    b.phase := case when settled then 'review' else 'play' end;
    update eights_private.brackets set phase = b.phase, repair_path = case when exists (
      select from eights_private.bracket_trace(p_room) where state = 'affected') then repair_path end where room_id = p_room;
  end if;
  if not anonymous or b.phase = 'review' then
    update eights_private.bracket_forms set is_credited = true where room_id = p_room and is_shown and not is_credited;
  else
    -- An elimination reveals the maker of that form and of everything it grew from.
    with recursive gone(id) as (
      select e.id from eights_private.bracket_trace(p_room) t join eights_private.bracket_rounds r on r.id = t.round_id, unnest(r.entrants) e(id)
        where t.state = 'resolved' and r.outcome->>'type' = 'win' and e.id <> r.outcome->>'winnerId'
      union
      select p.id from gone join eights_private.bracket_forms f on f.room_id = p_room and f.kind = 'combatant' and f.id = gone.id, unnest(f.parents) p(id)
    )
    update eights_private.bracket_forms f set is_credited = true from gone
      where f.room_id = p_room and f.kind = 'combatant' and f.id = gone.id and not f.is_credited;
    update eights_private.bracket_forms set is_credited = true where room_id = p_room and kind = 'arena' and is_shown and not is_credited;
  end if;
  -- Revealed here means revealed everywhere, including any bracket that still held it back.
  perform eights_private.reveal(kind, id) from eights_private.bracket_forms where room_id = p_room and is_shown and is_credited
    and (is_secret or exists (select from eights_private.withheld_creations w where w.kind = bracket_forms.kind and w.id = bracket_forms.id));

  perform set_config('eights.bracket_write', 'on', true);
  update public.rooms set data = eights_private.bracket_public(p_room), updated_at = now() where id = p_room returning revision into next_revision;
  perform set_config('eights.bracket_write', 'off', true);
  if p_structural then update eights_private.brackets set structural_revision = next_revision where room_id = p_room; end if;
end;
$$;

CREATE FUNCTION eights_private.bracket_correct(p_room text, p_actor text, p_action text, p jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare t record;
begin
  if p_action = 'undo_last' then perform eights_private.bracket_undo(p_room); return; end if;
  if p_action = 'apply_correction' then
    if p->>'previewToken' is distinct from eights_private.change_token(p_room, p->>'roundId', p->'change') then
      perform eights_private.fail('stale', 'The bracket just changed. Look at the consequences again.');
    end if;
    if coalesce(p->>'path', 'revise') not in ('revise','replay') then perform eights_private.fail('invalid', 'Choose how to repair the affected rounds.'); end if;
    perform eights_private.apply_change(p_room, p_actor, p->>'roundId', p->'change');
    update eights_private.brackets set repair_path = coalesce(p->>'path', 'revise') where room_id = p_room;
    return;
  end if;
  -- The host records an affected round without a new vote. No votes are invented for it.
  select * into t from eights_private.bracket_trace(p_room) where round_id = p->>'roundId';
  if t.state is distinct from 'affected' then perform eights_private.fail('stale_round', 'That round does not need a repair.'); end if;
  if array_position(t.want, null) is not null then perform eights_private.fail('invalid', 'Settle the earlier rounds first.'); end if;
  perform eights_private.archive_round(t.round_id);
  update eights_private.bracket_forms set is_shown = true where room_id = p_room and not is_shown
    and ((kind = 'combatant' and id = any (t.want)) or (kind = 'arena' and id = t.want_arena));
  update eights_private.bracket_rounds set entrants = t.want, arena_id = t.want_arena, arena_evolution = case when arena_id = t.want_arena then arena_evolution end,
    vote_number = vote_number + 1, started_at = eights_private.now_ms() where id = t.round_id;
  perform eights_private.record_result(p_room, t.round_id, p, p_actor, true, true);
end;
$$;

CREATE FUNCTION eights_private.bracket_current(p_room text) RETURNS integer
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select coalesce(min(number) filter (where state in ('live','affected')), max(number) filter (where state = 'resolved'), 0)
  from eights_private.bracket_trace(p_room)
$$;

CREATE FUNCTION eights_private.bracket_draft_action(p_room text, p_actor text, p_action text, p_payload jsonb, p_seen bigint) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare s eights_private.bracket_slots%rowtype; n integer; target text;
begin
  if p_action in ('save_work','submit_slot','reopen_slot','pass_off','take_on','approve_slot','veto_slot','block_slot') then
    select * into s from eights_private.bracket_slots where id = p_payload->>'slotId' and room_id = p_room;
    if s.id is null then perform eights_private.fail('invalid', 'That assignment could not be found.'); end if;
  end if;
  if p_action in ('save_work','submit_slot','reopen_slot','pass_off') and s.assignee is distinct from p_actor then
    perform eights_private.fail('not_allowed', 'That assignment is not yours any more.');
  end if;
  if p_action in ('save_work','submit_slot','pass_off') and s.status not in ('open','vetoed') then
    perform eights_private.fail('invalid', 'That assignment is already in. Reopen it to make a change.');
  end if;

  case p_action
  when 'save_work' then
    insert into eights_private.bracket_work (slot_id, author, work) values (s.id, p_actor, eights_private.clean_work(p_payload->'work'))
      on conflict (slot_id, author) do update set work = excluded.work;
  when 'submit_slot' then
    perform eights_private.bracket_submit(p_room, s, p_actor, p_payload->'work');
  when 'reopen_slot' then
    if s.status not in ('submitted','approved') then perform eights_private.fail('invalid', 'That assignment is already open.'); end if;
    -- An old favorite is free for others again. A new creation stays with this slot, still secret.
    if exists (select from eights_private.bracket_forms where room_id = p_room and kind = s.kind and id = s.entity_id and not is_created) then
      perform eights_private.release_slot(s.id);
    end if;
    update eights_private.bracket_slots set status = 'open' where id = s.id;
  when 'pass_off' then
    perform eights_private.release_slot(s.id);
    update eights_private.bracket_slots set assignee = null, status = 'open', note = null where id = s.id;
  when 'take_on' then
    if s.assignee = p_actor then return; end if;
    if s.assignee is not null or s.status not in ('open','vetoed') then
      perform eights_private.fail('taken', 'Someone else took that one first.');
    end if;
    update eights_private.bracket_slots set assignee = p_actor, assigned_at = clock_timestamp(), status = 'open', note = null where id = s.id;
  when 'leave_draft' then
    if (select data->>'host' from public.rooms where id = p_room) = p_actor then
      perform eights_private.fail('not_allowed', 'Pass the host role to someone else before leaving.');
    end if;
    perform eights_private.bracket_leave(p_room, p_actor);
  when 'remove_player' then
    target := p_payload->>'playerId';
    if target = p_actor or not exists (select from eights_private.bracket_voters(p_room) where id = target) then
      perform eights_private.fail('invalid', 'That player is not in this draft.');
    end if;
    perform eights_private.bracket_leave(p_room, target);
  when 'approve_slot' then
    if s.status = 'approved' then return; end if;
    if s.status <> 'submitted' then perform eights_private.fail('stale', 'That entry was reopened. Look again.'); end if;
    -- Never approve a version the host has not seen.
    if p_seen is null or s.changed_revision > p_seen then perform eights_private.fail('stale', 'That entry just changed. Look again.'); end if;
    update eights_private.bracket_slots set status = 'approved' where id = s.id;
  when 'approve_all' then
    update eights_private.bracket_slots set status = 'approved' where room_id = p_room and status = 'submitted' and changed_revision <= p_seen;
  when 'veto_slot' then
    if s.status not in ('submitted','approved') then perform eights_private.fail('stale', 'That entry was reopened. Look again.'); end if;
    if p_seen is null or s.changed_revision > p_seen then perform eights_private.fail('stale', 'That entry just changed. Look again.'); end if;
    if eights_private.is_bot(p_room, s.assignee) then
      update eights_private.bracket_slots set note = (select snapshot->>'name' from eights_private.bracket_forms
        where room_id = p_room and kind = s.kind and id = s.entity_id) where id = s.id;
      perform eights_private.release_slot(s.id);
      update eights_private.bracket_slots set status = 'vetoed',
        assignee = case when exists (select from eights_private.bracket_voters(p_room) where id = s.assignee) then assignee end where id = s.id;
      perform eights_private.fill_bot_slots(p_room);
    else
      perform eights_private.release_slot(s.id);
      delete from eights_private.bracket_work where slot_id = s.id and author = s.submitted_by;
      update eights_private.bracket_slots set status = 'vetoed', note = nullif(left(trim(coalesce(p_payload->>'note', '')), 500), ''),
        assignee = case when exists (select from eights_private.bracket_voters(p_room) where id = s.assignee) then assignee end where id = s.id;
    end if;
  when 'block_slot' then
    -- A submitted entry is vetoed on the way. Never veto a version the host has not seen.
    if s.status in ('submitted','approved') then
      if p_seen is null or s.changed_revision > p_seen then perform eights_private.fail('stale', 'That entry just changed. Look again.'); end if;
      perform eights_private.release_slot(s.id);
      delete from eights_private.bracket_work where slot_id = s.id and author = s.submitted_by;
    end if;
    update eights_private.bracket_slots set assignee = null, status = 'open', note = null where id = s.id;
  end case;
end;
$$;

CREATE FUNCTION eights_private.bracket_edit_bio(p_room text, p_actor text, p_is_host boolean, p jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare rd eights_private.bracket_rounds%rowtype; f eights_private.bracket_forms%rowtype; was text; now_says text; original public.combatants%rowtype;
begin
  select r.* into rd from eights_private.bracket_rounds r join eights_private.bracket_trace(p_room) t on t.round_id = r.id
    where r.id = p->>'roundId' and t.state = 'live';
  if rd.id is null then perform eights_private.fail('stale_round', 'That round is no longer open.'); end if;
  select * into f from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = p->>'combatantId' and id = any (rd.entrants);
  if f.id is null then perform eights_private.fail('stale_round', 'That combatant is not in this round.'); end if;
  if not p_is_host and f.snapshot->>'ownerId' is distinct from p_actor then
    perform eights_private.fail('not_allowed', 'Only its owner or the host can change this bio.');
  end if;
  if jsonb_typeof(p->'bio') is distinct from 'string' or jsonb_typeof(p->'from') is distinct from 'string' then
    perform eights_private.fail('invalid', 'This bio could not be read.');
  end if;
  was := coalesce(f.snapshot->>'bio', ''); now_says := trim(p->>'bio');
  if length(now_says) > 5000 then perform eights_private.fail('invalid', 'This entry is too long.'); end if;
  if now_says = '' and (select (data->'settings'->>'biosRequired')::boolean from public.rooms where id = p_room) then
    perform eights_private.fail('invalid', 'This bracket needs a bio for every combatant.');
  end if;
  if p->>'from' <> was then perform eights_private.fail('stale', 'This bio changed while you were writing. Copy your words, then open it again.'); end if;
  if now_says = was then return; end if;
  -- The original has a life outside this bracket, so its version is checked on its own. The lock
  -- holds off a save from The Workshop until this one is done.
  select * into original from public.combatants where id = f.id and owner_id = p_actor for update;
  if original.text_version::text is distinct from p->>'originalVersion' then
    perform eights_private.fail('stale', 'Your original changed while you were writing. Copy your words, then open it again.');
  end if;
  if original.status = 'published' and p->'confirmed' is distinct from 'true' then
    perform eights_private.fail('published', 'This combatant is published, so your edit will be public. Save again to confirm.');
  end if;

  update eights_private.bracket_rounds r set
    bios = case when r.id = rd.id then r.bios else eights_private.keep_bio(to_jsonb(r) - 'superseded', f.id, was)->'bios' end,
    superseded = (select coalesce(jsonb_agg(eights_private.keep_bio(v, f.id, was) order by n), '[]') from jsonb_array_elements(r.superseded) with ordinality old(v, n))
    where r.room_id = p_room;
  -- A replay of the opening introduces the original field.
  update eights_private.brackets set opening = opening || jsonb_build_object('bios', jsonb_build_object(f.id, was) || coalesce(opening->'bios', '{}')) where room_id = p_room;
  update eights_private.bracket_forms set snapshot = snapshot || jsonb_build_object('bio', now_says),
      bio_history = bio_history || jsonb_build_array(jsonb_build_object('bio', was, 'roundNumber', rd.number, 'at', eights_private.now_ms()))
    where room_id = p_room and kind = 'combatant' and id = f.id;
  -- The host runs this game, not someone else's collection. Only the owner reaches the original.
  update public.combatants c set bio = now_says, updated_at = now(), bio_history = c.bio_history || jsonb_build_array(jsonb_build_object(
      'name', c.name, 'bio', c.bio, 'updatedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'updatedBy', c.owner_name))
    where c.id = original.id and c.bio <> now_says;
end;
$$;

CREATE FUNCTION eights_private.bracket_end_action(p_room text, p_action text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare b eights_private.brackets%rowtype;
begin
  select * into b from eights_private.brackets where room_id = p_room;
  if p_action = 'end_early' then
    update eights_private.brackets set resume_phase = phase, phase = 'ended', ended_reason = 'early', ended_at = now() where room_id = p_room;
  elsif b.ended_reason = 'early' then
    update eights_private.brackets set phase = resume_phase, resume_phase = null, ended_reason = null, ended_at = null where room_id = p_room;
  else perform eights_private.fail('not_allowed', 'This championship is published. An admin can reopen it.');
  end if;
end;
$$;

CREATE FUNCTION eights_private.bracket_finish_action(p_room text, p_actor text, p_action text, p jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare kind text := p->>'type'; nominees jsonb; current_award jsonb; new_id text := gen_random_uuid()::text; subject text;
begin
  if p_action = 'publish' then perform eights_private.bracket_publish(p_room); return; end if;
  if kind is null or kind not in ('memorable_combatant','memorable_round','favorite_arena') then
    perform eights_private.fail('invalid', 'That award is not part of a bracket.');
  end if;
  select awards->kind into current_award from eights_private.brackets where room_id = p_room;
  subject := eights_private.ballot_subject(p_room, kind);
  if p_action = 'open_award' then
    if current_award->>'accepted' = subject then perform eights_private.fail('invalid', 'That vote has already been called.'); end if;
    perform eights_private.retire_ballot(p_room, kind);
    select jsonb_agg(n - 'detail') into nominees from jsonb_array_elements(eights_private.ballot_nominees(p_room, kind)) n;
    insert into public.awards (id, type, layer, scope_id, scope_type, recipient_type, ballot_room_id, ballot_state)
      values (new_id, kind, 'game', p_room, 'game', nominees#>>'{0,type}', p_room,
        jsonb_build_object('phase', 'nomination', 'nominees', nominees, 'lockedVoterIds', '[]'::jsonb));
    update eights_private.brackets set awards = awards || jsonb_build_object(kind, jsonb_build_object('awardId', new_id, 'accepted', subject)) where room_id = p_room;
    return;
  end if;
  if current_award is null then perform eights_private.fail('invalid', 'That vote has not been called.'); end if;
  -- The way out of a vote nobody will finish, or one that no longer fits.
  if p->'discard' = 'true' then perform eights_private.retire_ballot(p_room, kind); return; end if;
  if exists (select from public.awards a where a.id = current_award->>'awardId' and (a.result is null or exists (
      select from jsonb_array_elements(a.result) r where not eights_private.ballot_nominees(p_room, kind) @> jsonb_build_array(jsonb_build_object('id', r->'id'))))) then
    perform eights_private.fail('invalid', 'This result no longer fits the bracket. Vote again or leave the award out.');
  end if;
  update eights_private.brackets set awards = jsonb_set(awards, array[kind,'accepted'], to_jsonb(subject)) where room_id = p_room;
end;
$$;

CREATE FUNCTION eights_private.bracket_leave(p_room text, p_player text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare s record; game jsonb;
begin
  for s in select id from eights_private.bracket_slots where room_id = p_room and assignee = p_player and status in ('open','vetoed') loop
    perform eights_private.release_slot(s.id);
    update eights_private.bracket_slots set assignee = null, status = 'open', note = null where id = s.id;
  end loop;
  select data into game from public.rooms where id = p_room;
  perform set_config('eights.bracket_write', 'on', true);
  update public.rooms set data = jsonb_set(game, '{players}', (
    select jsonb_agg(case when p->>'id' = p_player then p || '{"left":true}' else p end order by n)
    from jsonb_array_elements(game->'players') with ordinality seats(p, n))) where id = p_room;
  perform set_config('eights.bracket_write', 'off', true);
  delete from eights_private.host_assists where room_id = p_room and identity_id = p_player;
end;
$$;

CREATE FUNCTION eights_private.bracket_play_action(p_room text, p_actor text, p_can_host boolean, p_action text, p jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  rd eights_private.bracket_rounds%rowtype; t record; settings jsonb; kind text; request jsonb; writer text; reference text; game jsonb; said text;
begin
  if p_action in ('start_round','advance') then
    perform eights_private.bracket_start_round(p_room, p->>'roundId'); return;
  end if;
  select data into game from public.rooms where id = p_room;
  settings := game->'settings';
  select * into rd from eights_private.bracket_rounds where room_id = p_room and id = p->>'roundId';
  select * into t from eights_private.bracket_trace(p_room) where round_id = p->>'roundId';
  if rd.id is null then perform eights_private.fail('stale_round', 'That round could not be found.'); end if;
  kind := case when p_action in ('write_evolution','request_evolution') then 'evolution' when p_action in ('write_merge','request_merge') then 'merge'
    when p_action in ('write_arena_evolution','request_arena_evolution') then 'arena' else p->>'kind' end;
  if kind = 'arena' then
    if t.state not in ('live','resolved') or rd.number <> eights_private.bracket_current(p_room) then
      perform eights_private.fail('stale_round', 'An arena can only evolve during its own round.');
    end if;
  elsif t.state <> 'live' then perform eights_private.fail('stale_round', 'That round is no longer open.');
  end if;

  case p_action
  when 'pick' then
    if jsonb_typeof(p->'voteNumber') is distinct from 'number' or (p->>'voteNumber')::numeric <> rd.vote_number then
      perform eights_private.fail('stale_round', 'A new vote was called. Pick again.');
    end if;
    if p->>'combatantId' is not null and p->>'combatantId' <> all (rd.entrants) then
      perform eights_private.fail('stale_round', 'That combatant is not in this round.');
    end if;
    update eights_private.bracket_rounds set picks = case when p->>'combatantId' is null then picks - p_actor
      else picks || jsonb_build_object(p_actor, p->'combatantId') end where id = rd.id;
  when 'react' then
    if p->>'combatantId' is null or p->>'combatantId' <> all (rd.entrants) or coalesce(p->>'emoji', 'heart') not in ('heart','angry','cry') then
      perform eights_private.fail('invalid', 'That reaction could not be saved.');
    end if;
    update eights_private.bracket_rounds set reactions = reactions || jsonb_build_object(p_actor,
      case when p->>'emoji' is null then coalesce(reactions->p_actor, '{}') - (p->>'combatantId')
      else coalesce(reactions->p_actor, '{}') || jsonb_build_object(p->>'combatantId', p->'emoji') end) where id = rd.id;
  when 'chat' then
    said := trim(coalesce(p->>'text', ''));
    if said = '' or length(said) > 2000 then perform eights_private.fail('invalid', 'That message could not be sent.'); end if;
    update eights_private.bracket_rounds set chat = chat || jsonb_build_array(jsonb_build_object('playerId', p_actor,
      'playerName', coalesce(eights_private.bracket_player_name(p_room, p_actor), '?'), 'text', said, 'ts', eights_private.now_ms())) where id = rd.id;
  when 'call_vote' then
    update eights_private.bracket_rounds set prior_votes = prior_votes || jsonb_build_array(jsonb_build_object('voteNumber', vote_number, 'picks', picks)),
      vote_number = vote_number + 1, picks = eights_private.bot_picks(p_room, rd.entrants) where id = rd.id;
  when 'resolve' then
    perform eights_private.record_result(p_room, rd.id, p, p_actor);
  when 'request_evolution', 'request_merge', 'request_arena_evolution' then
    reference := p->>'writerOf';
    writer := case when reference is not null and kind <> 'arena' then eights_private.maker_of(p_room, rd, reference) else p->>'writerId' end;
    if writer is null or not eights_private.human_player(game, writer) then
      perform eights_private.fail('not_allowed', case when reference is not null then 'Its maker cannot write right now.' else 'That player cannot write right now.' end);
    end if;
    request := jsonb_strip_nulls(jsonb_build_object('writerId', writer, 'writerOf', case when kind <> 'arena' then reference end));
    if kind = 'evolution' then
      if not (settings->>'allowEvolutions')::boolean then perform eights_private.fail('not_allowed', 'Evolutions are off in this bracket.'); end if;
      if p->>'winnerId' is null or p->>'winnerId' <> all (rd.entrants) then perform eights_private.fail('invalid', 'Choose the winner first.'); end if;
      request := request || jsonb_build_object('winnerId', p->'winnerId');
    elsif kind = 'merge' then
      if not (settings->>'allowMerges')::boolean then perform eights_private.fail('not_allowed', 'Merges are off in this bracket.'); end if;
      request := request || jsonb_build_object('fromIds', to_jsonb(rd.entrants), 'primaryId', eights_private.primary_parent(p_room, rd, p));
    else
      if not (settings->>'arenaEvolutionEnabled')::boolean then perform eights_private.fail('not_allowed', 'Arena evolution is off in this bracket.'); end if;
      if rd.arena_evolution is not null then perform eights_private.fail('invalid', 'This arena has already evolved this round.'); end if;
    end if;
    -- A round waits for one result at a time.
    update eights_private.bracket_rounds set pending = case when kind = 'arena' then pending else pending - 'evolution' - 'merge' end
      || jsonb_build_object(kind, request) where id = rd.id;
  when 'write_evolution', 'write_merge' then
    request := rd.pending->kind;
    if request->>'writerId' is distinct from p_actor then perform eights_private.fail('not_allowed', 'The host took this one back.'); end if;
    perform eights_private.record_result(p_room, rd.id, case when kind = 'evolution'
      then jsonb_build_object('winnerId', request->'winnerId', 'evolution', p)
      else jsonb_build_object('merge', p || jsonb_build_object('primaryId', request->'primaryId')) end, p_actor);
  when 'write_arena_evolution' then
    if not p_can_host and rd.pending#>>'{arena,writerId}' is distinct from p_actor then
      perform eights_private.fail('not_allowed', 'The host took this one back.');
    end if;
    perform eights_private.evolve_arena(p_room, rd.id, p, p_actor);
  when 'take_back', 'decline_writing' then
    if kind is null or kind not in ('evolution','merge','arena') then perform eights_private.fail('invalid', 'This action could not be read.'); end if;
    if p_action = 'decline_writing' and rd.pending->kind->>'writerId' is distinct from p_actor then return; end if;
    update eights_private.bracket_rounds set pending = pending - kind where id = rd.id;
  end case;
end;
$$;

CREATE FUNCTION eights_private.bracket_player_name(p_room text, p_id text) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select p->>'name' from public.rooms r, jsonb_array_elements(r.data->'players') p where r.id = p_room and p->>'id' = p_id
$$;

CREATE FUNCTION eights_private.bracket_public(p_room text) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
declare
  game jsonb; b eights_private.brackets%rowtype; rd eights_private.bracket_rounds%rowtype; t record;
  result jsonb; rounds jsonb := '[]'; item jsonb; old_versions jsonb; entrants jsonb; feeders text[];
  step text; paired boolean; visible integer; names text[]; current_phase text; announced jsonb;
begin
  select data into game from public.rooms where id = p_room;
  select * into b from eights_private.brackets where room_id = p_room;
  step := b.opening->>'step';
  result := (select jsonb_object_agg(key, value) from jsonb_each(game) where key = any (array['id','code','mode','host',
      'seriesOwnerId','hostTransitions','players','spectators','settings','createdAt','devMode']))
    || jsonb_build_object('phase', b.phase, 'combatants', '{}'::jsonb, 'currentRound', eights_private.bracket_current(p_room));
  if b.phase = 'ended' then
    result := result || jsonb_build_object('endedReason', b.ended_reason, 'endedAt', floor(extract(epoch from b.ended_at) * 1000))
      || case when b.ended_reason = 'early' then jsonb_build_object('endedEarly', true, 'stoppedIn', b.resume_phase) else '{}' end;
  end if;
  current_phase := case when b.phase = 'ended' and b.ended_reason = 'early' then b.resume_phase else b.phase end;

  if current_phase = 'draft' then
    return result || jsonb_build_object('rounds', '[]'::jsonb, 'draft', jsonb_build_object(
      'total', (select count(*) from eights_private.bracket_slots where room_id = p_room),
      'submitted', (select count(*) from eights_private.bracket_slots where room_id = p_room and status in ('submitted','approved')),
      'approved', (select count(*) from eights_private.bracket_slots where room_id = p_room and status = 'approved'),
      'block', (select coalesce(jsonb_agg(jsonb_build_object('slotId', id, 'kind', kind) order by kind desc, id), '[]')
        from eights_private.bracket_slots where room_id = p_room and assignee is null and status in ('open','vetoed')),
      'players', (select coalesce(jsonb_agg(jsonb_build_object('playerId', p->>'id',
          'assigned', (select count(*) from eights_private.bracket_slots s where s.room_id = p_room and s.assignee = p->>'id'),
          'submitted', (select count(*) from eights_private.bracket_slots s where s.room_id = p_room and s.assignee = p->>'id'
            and s.status in ('submitted','approved'))) order by n), '[]')
        from jsonb_array_elements(game->'players') with ordinality seats(p, n))));
  end if;

  for t in select * from eights_private.bracket_trace(p_room) loop
    select * into rd from eights_private.bracket_rounds where id = t.round_id;
    -- Opening pairings are known at the bracket reveal. Later ones follow from results.
    -- Forms that meet in their first round and have been seen have met, even if it was set aside.
    paired := rd.stage > 0 or rd.status <> 'waiting'
      or (game->'settings'->>'revealField' = 'meet' and not exists (select from unnest(t.want) w(id)
        join eights_private.bracket_forms f on f.room_id = p_room and f.kind = 'combatant' and f.id = w.id where not f.is_shown))
      or (game->'settings'->>'revealField' = 'announce' and step in ('bracket','done'));
    select array_agg(f.id order by f.slot) into feeders from eights_private.bracket_rounds f
      where f.room_id = p_room and f.stage = rd.stage - 1 and f.slot / 2 = rd.slot;
    select jsonb_agg(case
        when id is null then jsonb_build_object('state', 'pending', 'fromRoundId', feeders[n])
        when not paired then jsonb_build_object('state', 'hidden')
        else jsonb_strip_nulls(jsonb_build_object('state', 'known', 'combatantId', id, 'fromRoundId', feeders[n])) end order by n)
      into entrants from unnest(t.want) with ordinality w(id, n);
    item := jsonb_build_object('id', rd.id, 'number', rd.number, 'stage', rd.stage, 'slot', rd.slot, 'status', t.state,
      'entrants', entrants, 'winner', null);
    old_versions := rd.superseded;
    if t.state in ('live','resolved') then
      item := item || (eights_private.show_version(p_room, to_jsonb(rd)));
    else
      item := item || jsonb_build_object('combatants', case when paired then (
        select coalesce(jsonb_agg(eights_private.show_combatant(p_room, id) order by n), '[]')
        from unnest(t.want) with ordinality w(id, n) where id is not null) else '[]' end);
      -- The version that no longer fits stays readable beside the matchup that replaces it.
      if t.state = 'affected' then
        old_versions := old_versions || jsonb_build_array(to_jsonb(rd) - 'superseded');
        item := item || jsonb_build_object('arena', eights_private.show_arena(p_room, t.want_arena), 'reason', t.reason);
      end if;
    end if;
    if old_versions <> '[]' then
      item := item || jsonb_build_object('superseded', (
        select jsonb_agg(eights_private.show_version(p_room, v) || jsonb_build_object('id', rd.id, 'number', rd.number) order by n)
        from jsonb_array_elements(old_versions) with ordinality o(v, n)));
    end if;
    rounds := rounds || jsonb_build_array(item);
  end loop;

  visible := case when step = 'combatants' then (b.opening->>'index')::integer
    when b.opening->'combatants' <> '[]' then jsonb_array_length(b.opening->'combatants') else 0 end;
  select coalesce(jsonb_agg(eights_private.as_told(eights_private.show_combatant(p_room, id), b.opening->'bios') order by n), '[]') into announced
    from jsonb_array_elements_text(b.opening->'combatants') with ordinality o(id, n) where n <= visible;
  visible := case when step = 'combatants' then 0 when step = 'arenas' then (b.opening->>'index')::integer
    else jsonb_array_length(b.opening->'arenas') end;
  result := result || jsonb_build_object(
    'rounds', rounds,
    'stages', (select jsonb_agg(jsonb_build_object('index', stage, 'size', size, 'roundIds', ids) order by stage)
      from (select stage, count(*) size, jsonb_agg(id order by number) ids from eights_private.bracket_rounds where room_id = p_room group by stage) s),
    'opening', jsonb_build_object('step', step, 'index', b.opening->'index', 'total', b.opening->'total', 'combatants', announced,
      'arenas', (select coalesce(jsonb_agg(eights_private.show_arena(p_room, id) order by n), '[]')
        from jsonb_array_elements_text(b.opening->'arenas') with ordinality o(id, n) where n <= visible)),
    'arenas', (select coalesce(jsonb_agg(jsonb_build_object('slotId', s.id, 'arena', eights_private.show_arena(p_room, coalesce((
          select r.arena_evolution->>'toId' from eights_private.bracket_rounds r
          where r.room_id = p_room and r.pool_position = s.position and r.status <> 'waiting' and r.arena_evolution is not null
          order by r.number desc limit 1), s.entity_id))) order by s.id), '[]')
      from eights_private.bracket_slots s join eights_private.bracket_forms f on f.room_id = s.room_id and f.kind = 'arena' and f.id = s.entity_id
      where s.room_id = p_room and s.kind = 'arena' and f.is_shown));
  if current_phase = 'review' or b.ended_reason = 'published' then
    result := result || jsonb_build_object('championship', eights_private.show_championship(p_room));
  end if;
  return result;
end;
$$;

CREATE FUNCTION eights_private.bracket_publish(p_room text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  perform pg_advisory_xact_lock(hashtextextended('publication', 0));
  perform eights_private.publish_championship(p_room);
end;
$$;

CREATE FUNCTION eights_private.bracket_relink(p_room text, p_old text, p_new text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare a text := to_jsonb(p_old)::text; z text := to_jsonb(p_new)::text;
begin
  perform set_config('eights.bracket_write', 'on', true);
  update public.rooms set data = eights_private.replace_room_identity(data, p_old, p_new), updated_at = now()
    where id = p_room and data is distinct from eights_private.replace_room_identity(data, p_old, p_new);
  perform set_config('eights.bracket_write', 'off', true);
  update eights_private.bracket_forms set snapshot = replace(snapshot::text, a, z)::jsonb, submitted_by = case when submitted_by = p_old then p_new else submitted_by end
    where room_id = p_room;
  update eights_private.bracket_slots set assignee = case when assignee = p_old then p_new else assignee end,
    submitted_by = case when submitted_by = p_old then p_new else submitted_by end where room_id = p_room and p_old in (assignee, submitted_by);
  update eights_private.bracket_work w set author = p_new from eights_private.bracket_slots s where s.id = w.slot_id and s.room_id = p_room and w.author = p_old;
  update eights_private.bracket_rounds set picks = replace(picks::text, a, z)::jsonb, prior_votes = replace(prior_votes::text, a, z)::jsonb,
    reactions = replace(reactions::text, a, z)::jsonb, chat = replace(chat::text, a, z)::jsonb, pending = replace(pending::text, a, z)::jsonb,
    outcome = replace(outcome::text, a, z)::jsonb, arena_evolution = replace(arena_evolution::text, a, z)::jsonb,
    superseded = replace(superseded::text, a, z)::jsonb where room_id = p_room;
  update eights_private.brackets set award_history = replace(award_history::text, a, z)::jsonb, publication = replace(publication::text, a, z)::jsonb where room_id = p_room;
  update eights_private.bracket_requests set actor = p_new where room_id = p_room and actor = p_old;
end;
$$;

CREATE FUNCTION eights_private.bracket_settings(s jsonb) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
declare
  result jsonb := '{"fieldSize":16,"arenaSource":"players","arenaDeal":"stage","revealField":"announce","hideArenaPool":false,
    "isPublic":false,"spectatorsAllowed":true,"anonymousCombatants":false,"blindVoting":false,"biosRequired":false,
    "allowEvolutions":true,"arenaEvolutionEnabled":false,"allowMerges":true}'::jsonb || jsonb_strip_nulls(coalesce(s, '{}'));
  field integer; arenas integer; drafted integer;
begin
  if jsonb_typeof(result->'fieldSize') <> 'number' or (result->>'fieldSize')::numeric not in (4,8,16,32) then
    perform eights_private.fail('invalid', 'Choose a field of 4, 8, 16 or 32 combatants.');
  end if;
  field := (result->>'fieldSize')::integer;
  result := jsonb_build_object('arenaCount', field / 2) || result;
  if jsonb_typeof(result->'arenaCount') <> 'number' or (result->>'arenaCount')::numeric not between 1 and 64
     or (result->>'arenaCount')::numeric % 1 <> 0 then
    perform eights_private.fail('invalid', 'Choose between 1 and 64 arenas.');
  end if;
  arenas := (result->>'arenaCount')::integer;
  if result->>'arenaSource' not in ('players','playlist','mixed') or result->>'arenaDeal' not in ('stage','exhaust','random')
     or result->>'revealField' not in ('announce','meet') then
    perform eights_private.fail('invalid', 'These bracket settings are not valid.');
  end if;
  if exists (select from unnest(array['hideArenaPool','isPublic','spectatorsAllowed','anonymousCombatants','blindVoting',
      'biosRequired','allowEvolutions','arenaEvolutionEnabled','allowMerges']) k where jsonb_typeof(result->k) <> 'boolean') then
    perform eights_private.fail('invalid', 'These bracket settings are not valid.');
  end if;
  if result->>'arenaSource' = 'mixed' then
    if jsonb_typeof(result->'playerArenaCount') is distinct from 'number' or (result->>'playerArenaCount')::numeric % 1 <> 0
       or (result->>'playerArenaCount')::numeric not between 1 and arenas - 1 then
      perform eights_private.fail('invalid', 'Choose how many arenas players fill. Leave at least one for the Playlist.');
    end if;
    drafted := (result->>'playerArenaCount')::integer;
  else
    drafted := case when result->>'arenaSource' = 'players' then arenas else 0 end;
  end if;
  return result || jsonb_build_object('playerArenaCount', drafted);
end;
$$;

CREATE FUNCTION eights_private.bracket_spectate(p_room text, p_actor text, p_name text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare game jsonb; others jsonb; label text;
begin
  select data into game from public.rooms where id = p_room;
  if not coalesce((game->'settings'->>'spectatorsAllowed')::boolean, true) then
    perform eights_private.fail('not_allowed', 'This bracket is not open to spectators.');
  end if;
  if eights_private.human_player(game, p_actor) then perform eights_private.fail('invalid', 'You already have a seat in this bracket.'); end if;
  label := coalesce(nullif(left(trim(coalesce(p_name, '')), 40), ''), (select username from eights_private.identities where id = p_actor), 'Spectator');
  select coalesce(jsonb_agg(s order by n), '[]') into others from jsonb_array_elements(coalesce(game->'spectators', '[]')) with ordinality x(s, n)
    where s->>'id' <> p_actor;
  perform set_config('eights.bracket_write', 'on', true);
  update public.rooms set data = jsonb_set(game, '{spectators}', others || jsonb_build_array(jsonb_build_object('id', p_actor, 'name', label))) where id = p_room;
  perform set_config('eights.bracket_write', 'off', true);
end;
$$;

CREATE FUNCTION eights_private.bracket_start_draft(p_room text, p_actor text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare game jsonb; s jsonb; offered jsonb := '[]'; needed integer; have integer;
begin
  select data into game from public.rooms where id = p_room;
  s := eights_private.bracket_settings(game->'settings');
  if s->>'arenaSource' <> 'players' then
    offered := eights_private.playlist_arenas(s->>'playlistId', p_actor);
    needed := (s->>'arenaCount')::integer - (s->>'playerArenaCount')::integer;
    have := jsonb_array_length(offered);
    if have < needed then
      perform eights_private.fail('playlist_small', 'This Playlist has ' || have || ' of the ' || needed
        || ' arenas this bracket needs. Use fewer arenas, let players fill the gap or choose another Playlist.',
        jsonb_build_object('need', needed, 'have', have));
    end if;
  end if;
  insert into eights_private.brackets (room_id, phase, playlist) values (p_room, 'draft', offered);
  perform set_config('eights.bracket_write', 'on', true);
  update public.rooms set data = jsonb_set(game, '{settings}', s) where id = p_room;
  perform set_config('eights.bracket_write', 'off', true);
  -- Two independent deals. One player may well get both extras.
  insert into eights_private.bracket_slots (room_id, kind, assignee)
    select p_room, 'combatant', unnest(eights_private.deal(p_room, (s->>'fieldSize')::integer));
  if (s->>'playerArenaCount')::integer > 0 then
    insert into eights_private.bracket_slots (room_id, kind, assignee)
      select p_room, 'arena', unnest(eights_private.deal(p_room, (s->>'playerArenaCount')::integer));
  end if;
  perform eights_private.fill_bot_slots(p_room);
end;
$$;

CREATE FUNCTION eights_private.bracket_start_round(p_room text, p_round text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare t record; o jsonb;
begin
  select opening into o from eights_private.brackets where room_id = p_room;
  if o->>'step' not in ('bracket','done') then perform eights_private.fail('invalid', 'Finish the opening first.'); end if;
  select * into t from eights_private.bracket_trace(p_room) where p_round is null and state = 'ready' or round_id = p_round order by number limit 1;
  if t.round_id is null then perform eights_private.fail('invalid', 'That round could not be found.'); end if;
  if t.state = 'ready' and not exists (select from eights_private.bracket_trace(p_room) where state in ('live','affected') or (state = 'ready' and number < t.number)) then null;
  elsif t.state = 'affected' and array_position(t.want, null) is null and not exists (
    select from eights_private.bracket_trace(p_room) where number < t.number and state in ('live','affected')) then
    perform eights_private.archive_round(t.round_id);
  elsif t.state in ('live','resolved') then perform eights_private.fail('stale', 'That round has already started.');
  else perform eights_private.fail('invalid', 'Finish the earlier rounds first.');
  end if;
  if o->>'step' <> 'done' then perform eights_private.set_opening(p_room, 'done', 1); end if;
  update eights_private.bracket_forms set is_shown = true where room_id = p_room and not is_shown
    and ((kind = 'combatant' and id = any (t.want)) or (kind = 'arena' and id = t.want_arena));
  update eights_private.bracket_rounds set pending = pending - 'arena' where room_id = p_room and pending ? 'arena';
  update eights_private.bracket_rounds set status = 'live', entrants = t.want, arena_id = t.want_arena,
    -- The arena's own story still holds when only the entrants changed.
    arena_evolution = case when arena_id = t.want_arena then arena_evolution end,
    vote_number = case when superseded = '[]' then 1 else vote_number + 1 end,
    picks = eights_private.bot_picks(p_room, t.want), started_at = eights_private.now_ms() where id = t.round_id;
end;
$$;

CREATE TABLE eights_private.bracket_slots (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    room_id text NOT NULL,
    kind text NOT NULL,
    is_drafted boolean DEFAULT true NOT NULL,
    assignee text,
    assigned_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    entity_id text,
    submitted_by text,
    note text,
    changed_revision bigint DEFAULT 0 NOT NULL,
    "position" integer,
    ordinal integer NOT NULL,
    CONSTRAINT bracket_slots_kind_check CHECK ((kind = ANY (ARRAY['combatant'::text, 'arena'::text]))),
    CONSTRAINT bracket_slots_status_check CHECK ((status = ANY (ARRAY['open'::text, 'submitted'::text, 'approved'::text, 'vetoed'::text])))
);

CREATE FUNCTION eights_private.bracket_submit(p_room text, s eights_private.bracket_slots, p_actor text, p_work jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  settings jsonb; work jsonb; chosen text; actor_name text; found_row jsonb; new_id text; created boolean := false; secret boolean;
  kept text[]; candidates integer; needed integer; revision bigint;
begin
  select data->'settings', r.revision + 1 into settings, revision from public.rooms r where id = p_room;
  actor_name := coalesce(eights_private.bracket_player_name(p_room, p_actor), '');
  if p_work is null then select w.work into p_work from eights_private.bracket_work w where slot_id = s.id and author = p_actor; end if;
  work := eights_private.clean_work(p_work);
  chosen := work->>'sourceId';
  if chosen is not null then
    if s.kind = 'combatant' then
      select to_jsonb(c) into found_row from public.combatants c where id = chosen and (owner_id = p_actor
        or (status = 'published' and id <> all (eights_private.hidden_ids('combatant')))) for share;
    else
      select to_jsonb(a) into found_row from public.arenas a where id = chosen and (owner_id = p_actor
        or (status = 'published' and id <> all (eights_private.hidden_ids('arena')))) for share;
    end if;
    if found_row is null then perform eights_private.fail('invalid', 'That creation is not available. Choose another or make a new one.'); end if;
    work := work || jsonb_build_object('name', found_row->'name', 'bio', found_row->'bio', 'houseRules', coalesce(found_row->'rules', '""'));
    new_id := chosen;
    secret := found_row->>'status' = 'stashed' and not eights_private.is_known(s.kind, new_id, p_actor);
  end if;
  if trim(work->>'name') = '' then perform eights_private.fail('invalid', 'Give it a name first.'); end if;
  if s.kind = 'combatant' and (settings->>'biosRequired')::boolean and trim(work->>'bio') = '' then
    perform eights_private.fail('invalid', 'This bracket needs a bio for every combatant.');
  end if;
  -- Say only that it is taken. Who has it, and where, stays private.
  if new_id is not null and exists (select from eights_private.bracket_slots where room_id = p_room and kind = s.kind and entity_id = new_id and id <> s.id) then
    perform eights_private.fail('duplicate', 'That one is already in this bracket. Choose another.');
  end if;
  if new_id is not null and s.kind = 'arena' and settings->>'arenaSource' = 'mixed' then
    select array_agg(entity_id) into kept from eights_private.bracket_slots where room_id = p_room and kind = 'arena' and id <> s.id and entity_id is not null;
    kept := coalesce(kept, '{}') || new_id;
    needed := (settings->>'arenaCount')::integer - (settings->>'playerArenaCount')::integer;
    select count(*) into candidates from eights_private.brackets b, jsonb_array_elements(b.playlist) a where b.room_id = p_room and a->>'id' <> all (kept);
    if candidates < needed then perform eights_private.fail('duplicate', 'The Playlist needs that arena. Choose another.'); end if;
  end if;

  if new_id is not null then
    if s.entity_id is distinct from new_id then perform eights_private.release_slot(s.id); end if;
  else
    created := true; secret := true;
    -- Reopening and submitting again keeps the same creation, so its portrait stays with it.
    if s.entity_id is not null and s.kind = 'combatant' then
      update public.combatants set name = trim(work->>'name'), bio = work->>'bio', updated_at = now()
        where id = s.entity_id and owner_id = p_actor returning id into new_id;
    elsif s.entity_id is not null then
      update public.arenas set name = trim(work->>'name'), bio = work->>'bio', rules = work->>'houseRules', updated_at = now()
        where id = s.entity_id and owner_id = p_actor returning id into new_id;
    end if;
    if new_id is null then
      perform eights_private.release_slot(s.id);
      new_id := gen_random_uuid()::text;
      -- Its secret marker is saved in the same transaction, so no reader ever sees the bare row.
      if s.kind = 'combatant' then
        insert into public.combatants (id, name, bio, owner_id, owner_name) values (new_id, trim(work->>'name'), work->>'bio', p_actor, actor_name);
      else
        insert into public.arenas (id, name, bio, rules, owner_id, owner_name)
          values (new_id, trim(work->>'name'), work->>'bio', work->>'houseRules', p_actor, actor_name);
      end if;
    end if;
    found_row := jsonb_build_object('owner_id', p_actor, 'owner_name', actor_name);
  end if;

  insert into eights_private.bracket_forms (room_id, kind, id, submitted_by, is_created, is_secret, snapshot)
    values (p_room, s.kind, new_id, p_actor, created, secret,
      jsonb_build_object('id', new_id, 'name', trim(work->>'name'), 'ownerId', found_row->'owner_id', 'ownerName', found_row->'owner_name')
      || case when s.kind = 'combatant' then jsonb_strip_nulls(jsonb_build_object('bio', work->'bio',
          'generation', coalesce(found_row#>'{lineage,generation}', '0'), 'bornFrom', found_row#>'{lineage,bornFrom}'))
        else jsonb_build_object('description', work->'bio', 'houseRules', nullif(work->>'houseRules', ''), 'tags', coalesce(found_row->'tags', '[]')) end)
    on conflict (room_id, kind, id) do update set snapshot = excluded.snapshot, submitted_by = excluded.submitted_by,
      is_created = bracket_forms.is_created or excluded.is_created, is_secret = excluded.is_secret;
  insert into eights_private.bracket_work (slot_id, author, work) values (s.id, p_actor, work)
    on conflict (slot_id, author) do update set work = excluded.work;
  update eights_private.bracket_slots set status = 'submitted', entity_id = new_id, submitted_by = p_actor, note = null, changed_revision = revision where id = s.id;
end;
$$;

CREATE FUNCTION eights_private.bracket_trace(p_room text) RETURNS TABLE(number integer, round_id text, stage integer, slot integer, state text, want text[], want_arena text, reason text)
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
declare
  rd eights_private.bracket_rounds%rowtype;
  field text[]; pool text[]; advancing jsonb := '{}';
begin
  select array_agg(entity_id order by position) filter (where kind = 'combatant'),
         array_agg(entity_id order by position) filter (where kind = 'arena')
    into field, pool from eights_private.bracket_slots where room_id = p_room and position is not null;
  for rd in select * from eights_private.bracket_rounds where room_id = p_room order by bracket_rounds.number loop
    number := rd.number; round_id := rd.id; stage := rd.stage; slot := rd.slot; reason := null;
    if rd.stage = 0 then want := array[field[2 * rd.slot + 1], field[2 * rd.slot + 2]];
    else want := array[advancing->>((rd.stage - 1) || ':' || (2 * rd.slot)), advancing->>((rd.stage - 1) || ':' || (2 * rd.slot + 1))];
    end if;
    want_arena := pool[rd.pool_position];
    if rd.status = 'waiting' then
      state := case when array_position(want, null) is null then 'ready' else 'waiting' end;
    elsif array_position(want, null) is not null or rd.entrants is distinct from want then
      state := 'affected'; reason := 'entrants';
    elsif rd.arena_id is distinct from want_arena then state := 'affected'; reason := 'arena';
    else state := rd.status;
    end if;
    if state = 'resolved' and rd.advance_id is not null then
      advancing := advancing || jsonb_build_object(rd.stage || ':' || rd.slot, rd.advance_id);
    end if;
    -- The evolved arena takes this place in the pool for every later draw.
    if rd.status <> 'waiting' and rd.arena_evolution is not null and rd.arena_id = want_arena then
      pool[rd.pool_position] := rd.arena_evolution->>'toId';
    end if;
    return next;
  end loop;
end;
$$;

CREATE FUNCTION eights_private.bracket_undo(p_room text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare open_round eights_private.bracket_rounds%rowtype; last_round eights_private.bracket_rounds%rowtype;
begin
  if exists (select from eights_private.bracket_trace(p_room) where state = 'affected') then
    perform eights_private.fail('invalid', 'Finish repairing the affected rounds first.');
  end if;
  -- A replay runs behind rounds that still stand. Reopening another one now would leave two
  -- rounds open out of order, with no way to start the one between them.
  if exists (select from eights_private.bracket_rounds r join eights_private.bracket_rounds later on later.room_id = r.room_id and later.number > r.number
      where r.room_id = p_room and r.status = 'live' and later.status <> 'waiting') then
    perform eights_private.fail('invalid', 'Finish this replay first. You can still correct an earlier round.');
  end if;
  -- After a repair the newest result is not always the highest round.
  select r.* into last_round from eights_private.bracket_rounds r where r.room_id = p_room and r.status = 'resolved'
    order by r.resolved_at desc, r.number desc limit 1;
  if last_round.id is null then perform eights_private.fail('invalid', 'There is no result to undo.'); end if;
  select r.* into open_round from eights_private.bracket_rounds r where r.room_id = p_room and r.status = 'live' limit 1;
  if open_round.id is not null then
    -- The next round had started. Set it aside, with anything people already said in it.
    if open_round.chat <> '[]' or open_round.reactions <> '{}' or open_round.prior_votes <> '[]' or open_round.arena_evolution is not null
       or exists (select from jsonb_object_keys(open_round.picks) voter where not eights_private.is_bot(p_room, voter)) then
      perform eights_private.archive_round(open_round.id);
    end if;
    update eights_private.bracket_rounds set status = 'waiting', entrants = null, arena_id = null, arena_evolution = null, started_at = null,
      pending = '{}', picks = '{}' where id = open_round.id;
  end if;
  perform eights_private.archive_round(last_round.id, array['talk']);
  update eights_private.bracket_rounds set status = 'live', arena_evolution = null, pending = '{}', vote_number = vote_number + 1,
    picks = eights_private.bot_picks(p_room, entrants) where id = last_round.id;
end;
$$;

CREATE FUNCTION eights_private.bracket_view(p_room text, p_actor text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  game jsonb; b eights_private.brackets%rowtype; rd eights_private.bracket_rounds%rowtype;
  is_host boolean; helper text; seated boolean; you jsonb; mine jsonb;
begin
  select data into game from public.rooms where id = p_room and data->>'mode' = 'brackets';
  if game is null then perform eights_private.fail('invalid', 'This bracket could not be found.'); end if;
  select * into b from eights_private.brackets where room_id = p_room;
  is_host := p_actor is not null and game->>'host' = p_actor;
  seated := p_actor is not null and eights_private.human_player(game, p_actor);
  select identity_id into helper from eights_private.host_assists where room_id = p_room;
  if helper is not null and not eights_private.current_assistant(p_room, helper, game->>'host') then helper := null; end if;
  you := jsonb_build_object('id', p_actor, 'isHost', is_host, 'canHost', is_host or coalesce(helper = p_actor, false),
    'role', case when seated then 'player' when exists (
      select from jsonb_array_elements(coalesce(game->'spectators', '[]')) s where s->>'id' = p_actor) then 'spectator' end,
    'combatantIds', '[]'::jsonb, 'writing', '[]'::jsonb);
  game := game || jsonb_build_object('actingHost', helper);
  if b.room_id is null or p_actor is null then return game || jsonb_build_object('you', you); end if;

  select * into rd from eights_private.bracket_rounds where room_id = p_room and number = eights_private.bracket_current(p_room);
  you := you || jsonb_build_object('pick', rd.picks->p_actor,
    'combatantIds', (select coalesce(jsonb_agg(entity_id order by ordinal), '[]') from eights_private.bracket_slots
      where room_id = p_room and kind = 'combatant' and submitted_by = p_actor and entity_id is not null),
    'writing', (select coalesce(jsonb_agg(jsonb_build_object('roundId', r.id, 'kind', key) order by r.number, key), '[]')
      from eights_private.bracket_rounds r, jsonb_each(r.pending) where r.room_id = p_room and value->>'writerId' = p_actor));
  -- Whose bio this person may change now, and whether that reaches the original or only this bracket. Only
  -- its owner is told what the original says now, which may differ from the bracket.
  if seated and b.phase = 'play' and rd.status = 'live' then
    you := you || jsonb_build_object('bios', (select coalesce(jsonb_object_agg(f.id, case when c.id is null then jsonb_build_object('reach', 'bracket') else
        jsonb_build_object('reach', 'original', 'version', c.text_version, 'isPublished', c.status = 'published', 'bio', c.bio) end), '{}')
      from eights_private.bracket_forms f left join public.combatants c on c.id = f.id and c.owner_id = p_actor
      where f.room_id = p_room and f.kind = 'combatant' and f.id = any (rd.entrants) and (is_host or f.snapshot->>'ownerId' = p_actor)));
  end if;
  if game ? 'draft' then
    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('slotId', s.id, 'kind', s.kind, 'number', s.n, 'status', s.status,
        'work', w.work, 'vetoNote', s.note, 'entry', case when s.status in ('submitted','approved') then
          case when s.kind = 'arena' then eights_private.show_arena(p_room, s.entity_id) else eights_private.show_combatant(p_room, s.entity_id, true) end end))
        order by s.kind desc, s.n), '[]') into mine
      from (select *, row_number() over (partition by kind order by assigned_at, ordinal) n from eights_private.bracket_slots
        where room_id = p_room and assignee = p_actor) s
      left join eights_private.bracket_work w on w.slot_id = s.id and w.author = p_actor;
    game := jsonb_set(game, '{draft,mine}', mine);
    game := jsonb_set(game, '{draft,kept}', (select coalesce(jsonb_agg(jsonb_build_object('slotId', s.id, 'kind', s.kind, 'work', w.work)), '[]')
      from eights_private.bracket_work w join eights_private.bracket_slots s on s.id = w.slot_id
      where s.room_id = p_room and w.author = p_actor and s.assignee is distinct from p_actor));
    -- The one private exception. A temporary helper never receives it.
    if is_host then
      game := jsonb_set(game, '{draft,review}', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'slotId', s.id, 'kind', s.kind, 'status', s.status, 'approved', s.status = 'approved', 'assignee', s.assignee, 'submittedBy', s.submitted_by,
          'entry', case when s.status in ('submitted','approved') then case when s.kind = 'combatant'
            then eights_private.show_combatant(p_room, s.entity_id, true)
            else eights_private.show_arena(p_room, s.entity_id) || (select jsonb_strip_nulls(jsonb_build_object('ownerId', f.snapshot->'ownerId',
              'ownerName', f.snapshot->'ownerName', 'submittedBy', f.submitted_by, 'submittedByName', eights_private.bracket_player_name(p_room, f.submitted_by)))
              from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'arena' and f.id = s.entity_id) end
            || (select jsonb_build_object('isExisting', not f.is_created and not f.snapshot ? 'isBot') from eights_private.bracket_forms f
              where f.room_id = p_room and f.kind = s.kind and f.id = s.entity_id) end)) order by s.kind desc, s.ordinal), '[]')
        from eights_private.bracket_slots s where s.room_id = p_room));
    end if;
  end if;
  if is_host then
    game := game || jsonb_build_object('repair', (select case when count(*) > 0 then jsonb_build_object('path', coalesce(b.repair_path, 'revise'),
      'roundIds', jsonb_agg(round_id order by number)) end from eights_private.bracket_trace(p_room) where state = 'affected'));
  end if;
  return game || jsonb_build_object('you', you);
end;
$$;

CREATE FUNCTION eights_private.bracket_voters(p_room text) RETURNS TABLE(id text, is_bot boolean)
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select p->>'id', coalesce((p->>'isBot')::boolean, false) from public.rooms r, jsonb_array_elements(r.data->'players') p
  where r.id = p_room and not coalesce((p->>'left')::boolean, false)
$$;

CREATE FUNCTION eights_private.change_token(p_room text, p_round text, change jsonb) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select md5(structural_revision || ':' || coalesce(p_round, '') || ':' || coalesce(change::text, '')) from eights_private.brackets where room_id = p_room
$$;

CREATE FUNCTION eights_private.check_new_name(p_room text, p_kind text, p_name text, p_round text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare former text[];
begin
  if trim(coalesce(p_name, '')) = '' then perform eights_private.fail('invalid', 'Give the new form a name.'); end if;
  if p_kind <> 'combatant' then return; end if;
  select coalesce(array_agg(v#>>'{outcome,toId}'), '{}') into former from eights_private.bracket_rounds r, jsonb_array_elements(r.superseded) v
    where r.id = p_round and v#>>'{outcome,toId}' is not null;
  if exists (select from public.combatants c where lower(c.name) = lower(trim(p_name)) and c.id <> all (former)
      and not exists (select from eights_private.bracket_forms f where f.kind = 'combatant' and f.id = c.id and f.is_secret)
      and not exists (select from eights_private.withheld_creations w where w.kind = 'combatant' and w.id = c.id))
    or exists (select from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant' and f.is_shown
      and lower(f.snapshot->>'name') = lower(trim(p_name)) and f.id <> all (former)) then
    perform eights_private.fail('invalid', '"' || trim(p_name) || '" already exists. An evolution needs a new name.');
  end if;
end;
$$;

CREATE FUNCTION eights_private.classic_admin_link_guest(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb) RETURNS void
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

CREATE FUNCTION eights_private.classic_game_complete(p_data jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT
    p_data IS NOT NULL
    AND p_data->>'mode' IS DISTINCT FROM 'brackets'
    AND COALESCE(p_data->>'devMode', 'false') <> 'true'
    AND COALESCE(p_data->>'endedEarly', 'false') <> 'true'
    AND p_data->>'cancelledAt' IS NULL
    AND jsonb_typeof(p_data->'rounds') = 'array'
    AND p_data->'rounds' <> '[]'::jsonb
    AND jsonb_typeof(p_data->'combatants') = 'object'
    AND (
      p_data->>'phase' = 'ended'
      OR (
        p_data->>'phase' = 'battle'
        AND (
          WITH roster_lengths AS (
            SELECT CASE
              WHEN jsonb_typeof(p_data->'combatants'->(p->>'id')) = 'array'
                THEN jsonb_array_length(p_data->'combatants'->(p->>'id'))
              ELSE 0
            END AS len
            FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(p_data->'players') = 'array' THEN p_data->'players' ELSE '[]'::jsonb END
            ) p
          ),
          bounds AS (
            SELECT
              count(*) FILTER (WHERE len > 0) AS ready_count,
              min(len) FILTER (WHERE len > 0) AS min_ready,
              count(*) AS total_players,
              min(len) AS min_all
            FROM roster_lengths
          ),
          target AS (
            SELECT CASE
              WHEN ready_count >= 2 THEN min_ready
              WHEN total_players = 0 THEN 0
              ELSE min_all
            END AS total_rounds
            FROM bounds
          ),
          resolved AS (
            SELECT count(*) AS n
            FROM jsonb_array_elements(p_data->'rounds') rd
            WHERE rd#>>'{winner,id}' IS NOT NULL
               OR rd->'draw' = 'true'::jsonb
               OR jsonb_typeof(rd->'draw') = 'object'
               OR jsonb_typeof(rd->'merge') = 'object'
          )
          SELECT target.total_rounds > 0 AND resolved.n >= target.total_rounds
          FROM target, resolved
        )
      )
    )
$$;

CREATE FUNCTION eights_private.classic_link_room_identity(p_room_id text, p_guest_token text, p_expected_revision bigint) RETURNS jsonb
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

CREATE FUNCTION eights_private.classic_publish_arenas(p_room_id text, p_ids text[]) RETURNS void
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

CREATE FUNCTION eights_private.classic_publish_combatants(p_room_id text, p_ids text[]) RETURNS void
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

CREATE FUNCTION eights_private.classic_uses(game jsonb, p_kind text, p_id text, p_owner text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select game->>'mode' is distinct from 'brackets' and case when p_kind = 'combatant'
    then coalesce(game->'combatants'->p_owner @> jsonb_build_array(jsonb_build_object('id', p_id)), false)
    else coalesce(game->'players' @> jsonb_build_array(jsonb_build_object('id', p_owner)), false) and (
      coalesce(game#>>'{settings,arenaConfig,arenaSnapshot,id}' = p_id, false)
      or coalesce(game->'rounds' @> jsonb_build_array(jsonb_build_object('arena', jsonb_build_object('id', p_id))), false)) end
$$;

CREATE FUNCTION eights_private.clean_work(p_work jsonb) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
declare result jsonb;
begin
  if jsonb_typeof(p_work) is distinct from 'object' or exists (
    select from jsonb_each(p_work) where key in ('name','bio','houseRules','sourceId') and jsonb_typeof(value) not in ('string','null')) then
    perform eights_private.fail('invalid', 'This entry could not be read.');
  end if;
  result := jsonb_build_object('name', coalesce(p_work->>'name', ''), 'bio', coalesce(p_work->>'bio', ''),
    'houseRules', coalesce(p_work->>'houseRules', ''), 'sourceId', nullif(p_work->>'sourceId', ''));
  if length(result->>'name') > 200 or length(result->>'bio') > 5000 or length(result->>'houseRules') > 2000 then
    perform eights_private.fail('invalid', 'This entry is too long.');
  end if;
  return result;
end;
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

CREATE FUNCTION eights_private.continue_series(p_previous_id text, p_expected_revision bigint, p_new_room jsonb) RETURNS jsonb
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

CREATE FUNCTION eights_private.count_text_version() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  new.text_version := old.text_version + 1;
  return new;
end;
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

CREATE FUNCTION eights_private.deal(p_room text, n integer) RETURNS text[]
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare seats text[]; result text[] := '{}'; i integer;
begin
  select array_agg(id order by random()) into seats from eights_private.bracket_voters(p_room);
  for i in 0..n - 1 loop result := result || seats[i % cardinality(seats) + 1]; end loop;
  return result;
end;
$$;

CREATE FUNCTION eights_private.deal_arenas(p_rule text, p_pool integer, p_field integer) RETURNS integer[]
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare deck integer[] := '{}'; result integer[] := '{}'; stage_size integer := p_field / 2; i integer;
begin
  while stage_size >= 1 loop
    if p_rule = 'stage' then deck := '{}'; end if;
    for i in 1..stage_size loop
      if p_rule = 'random' then result := result || (1 + floor(random() * p_pool)::integer);
      else
        if cardinality(deck) = 0 then select array_agg(n order by random()) into deck from generate_series(1, p_pool) n; end if;
        result := result || deck[1]; deck := deck[2:];
      end if;
    end loop;
    stage_size := stage_size / 2;
  end loop;
  return result;
end;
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
DECLARE ids jsonb; selected jsonb; all_selected jsonb; names jsonb; primary_parent jsonb; co_ids jsonb; co_names jsonb;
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
  SELECT COALESCE(jsonb_agg(c ORDER BY ord),'[]'::jsonb) INTO all_selected
    FROM jsonb_array_elements(old_round->'combatants') WITH ORDINALITY AS x(c,ord) WHERE ids ? (c->>'id');
  SELECT COALESCE(jsonb_agg(parent.c ORDER BY parent.ord),'[]'::jsonb) INTO selected
  FROM (
    SELECT DISTINCT ON (c->>'id') c, ord
    FROM jsonb_array_elements(old_round->'combatants') WITH ORDINALITY AS x(c,ord)
    WHERE ids ? (c->>'id')
    ORDER BY c->>'id', (c->>'ownerId' IS DISTINCT FROM p_actor), ord
  ) parent;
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
  normalized_old := jsonb_set(p_old, ARRAY['rounds',idx::text], jsonb_set(old_round - 'mergePending','{combatants}',all_selected));
  normalized_new := jsonb_set(p_new, ARRAY['rounds',idx::text], jsonb_set(new_round - 'merge','{combatants}',all_selected));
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
      JOIN LATERAL (
        SELECT c FROM jsonb_array_elements(old_round->'combatants') WITH ORDINALITY AS x(c, c_ord)
        WHERE c->>'id' = ids.id
        ORDER BY (c->>'ownerId' IS DISTINCT FROM p_actor), c_ord
        LIMIT 1
      ) parent ON true
      WHERE c->>'ownerId' = p_actor ORDER BY ord LIMIT 1;
  ELSE RETURN false;
  END IF;
  SELECT * INTO variant FROM public.combatants WHERE id = story->>'toId';
  RETURN COALESCE(variant.id IS NOT NULL AND variant.owner_id = p_actor AND variant.name = story->>'toName'
    AND variant.bio = story->>'toBio' AND variant.lineage->>'parentId' = expected_parent
    AND variant.lineage->'bornFrom'->>'gameCode' = p_old->>'code', false);
END;
$$;

CREATE FUNCTION eights_private.evolve_arena(p_room text, p_round text, p jsonb, p_author text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare rd eights_private.bracket_rounds%rowtype; game jsonb; before eights_private.bracket_forms%rowtype; new_id text; parent public.arenas%rowtype; generation integer;
begin
  select * into rd from eights_private.bracket_rounds where id = p_round;
  select data into game from public.rooms where id = p_room;
  if not (game->'settings'->>'arenaEvolutionEnabled')::boolean then perform eights_private.fail('not_allowed', 'Arena evolution is off in this bracket.'); end if;
  if rd.arena_evolution is not null then perform eights_private.fail('invalid', 'This arena has already evolved this round.'); end if;
  p := eights_private.clean_work(p);
  perform eights_private.check_new_name(p_room, 'arena', p->>'name', rd.id);
  select * into before from eights_private.bracket_forms where room_id = p_room and kind = 'arena' and id = rd.arena_id;
  -- The same arena story told again after a replay keeps its identity.
  select f.id into new_id from jsonb_array_elements(rd.superseded) v join eights_private.bracket_forms f on f.room_id = p_room and f.kind = 'arena'
    and f.id = v#>>'{arena_evolution,toId}' where f.parents = array[rd.arena_id] and lower(f.snapshot->>'name') = lower(trim(p->>'name')) limit 1;
  if new_id is not null then
    update eights_private.bracket_forms set snapshot = snapshot || jsonb_build_object('description', p->'bio', 'houseRules', nullif(p->>'houseRules', ''))
      where room_id = p_room and kind = 'arena' and id = new_id;
    update public.arenas set bio = p->>'bio', rules = p->>'houseRules', updated_at = now() where id = new_id;
  else
    new_id := gen_random_uuid()::text;
    insert into eights_private.bracket_forms (room_id, kind, id, submitted_by, parents, is_created, is_shown, is_credited, snapshot)
      values (p_room, 'arena', new_id, before.submitted_by, array[rd.arena_id], true, true, true, before.snapshot || jsonb_build_object(
        'id', new_id, 'name', trim(p->>'name'), 'description', p->'bio', 'houseRules', nullif(p->>'houseRules', ''),
        'ownerId', game->'host', 'ownerName', eights_private.bracket_player_name(p_room, game->>'host')));
    if not coalesce((before.snapshot->>'isBot')::boolean, false) then
      select * into parent from public.arenas where id = rd.arena_id;
      generation := coalesce(parent.generation, 0) + 1;
      insert into public.arenas (id, name, bio, rules, tags, owner_id, owner_name, root_id, parent_id, generation, born_from)
        values (new_id, trim(p->>'name'), p->>'bio', p->>'houseRules', coalesce(parent.tags, '{}'), game->>'host',
          coalesce(eights_private.bracket_player_name(p_room, game->>'host'), ''), coalesce(parent.root_id, rd.arena_id), rd.arena_id, generation,
          jsonb_build_object('gameCode', coalesce(game->>'code', p_room), 'roundNumber', rd.number, 'seriesId', null));
    end if;
  end if;
  update eights_private.bracket_rounds set arena_evolution = jsonb_build_object('toId', new_id, 'authorId', p_author), pending = pending - 'arena' where id = p_round;
end;
$$;

CREATE FUNCTION eights_private.fail(p_code text, p_message text, p_hint jsonb DEFAULT NULL::jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  raise exception using message = p_message, detail = p_code, hint = coalesce(p_hint::text, '');
end;
$$;

CREATE FUNCTION eights_private.fill_bot_slots(p_room text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  s eights_private.bracket_slots%rowtype; new_id text; names text[]; used integer; label text; bot text; revision bigint;
  fighters text[] := array['Lorem Ipsum','Dolor Sit','Amet Consectetur','Adipiscing Elit','Sed Do Eiusmod','Tempor Incididunt','Ut Labore','Et Dolore',
    'Magna Aliqua','Enim Minim','Veniam Quis','Nostrud Exercit','Ullamco Laboris','Nisi Aliquip','Ex Ea Commodo','Consequat Duis'];
  bios text[] := array['Forged in the fires of placeholder text, their power is unknowable.','Ancient beyond reckoning. Meaning: disputed.',
    'Transcends the concept of biography.','Once defeated a semicolon in single combat.','No bio. Only vibes.',
    'Their origin story is redacted for legal reasons.','Exists primarily as a rhetorical device.','Lorem ipsum dolor sit amet — this IS their bio.'];
  places text[] := array['The Loading Dock','Placeholder Plaza','The Unrendered Void','Margin of Error','The Second Draft','Null Island',
    'The Overflow Car Park','Terms and Conditions','The Waiting Room','Untitled Document','The Blinking Cursor','Spare Conference Room B',
    'The Lost Attachment','Footnote Canyon','The Recycling Bin','Default Settings'];
begin
  select r.revision + 1 into revision from public.rooms r where id = p_room;
  for s in select slots.* from eights_private.bracket_slots slots where room_id = p_room and status in ('open','vetoed')
      and eights_private.is_bot(p_room, assignee) order by ordinal loop
    new_id := gen_random_uuid()::text;
    bot := eights_private.bracket_player_name(p_room, s.assignee);
    names := case when s.kind = 'combatant' then fighters else places end;
    -- Prefer a name nobody in this bracket has yet. A veto never brings the same name back.
    select name into label from unnest(names) name where name is distinct from s.note and not exists (
      select from eights_private.bracket_forms f where f.room_id = p_room and f.kind = s.kind and f.snapshot->>'name' = name) order by random() limit 1;
    if label is null then
      select count(*) into used from eights_private.bracket_forms where room_id = p_room and kind = s.kind;
      label := names[1 + floor(random() * cardinality(names))::integer] || ' ' || (used + 1);
    end if;
    insert into eights_private.bracket_forms (room_id, kind, id, submitted_by, snapshot) values (p_room, s.kind, new_id, s.assignee,
      jsonb_build_object('id', new_id, 'name', label, 'ownerId', s.assignee, 'ownerName', bot, 'isBot', true) || case when s.kind = 'combatant'
        then jsonb_build_object('bio', bios[1 + floor(random() * 8)::integer], 'generation', 0)
        else jsonb_build_object('description', 'A bot picked this. Nobody has been there.', 'houseRules', null, 'tags', '[]'::jsonb) end);
    update eights_private.bracket_slots set status = 'submitted', entity_id = new_id, submitted_by = s.assignee, note = null,
      changed_revision = revision where id = s.id;
  end loop;
end;
$$;

CREATE FUNCTION eights_private.finished_games_with(p_kind text, p_id text, p_except text) RETURNS SETOF text
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT r.id FROM public.rooms r
  WHERE r.id <> p_except
    AND (
      eights_private.classic_game_complete(r.data)
      OR (
        r.data->>'mode' = 'brackets'
        AND r.data->>'phase' = 'ended'
        AND r.data->>'endedReason' = 'published'
        AND r.data->>'cancelledAt' IS NULL
        AND jsonb_typeof(r.data->'rounds') = 'array'
        AND r.data->'rounds' <> '[]'::jsonb
        AND NOT COALESCE((r.data->>'devMode')::boolean, false)
        AND NOT COALESCE((r.data->>'endedEarly')::boolean, false)
      )
    )
    AND CASE WHEN p_kind = 'playlist' THEN CASE WHEN r.data->>'mode' = 'brackets'
        THEN r.data#>>'{settings,arenaSource}' IS DISTINCT FROM 'players' AND r.data#>>'{settings,playlistId}' = p_id
        ELSE r.data#>>'{settings,arenaMode}' = 'playlist' AND r.data#>>'{settings,arenaConfig,playlistId}' = p_id END
      WHEN p_kind = 'arena' THEN r.data->'rounds' @> jsonb_build_array(jsonb_build_object('arena', jsonb_build_object('id', p_id)))
      ELSE r.data->'rounds' @> jsonb_build_array(jsonb_build_object('combatants', jsonb_build_array(jsonb_build_object('id', p_id))))
        OR r.data->'rounds' @> jsonb_build_array(jsonb_build_object('evolution', jsonb_build_object('toId', p_id)))
        OR r.data->'rounds' @> jsonb_build_array(jsonb_build_object('merge', jsonb_build_object('toId', p_id)))
        OR EXISTS (SELECT FROM jsonb_each(COALESCE(NULLIF(r.data->'combatants', 'null'), '{}')) roster WHERE roster.value @> jsonb_build_array(jsonb_build_object('id', p_id))) END
$$;

CREATE FUNCTION eights_private.fix_bio(p_room text, p_id text, p_told text, p_new text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare says text; was text;
begin
  select coalesce(snapshot->>'bio', '') into says from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = p_id;
  was := coalesce(p_told, says);
  update eights_private.bracket_rounds r set bios = eights_private.swap_bio(r.bios, p_id, was, p_new),
    superseded = (select coalesce(jsonb_agg(case when v ? 'bios' then v || jsonb_build_object('bios', eights_private.swap_bio(v->'bios', p_id, was, p_new)) else v end order by n), '[]')
      from jsonb_array_elements(r.superseded) with ordinality old(v, n)) where r.room_id = p_room;
  update eights_private.brackets set opening = opening || jsonb_build_object('bios', eights_private.swap_bio(opening->'bios', p_id, was, p_new))
    where room_id = p_room and opening ? 'bios';
  if says is distinct from was then return; end if;
  update eights_private.bracket_forms set snapshot = snapshot || jsonb_build_object('bio', p_new) where room_id = p_room and kind = 'combatant' and id = p_id;
  update public.combatants c set bio = p_new, updated_at = now() from eights_private.bracket_forms f
    where f.room_id = p_room and f.kind = 'combatant' and f.id = p_id and f.is_created and c.id = p_id and c.status = 'stashed'
      and c.bio = was;
end;
$$;

CREATE FUNCTION eights_private.guard_bracket_creation() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if public.eights_current_actor() is not null and exists (
    select from eights_private.bracket_forms f join eights_private.brackets b using (room_id)
    where f.kind = tg_argv[0] and f.id = old.id and b.ended_reason is distinct from 'published'
      and (f.submitted_by = public.eights_current_actor() or f.is_created)
  ) then
    raise exception 'This creation is in a bracket. Finish the bracket before deleting it.' using errcode = '42501';
  end if;
  return old;
end;
$$;

CREATE FUNCTION eights_private.guard_bracket_room() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  actor text := public.eights_current_actor();
  handoff text[] := array['_revision','host','hostTransitions','seriesOwnerId'];
begin
  if current_setting('eights.bracket_write', true) = 'on' then return new; end if;
  if tg_op = 'UPDATE' then
    if old.data->>'mode' is distinct from new.data->>'mode' then
      raise exception 'A game cannot change its mode' using errcode = '42501';
    end if;
    if new.data->>'mode' is distinct from 'brackets' then return new; end if;
    if old.data->>'phase' <> 'lobby' then
      if (old.data - handoff) = (new.data - handoff) then return new; end if;
      raise exception 'This change is not available in a bracket' using errcode = '42501';
    end if;
    -- Closing an unused lobby. Nothing else can take it out of the lobby here.
    if new.data->>'phase' = 'ended' and new.data ? 'cancelledAt' and
       (old.data - array['_revision','phase']) = (new.data - array['_revision','phase','cancelledAt']) then
      return new;
    end if;
  elsif new.data->>'mode' is distinct from 'brackets' then return new;
  end if;
  if new.data->>'phase' is distinct from 'lobby'
     or new.data ?| array['draft','opening','stages','championship','endedReason','prevRoomId','nextRoomId','seriesId','seasonId']
     or coalesce(new.data->'rounds','[]') <> '[]' or coalesce(new.data->'combatants','{}') <> '{}' then
    raise exception 'This change is not available in a bracket' using errcode = '42501';
  end if;
  return new;
end;
$$;

CREATE FUNCTION eights_private.guard_classic_combatants() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  check_rosters boolean;
BEGIN
  check_rosters := TG_OP = 'INSERT' OR NEW.data->'combatants' IS DISTINCT FROM OLD.data->'combatants';

  IF check_rosters THEN
    -- Roster check: reject only duplicates introduced by this write (an ID whose
    -- count rises above 1), so legacy rooms with pre-existing duplicates are not
    -- wedged when a third player locks in, an uninvolved player is removed, or
    -- round stats update.
    IF EXISTS (
      WITH new_counts AS (
        SELECT id, count(*)::integer AS n
        FROM (
          SELECT CASE WHEN jsonb_typeof(c) = 'object' THEN c->>'id' END AS id
          FROM jsonb_each(CASE WHEN jsonb_typeof(NEW.data->'combatants') = 'object' THEN NEW.data->'combatants' ELSE '{}'::jsonb END) roster,
            LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(roster.value) = 'array' THEN roster.value ELSE '[]'::jsonb END) c
        ) raw_new
        WHERE id IS NOT NULL
        GROUP BY id
      ),
      old_counts AS (
        SELECT id, count(*)::integer AS n
        FROM (
          SELECT CASE WHEN jsonb_typeof(c) = 'object' THEN c->>'id' END AS id
          FROM jsonb_each(CASE WHEN TG_OP = 'UPDATE' AND jsonb_typeof(OLD.data->'combatants') = 'object' THEN OLD.data->'combatants' ELSE '{}'::jsonb END) roster,
            LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(roster.value) = 'array' THEN roster.value ELSE '[]'::jsonb END) c
        ) raw_old
        WHERE id IS NOT NULL
        GROUP BY id
      )
      SELECT 1
      FROM new_counts nc
      LEFT JOIN old_counts oc ON oc.id = nc.id
      WHERE nc.n > 1 AND nc.n > COALESCE(oc.n, 0)
    ) THEN
      RAISE EXCEPTION 'That combatant is already in this game' USING ERRCODE = '23505';
    END IF;

    -- Returning champion reservation: block adding a combatant ID that is
    -- listed in another active non-bot player's prevWinners (unless it is also
    -- in this player's own prevWinners, avoiding deadlock in legacy rooms).
    -- Skip during identity rewrites, which move an existing locked roster key.
    IF jsonb_typeof(NEW.data->'prevWinners') = 'object'
       AND current_setting('eights.identity_rewrite', true) IS DISTINCT FROM 'on' THEN
      IF EXISTS (
        WITH new_by_player AS (
          SELECT pid, id, count(*)::integer AS n
          FROM (
            SELECT roster.key AS pid, CASE WHEN jsonb_typeof(c) = 'object' THEN c->>'id' END AS id
            FROM jsonb_each(CASE WHEN jsonb_typeof(NEW.data->'combatants') = 'object' THEN NEW.data->'combatants' ELSE '{}'::jsonb END) roster,
              LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(roster.value) = 'array' THEN roster.value ELSE '[]'::jsonb END) c
          ) raw_new
          WHERE id IS NOT NULL
          GROUP BY pid, id
        ),
        old_by_player AS (
          SELECT pid, id, count(*)::integer AS n
          FROM (
            SELECT roster.key AS pid, CASE WHEN jsonb_typeof(c) = 'object' THEN c->>'id' END AS id
            FROM jsonb_each(CASE WHEN TG_OP = 'UPDATE' AND jsonb_typeof(OLD.data->'combatants') = 'object' THEN OLD.data->'combatants' ELSE '{}'::jsonb END) roster,
              LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(roster.value) = 'array' THEN roster.value ELSE '[]'::jsonb END) c
          ) raw_old
          WHERE id IS NOT NULL
          GROUP BY pid, id
        ),
        active_players AS (
          SELECT p->>'id' AS pid
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(NEW.data->'players') = 'array' THEN NEW.data->'players' ELSE '[]'::jsonb END) p
          WHERE jsonb_typeof(p) = 'object'
            AND p->>'id' IS NOT NULL
            AND COALESCE((p->>'isBot')::boolean, false) = false
        ),
        reserved AS (
          SELECT pw.key AS pid, CASE WHEN jsonb_typeof(w) = 'object' THEN w->>'id' END AS id
          FROM jsonb_each(NEW.data->'prevWinners') pw,
            LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(pw.value) = 'array' THEN pw.value ELSE '[]'::jsonb END) w
          WHERE jsonb_typeof(w) = 'object' AND w->>'id' IS NOT NULL
        )
        SELECT 1
        FROM new_by_player np
        LEFT JOIN old_by_player op ON op.pid = np.pid AND op.id = np.id
        WHERE np.n > COALESCE(op.n, 0)
          AND EXISTS (
            SELECT 1
            FROM reserved r
            JOIN active_players ap ON ap.pid = r.pid
            WHERE r.id = np.id AND r.pid <> np.pid
          )
          AND NOT EXISTS (
            SELECT 1
            FROM reserved mine
            WHERE mine.id = np.id AND mine.pid = np.pid
          )
      ) THEN
        RAISE EXCEPTION 'That combatant is reserved as another player''s returning champion' USING ERRCODE = '23505';
      END IF;
    END IF;
  END IF;

  -- Round check: reject any newly added or modified round whose combatants list
  -- repeats a combatant ID beyond what the stored rosters already contained.
  IF (TG_OP = 'INSERT' OR NEW.data->'rounds' IS DISTINCT FROM OLD.data->'rounds')
     AND jsonb_typeof(NEW.data->'rounds') = 'array' THEN
    IF EXISTS (
      WITH old_roster_counts AS (
        SELECT id, count(*)::integer AS n
        FROM (
          SELECT CASE WHEN jsonb_typeof(c) = 'object' THEN c->>'id' END AS id
          FROM jsonb_each(CASE WHEN TG_OP = 'UPDATE' AND jsonb_typeof(OLD.data->'combatants') = 'object' THEN OLD.data->'combatants' ELSE '{}'::jsonb END) roster,
            LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(roster.value) = 'array' THEN roster.value ELSE '[]'::jsonb END) c
        ) raw_old
        WHERE id IS NOT NULL
        GROUP BY id
      )
      SELECT 1
      FROM jsonb_array_elements(NEW.data->'rounds') WITH ORDINALITY n(rd, ord)
      LEFT JOIN LATERAL (
        SELECT o.value AS old_rd
        FROM jsonb_array_elements(CASE WHEN TG_OP = 'UPDATE' AND jsonb_typeof(OLD.data->'rounds') = 'array' THEN OLD.data->'rounds' ELSE '[]'::jsonb END) WITH ORDINALITY o(value, o_ord)
        WHERE o.o_ord = n.ord
      ) prev ON true
      CROSS JOIN LATERAL (
        SELECT COALESCE(array_agg(id ORDER BY id), '{}'::text[]) AS ids
        FROM (
          SELECT CASE WHEN jsonb_typeof(c) = 'object' THEN c->>'id' END AS id
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(n.rd->'combatants') = 'array' THEN n.rd->'combatants' ELSE '[]'::jsonb END) c
        ) raw_ids
        WHERE id IS NOT NULL
      ) cur_ids
      LEFT JOIN LATERAL (
        SELECT COALESCE(array_agg(id ORDER BY id), '{}'::text[]) AS ids
        FROM (
          SELECT CASE WHEN jsonb_typeof(c) = 'object' THEN c->>'id' END AS id
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(prev.old_rd->'combatants') = 'array' THEN prev.old_rd->'combatants' ELSE '[]'::jsonb END) c
        ) raw_ids
        WHERE id IS NOT NULL
      ) old_ids ON prev.old_rd IS NOT NULL
      WHERE (prev.old_rd IS NULL OR cur_ids.ids IS DISTINCT FROM old_ids.ids)
        AND EXISTS (
          SELECT 1
          FROM (SELECT id, count(*)::integer AS rn FROM unnest(cur_ids.ids) AS id GROUP BY id) rc
          LEFT JOIN old_roster_counts orc ON orc.id = rc.id
          WHERE rc.rn > 1 AND (TG_OP = 'INSERT' OR COALESCE(orc.n, 0) < rc.rn)
        )
    ) THEN
      RAISE EXCEPTION 'A combatant cannot appear twice in the same round' USING ERRCODE = '23505';
    END IF;
  END IF;

  RETURN NEW;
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
  IF OLD.data->'hostTransitions' IS DISTINCT FROM NEW.data->'hostTransitions'
     AND current_setting('eights.identity_rewrite', true) IS DISTINCT FROM 'on' THEN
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

CREATE FUNCTION eights_private.guard_reveal() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare rd jsonb := old.data->'rounds'->-1;
begin
  if old.data->>'phase' = 'battle' and new.data->>'phase' in ('vote','voting')
     and jsonb_array_length(new.data->'rounds') > jsonb_array_length(old.data->'rounds') then
    if rd->>'mergePending' is not null or rd->>'evolutionPending' is not null then
      raise exception 'Finish or skip the pending result first';
    end if;
    if exists (select from eights_private.round_writers where room_id = old.id
      and round_id = rd->>'id' and expires_at > now()) then
      raise exception 'A player is still editing';
    end if;
    delete from eights_private.round_writers where room_id = old.id;
  end if;
  return new;
end;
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
    LANGUAGE plpgsql SECURITY DEFINER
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
      OR CASE WHEN after_picks ? actor THEN
        NOT EXISTS (SELECT FROM jsonb_array_elements(OLD.data->'rounds'->idx->'combatants') c
          WHERE c->>'id' = after_picks->>actor)
      ELSE
        -- A withdrawal must leave the matchup open and otherwise unchanged.
        OLD.data->'rounds'->idx->>'winner' IS NOT NULL
        OR COALESCE(OLD.data->'rounds'->idx->>'draw','false') <> 'false'
        OR (OLD.data - '_revision') #- ARRAY['rounds',idx::text,'picks']
          IS DISTINCT FROM (NEW.data - '_revision') #- ARRAY['rounds',idx::text,'picks']
      END
  ) THEN RAISE EXCEPTION 'A pick must belong to the current voter and matchup' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION eights_private.hidden_ids(p_kind text) RETURNS text[]
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select coalesce(array_agg(distinct id), '{}') from (
    select id from eights_private.bracket_forms
      where kind = p_kind and is_secret and snapshot->>'ownerId' is distinct from public.eights_current_actor()
    union all
    select w.id from eights_private.withheld_creations w
      left join public.combatants c on p_kind = 'combatant' and c.id = w.id
      left join public.arenas a on p_kind = 'arena' and a.id = w.id
      where w.kind = p_kind and coalesce(c.owner_id, a.owner_id) is distinct from public.eights_current_actor()
  ) hidden
$$;

CREATE FUNCTION eights_private.hold_identities(p_ids text[], p_retiring boolean DEFAULT false) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare held text; key bigint;
begin
  -- One order for everyone, so two calls never wait for each other.
  for held in select distinct id from unnest(p_ids) id where id is not null order by id loop
    key := hashtextextended('identity:' || held, 0);
    if p_retiring then perform pg_advisory_xact_lock(key); else perform pg_advisory_xact_lock_shared(key); end if;
  end loop;
end;
$$;

CREATE FUNCTION eights_private.hold_publication() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not (
    eights_private.classic_game_complete(new.data) is distinct from eights_private.classic_game_complete(old.data)
    or (eights_private.classic_game_complete(new.data) and new.data->>'phase' = 'ended' and old.data->>'phase' is distinct from 'ended')
  ) then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('publication', 0));
  return new;
end;
$$;

CREATE FUNCTION eights_private.hold_writer() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare column_name text; written text;
begin
  foreach column_name in array tg_argv loop
    written := to_jsonb(new)->>column_name;
    continue when written is null or (tg_op = 'UPDATE' and written is not distinct from to_jsonb(old)->>column_name);
    if not pg_try_advisory_xact_lock_shared(hashtextextended('identity:' || written, 0)) then
      raise exception 'This account is being combined with another. Try again in a moment.' using errcode = '40001';
    end if;
  end loop;
  return new;
end;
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
  select exists (select from jsonb_array_elements(game->'players') p
    where p->>'id' = actor and not coalesce((p->>'isBot')::boolean,false) and not coalesce((p->>'left')::boolean,false))
$$;

CREATE FUNCTION eights_private.in_finished_game(p_kind text, p_id text, p_except text) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select exists (select from eights_private.finished_games_with(p_kind, p_id, p_except))
$$;

CREATE FUNCTION eights_private.is_bot(p_room text, p_id text) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select exists (select from public.rooms r, jsonb_array_elements(r.data->'players') p
    where r.id = p_room and p->>'id' = p_id and coalesce((p->>'isBot')::boolean, false))
$$;

CREATE FUNCTION eights_private.is_known(p_kind text, p_id text, p_owner text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select not exists (select from eights_private.withheld_creations where kind = p_kind and id = p_id)
    and not exists (select from eights_private.bracket_forms where kind = p_kind and id = p_id and is_secret)
    and (exists (select from eights_private.bracket_forms where kind = p_kind and id = p_id and is_shown and is_credited)
      or exists (select from public.rooms r where eights_private.classic_uses(r.data, p_kind, p_id, p_owner)))
$$;

CREATE FUNCTION eights_private.keep_bio(v jsonb, p_id text, p_bio text) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select case when (coalesce(v->'entrants' ? p_id, false) or coalesce(v#>>'{outcome,toId}' = p_id, false)) and not coalesce(v->'bios' ? p_id, false)
    then v || jsonb_build_object('bios', coalesce(v->'bios', '{}') || jsonb_build_object(p_id, p_bio)) else v end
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

CREATE TABLE eights_private.bracket_rounds (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    room_id text NOT NULL,
    number integer NOT NULL,
    stage integer NOT NULL,
    slot integer NOT NULL,
    pool_position integer NOT NULL,
    status text DEFAULT 'waiting'::text NOT NULL,
    entrants text[],
    arena_id text,
    vote_number integer DEFAULT 1 NOT NULL,
    picks jsonb DEFAULT '{}'::jsonb NOT NULL,
    prior_votes jsonb DEFAULT '[]'::jsonb NOT NULL,
    reactions jsonb DEFAULT '{}'::jsonb NOT NULL,
    chat jsonb DEFAULT '[]'::jsonb NOT NULL,
    pending jsonb DEFAULT '{}'::jsonb NOT NULL,
    outcome jsonb,
    advance_id text,
    arena_evolution jsonb,
    started_at bigint,
    resolved_at bigint,
    is_revision boolean DEFAULT false NOT NULL,
    superseded jsonb DEFAULT '[]'::jsonb NOT NULL,
    bios jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT bracket_rounds_status_check CHECK ((status = ANY (ARRAY['waiting'::text, 'live'::text, 'resolved'::text])))
);

CREATE FUNCTION eights_private.make_form(p_room text, rd eights_private.bracket_rounds, p_parents text[], p_name text, p_bio text, p_actor text) RETURNS text
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  first eights_private.bracket_forms%rowtype; row_lineage jsonb; born jsonb; code text; new_id text; generation integer; anonymous boolean;
  names jsonb; lineage jsonb; opponent eights_private.bracket_forms%rowtype; is_merge boolean := cardinality(p_parents) > 1; game jsonb; said text;
begin
  select data into game from public.rooms where id = p_room;
  code := coalesce(game->>'code', p_room);
  anonymous := coalesce((game->'settings'->>'anonymousCombatants')::boolean, false);
  perform eights_private.check_new_name(p_room, 'combatant', p_name, rd.id);
  if length(p_name) > 200 or length(p_bio) > 5000 then perform eights_private.fail('invalid', 'This entry is too long.'); end if;
  -- The first parent is the primary one. Its owner keeps the new form, whoever writes it.
  select * into first from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = p_parents[1];
  select max(coalesce((snapshot->>'generation')::integer, 0)) + 1, jsonb_agg(snapshot->'name' order by array_position(rd.entrants, id))
    into generation, names from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = any (p_parents);
  if is_merge then
    born := jsonb_build_object('type', 'merge', 'parentNames', names, 'parentIds', to_jsonb(rd.entrants), 'opponentName', null);
  else
    select f.* into opponent from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant'
      and f.id = any (rd.entrants) and f.id <> p_parents[1];
    born := jsonb_build_object('opponentName', opponent.snapshot->'name', 'opponentId', opponent.id);
  end if;
  born := born || jsonb_build_object('roundNumber', rd.number, 'gameCode', code, 'parentName', first.snapshot->'name');

  select v#>>'{outcome,toId}' into new_id from jsonb_array_elements(rd.superseded) v
    join eights_private.bracket_forms f on f.room_id = p_room and f.kind = 'combatant' and f.id = v#>>'{outcome,toId}'
    where f.parents = p_parents and lower(f.snapshot->>'name') = lower(trim(p_name)) limit 1;
  -- Its bio changed in a later round. A correction here fixes the words of this round, not those.
  if rd.status <> 'live' and rd.bios ? new_id then
    perform eights_private.fix_bio(p_room, new_id, rd.bios->>new_id, p_bio);
    select f.snapshot->>'bio' into p_bio from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant' and f.id = new_id;
  end if;
  if new_id is not null then
    select f.snapshot->>'bio' into said from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant' and f.id = new_id;
    update eights_private.bracket_forms set snapshot = snapshot || jsonb_build_object('name', trim(p_name), 'bio', p_bio, 'bornFrom', born)
      where room_id = p_room and kind = 'combatant' and id = new_id;
    update public.combatants c set name = trim(p_name), bio = case when c.bio = said then p_bio else c.bio end,
      lineage = jsonb_set(c.lineage, '{bornFrom}', born), updated_at = now() where c.id = new_id;
    return new_id;
  end if;

  new_id := gen_random_uuid()::text;
  insert into eights_private.bracket_forms (room_id, kind, id, submitted_by, parents, is_created, is_shown, is_secret, snapshot)
    values (p_room, 'combatant', new_id, first.submitted_by, p_parents, true, true, anonymous, jsonb_strip_nulls(jsonb_build_object(
      'id', new_id, 'name', trim(p_name), 'bio', p_bio, 'ownerId', first.snapshot->'ownerId', 'ownerName', first.snapshot->'ownerName',
      'isBot', first.snapshot->'isBot', 'generation', generation, 'bornFrom', born)));
  if coalesce((first.snapshot->>'isBot')::boolean, false) then return new_id; end if;
  select c.lineage into row_lineage from public.combatants c where c.id = p_parents[1];
  lineage := jsonb_build_object('rootId', coalesce(row_lineage->>'rootId', p_parents[1]), 'parentId', p_parents[1], 'generation', generation, 'bornFrom', born)
    || case when is_merge then jsonb_build_object('coParentIds', to_jsonb(p_parents[2:])) else '{}' end;
  insert into public.combatants (id, name, bio, owner_id, owner_name, lineage)
    values (new_id, trim(p_name), p_bio, first.snapshot->>'ownerId', coalesce(first.snapshot->>'ownerName', ''), lineage);
  insert into public.combatant_groups (combatant_id, group_id, added_by)
    select distinct new_id, group_id, p_actor from public.combatant_groups where combatant_id = any (p_parents);
  return new_id;
end;
$$;

CREATE FUNCTION eights_private.maker_of(p_room text, rd eights_private.bracket_rounds, p_id text) RETURNS text
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
begin
  if p_id is null or p_id <> all (rd.entrants) then perform eights_private.fail('invalid', 'That combatant is not in this round.'); end if;
  return (select snapshot->>'ownerId' from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = p_id);
end;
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

CREATE FUNCTION eights_private.move_player_records(p_old text, p_new text, p_room text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare ballot record; state jsonb;
begin
  if p_old is null or p_new is null or p_old = p_new then return; end if;
  update public.awards a set recipient_id = p_new, updated_at = now()
    where a.recipient_type = 'player' and a.recipient_id = p_old and (p_room is null or (a.scope_type = 'game' and a.scope_id = p_room))
      and not exists (select from public.awards b where b.recipient_type = 'player' and b.recipient_id = p_new
        and b.layer = a.layer and b.scope_id = a.scope_id and b.type = a.type);
  -- A writer still holding a round follows the player, so the same screen can release it.
  delete from eights_private.round_writers w where w.actor = p_old and (p_room is null or w.room_id = p_room)
    and exists (select from eights_private.round_writers v where v.actor = p_new and v.room_id = w.room_id
      and v.round_id = w.round_id and v.editor = w.editor);
  update eights_private.round_writers set actor = p_new where actor = p_old and (p_room is null or room_id = p_room);
  if p_room is not null then return; end if;
  -- An open ballot keeps its own list of voters and of who has voted. Both move with the vote,
  -- as eights_private.link_ballot_voter does. One person cannot hold two places on a ballot.
  for ballot in select id, ballot_state from public.awards where ballot_state->'voters' ? p_old order by id for update loop
    state := ballot.ballot_state;
    if state->'voters' ? p_new then
      raise exception 'Finish voting before combining two ballot participants' using errcode = '22023';
    end if;
    state := jsonb_set(state, '{voters}', ((state->'voters') - p_old) || jsonb_build_object(p_new, state->'voters'->>p_old));
    if state->'lockedVoterIds' ? p_old then
      state := jsonb_set(state, '{lockedVoterIds}', ((state->'lockedVoterIds') - p_old) || to_jsonb(p_new));
    end if;
    update public.awards set ballot_state = state, updated_at = now() where id = ballot.id;
  end loop;
  update public.votes v set voter_id = p_new where v.voter_id = p_old
    and not exists (select from public.votes w where w.voter_id = p_new and w.award_id = v.award_id and w.phase = v.phase);
  update public.arena_reactions r set user_id = p_new where r.user_id = p_old
    and not exists (select from public.arena_reactions s where s.user_id = p_new and s.arena_id = r.arena_id);
  update public.room_invitations set invitee_id = p_new where invitee_id = p_old;
  update public.room_invitations set invited_by = p_new where invited_by = p_old;
  update public.combatant_groups set added_by = p_new where added_by = p_old;
  -- A portrait keeps who submitted it, and its save hands over to whoever now owns the fighter.
end;
$$;

CREATE FUNCTION eights_private.move_withheld(p_guest text, p_actor text) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  update public.combatants c set owner_id = p_actor, owner_name = i.username, updated_at = now()
    from eights_private.withheld_creations w, eights_private.identities i
    where i.id = p_actor and w.kind = 'combatant' and w.id = c.id and c.owner_id = p_guest and p_guest <> p_actor;
  update public.arenas a set owner_id = p_actor, owner_name = i.username, updated_at = now()
    from eights_private.withheld_creations w, eights_private.identities i
    where i.id = p_actor and w.kind = 'arena' and w.id = a.id and a.owner_id = p_guest and p_guest <> p_actor;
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

CREATE FUNCTION eights_private.now_ms() RETURNS bigint
    LANGUAGE sql
    SET search_path TO ''
    AS $$ select floor(extract(epoch from clock_timestamp()) * 1000)::bigint $$;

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

CREATE FUNCTION eights_private.opening_steps(p_opening jsonb) RETURNS text[]
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select case when p_opening->'combatants' <> '[]' then array['combatants'] else '{}' end
    || case when p_opening->'arenas' <> '[]' then array['arenas'] else '{}' end || array['bracket','done']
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

CREATE FUNCTION eights_private.playlist_arenas(p_playlist text, p_actor text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select coalesce(jsonb_agg(distinct jsonb_build_object('id', a.id, 'name', a.name, 'description', a.bio, 'houseRules', nullif(a.rules, ''),
      'tags', a.tags, 'ownerId', a.owner_id, 'ownerName', a.owner_name)), '[]')
  from public.arena_playlists p join public.arena_playlist_slots s on s.playlist_id = p.id join public.arenas a on a.id = s.arena_id
  where p.id::text = p_playlist and (p.status = 'published' or p.owner_id = p_actor)
    and a.id <> all (eights_private.hidden_ids('arena'))
$$;

CREATE FUNCTION eights_private.portrait_access_error(p_token text, p_combatant_id text) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT CASE
    WHEN eights_private.session_identity(p_token) IS NULL THEN 'session'
    WHEN NOT EXISTS (SELECT 1 FROM public.combatants
      WHERE id = p_combatant_id AND owner_id = eights_private.session_identity(p_token)) THEN 'not_owner'
  END
$$;

CREATE FUNCTION eights_private.portrait_conflict(p_combatant_id text, p_expected_version bigint) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT jsonb_build_object('error', 'conflict', 'version', version, 'updatedAt', updated_at)
  FROM (SELECT 1) one LEFT JOIN eights_private.portrait_drawings ON combatant_id = p_combatant_id
  WHERE COALESCE(version, 0) IS DISTINCT FROM p_expected_version
$$;

CREATE FUNCTION eights_private.portrait_needs_review() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare target text; next_revision bigint;
begin
  for target in select s.room_id from eights_private.bracket_slots s where s.kind = 'combatant' and s.entity_id = new.combatant_id
      and s.status in ('submitted','approved') order by s.room_id loop
    select revision + 1 into next_revision from public.rooms where id = target for update;
    -- Read the phase only now. The host may have begun the opening while this waited.
    update eights_private.bracket_slots s set status = 'submitted', changed_revision = next_revision from eights_private.brackets b
      where s.room_id = target and b.room_id = target and coalesce(b.resume_phase, b.phase) = 'draft'
        and s.kind = 'combatant' and s.entity_id = new.combatant_id and s.status in ('submitted','approved');
    if found then perform eights_private.bracket_commit(target); end if;
  end loop;
  return null;
end;
$$;

CREATE FUNCTION eights_private.primary_parent(p_room text, rd eights_private.bracket_rounds, m jsonb) RETURNS text
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
declare found text;
begin
  if m->>'primaryId' is not null then
    perform eights_private.maker_of(p_room, rd, m->>'primaryId');
    return m->>'primaryId';
  end if;
  select id into found from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = any (rd.entrants)
    and is_credited and snapshot->>'ownerId' = m->>'ownerId' order by array_position(rd.entrants, id) limit 1;
  if found is null then perform eights_private.fail('invalid', 'Choose whose combatant leads the merge.'); end if;
  return found;
end;
$$;

CREATE FUNCTION eights_private.publish_championship(p_room text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  game jsonb; b eights_private.brackets%rowtype; final eights_private.bracket_rounds%rowtype; entry record; winner jsonb;
  stats jsonb := '[]'; fighters text[] := '{}'; places text[] := '{}'; lists text[] := '{}'; granted text[] := '{}'; champions text[]; second text; new_id text; version jsonb;
  credit boolean;
begin
  select data into game from public.rooms where id = p_room;
  select * into b from eights_private.brackets where room_id = p_room;
  if exists (select from eights_private.bracket_rounds where room_id = p_room and pending ? 'arena') then
    perform eights_private.fail('invalid', 'Someone is still writing what the arena became. Wait for them or take it back.');
  end if;
  for entry in select key, value from jsonb_each(b.awards) loop
    if entry.value->>'accepted' is distinct from eights_private.ballot_subject(p_room, entry.key) then
      perform eights_private.fail('invalid', 'A correction changed what an award vote was about. Review it before publishing.');
    end if;
    if exists (select from public.awards where id = entry.value->>'awardId' and ballot_state is not null) then
      perform eights_private.fail('invalid', 'Close the open award vote before publishing.');
    end if;
  end loop;

  -- A test game leaves a record but earns nothing.
  credit := not coalesce((game->>'devMode')::boolean, false);
  if credit then
    for final in select * from eights_private.bracket_rounds where room_id = p_room order by number loop
      version := eights_private.show_version(p_room, to_jsonb(final), true);
      perform eights_private.apply_round_stats(version, 1);
      stats := stats || jsonb_build_array(jsonb_build_object('combatants', (select jsonb_agg(jsonb_build_object('id', c->'id')) from jsonb_array_elements(version->'combatants') c),
        'winner', version->'winner', 'draw', version->'draw', 'drawOutcome', version->'drawOutcome', 'merge', version->'merge', 'playerReactions', version->'playerReactions'));
    end loop;
    with active as (
      select entity_id id from eights_private.bracket_slots where room_id = p_room and kind = 'combatant'
      union select outcome->>'toId' from eights_private.bracket_rounds where room_id = p_room
    ), published as (
      update public.combatants c set status = 'published', updated_at = now() from active where c.id = active.id and c.status = 'stashed' returning c.id
    ) select coalesce(array_agg(id), '{}') into fighters from published;
    with active as (
      select arena_id id from eights_private.bracket_rounds where room_id = p_room
      union select arena_evolution->>'toId' from eights_private.bracket_rounds where room_id = p_room
    ), published as (
      update public.arenas a set status = 'published', updated_at = now() from active where a.id = active.id and a.status = 'stashed' returning a.id
    ) select coalesce(array_agg(id), '{}') into places from published;
    if game->'settings'->>'arenaSource' <> 'players' then
      with published as (update public.arena_playlists set status = 'published', updated_at = now()
        where id::text = game->'settings'->>'playlistId' and owner_id = game->>'host' and status = 'stashed' returning id::text)
      select coalesce(array_agg(id), '{}') into lists from published;
    end if;

    select * into final from eights_private.bracket_rounds where room_id = p_room order by number desc limit 1;
    champions := case when final.outcome->>'type' = 'draw' then final.entrants else array[final.advance_id] end;
    if final.outcome->>'type' = 'win' then select id into second from unnest(final.entrants) id where id <> final.outcome->>'winnerId'; end if;
    for entry in select id, 'champion' kind from unnest(champions) id union all select second, 'runner_up' where second is not null loop
      new_id := gen_random_uuid()::text;
      insert into public.awards (id, type, layer, scope_id, scope_type, recipient_type, recipient_id, recipient_name, co_award, awarded_at)
        select new_id, entry.kind, 'game', p_room, 'game', 'combatant', f.id, f.snapshot->>'name', entry.kind = 'champion' and cardinality(champions) > 1, now()
        from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant' and f.id = entry.id;
      granted := granted || new_id;
    end loop;
    for entry in select a.* from eights_private.brackets x, jsonb_each(x.awards) e join public.awards a on a.id = e.value->>'awardId' where x.room_id = p_room loop
      for winner in select value from jsonb_array_elements(entry.result) loop
        if winner->>'id' = entry.result#>>'{0,id}' then
          update public.awards set recipient_id = winner->>'id', recipient_name = winner->>'name', awarded_at = now(), updated_at = now() where id = entry.id;
        else
          new_id := gen_random_uuid()::text;
          insert into public.awards (id, type, layer, scope_id, scope_type, recipient_type, recipient_id, recipient_name, co_award, awarded_at)
            values (new_id, entry.type, 'game', p_room, 'game', entry.recipient_type, winner->>'id', winner->>'name', true, now());
          granted := granted || new_id;
        end if;
      end loop;
    end loop;
  end if;
  -- Exactly what was granted, so an admin correction can take back that and nothing else.
  update eights_private.brackets set phase = 'ended', ended_reason = 'published', ended_at = now(), publication = jsonb_build_object(
    'at', eights_private.now_ms(), 'stats', stats, 'combatants', to_jsonb(fighters), 'arenas', to_jsonb(places), 'playlists', to_jsonb(lists), 'awards', to_jsonb(granted))
    where room_id = p_room;
end;
$$;

CREATE FUNCTION eights_private.publish_completed_game() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare size integer := coalesce((new.data#>>'{settings,rosterSize}')::integer, 8);
begin
  if not (
    eights_private.classic_game_complete(new.data)
    and (
      not eights_private.classic_game_complete(old.data)
      or (new.data->>'phase' = 'ended' and old.data->>'phase' is distinct from 'ended')
    )
  ) then
    return new;
  end if;
  update public.combatants c set status = 'published', updated_at = now() where c.status = 'stashed' and c.id in (
      select f->>'id' from jsonb_each(new.data->'combatants') roster, lateral (select case when jsonb_typeof(roster.value) = 'array' then roster.value else '[]' end list) r,
        jsonb_array_elements(r.list) f where jsonb_array_length(r.list) = size
      union select rd#>>'{evolution,toId}' from jsonb_array_elements(new.data->'rounds') rd
      union select rd#>>'{merge,toId}' from jsonb_array_elements(new.data->'rounds') rd)
    -- A bracket may still be keeping one of these secret.
    and not exists (select from eights_private.bracket_forms f where f.kind = 'combatant' and f.id = c.id and f.is_secret)
    and not exists (select from eights_private.withheld_creations w where w.kind = 'combatant' and w.id = c.id);
  update public.arenas a set status = 'published', updated_at = now() where a.status = 'stashed'
    and a.id in (select rd#>>'{arena,id}' from jsonb_array_elements(new.data->'rounds') rd)
    and not exists (select from eights_private.bracket_forms f where f.kind = 'arena' and f.id = a.id and f.is_secret)
    and not exists (select from eights_private.withheld_creations w where w.kind = 'arena' and w.id = a.id);
  if new.data#>>'{settings,arenaMode}' = 'playlist' then
    update public.arena_playlists set status = 'published', updated_at = now() where status = 'stashed'
      and id::text = new.data#>>'{settings,arenaConfig,playlistId}' and owner_id = new.data->>'host';
  end if;
  return new;
end;
$$;

CREATE FUNCTION eights_private.record_result(p_room text, p_round text, p jsonb, p_author text, p_revision boolean DEFAULT false, p_correcting boolean DEFAULT false) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  rd eights_private.bracket_rounds%rowtype; settings jsonb; o jsonb; winner text; next_id text; primary_id text; is_final boolean; wrote jsonb; original text;
begin
  select * into rd from eights_private.bracket_rounds where id = p_round and room_id = p_room;
  select data->'settings' into settings from public.rooms where id = p_room;
  is_final := not exists (select from eights_private.bracket_rounds where room_id = p_room and stage > rd.stage);
  if (case when p->>'winnerId' is not null then 1 else 0 end) + (case when p->'draw' = 'true' then 1 else 0 end)
     + (case when jsonb_typeof(p->'merge') = 'object' then 1 else 0 end) <> 1 then
    perform eights_private.fail('invalid', 'Choose one result for this round.');
  end if;
  if p->>'winnerId' is not null then
    winner := p->>'winnerId';
    if winner <> all (rd.entrants) then perform eights_private.fail('stale_round', 'That combatant is not in this round.'); end if;
    o := jsonb_build_object('type', 'win', 'winnerId', winner); next_id := winner;
    wrote := p->'evolution';
    if jsonb_typeof(wrote) = 'object' then
      if not (settings->>'allowEvolutions')::boolean then perform eights_private.fail('not_allowed', 'Evolutions are off in this bracket.'); end if;
      next_id := eights_private.make_form(p_room, rd, array[winner], wrote->>'name', coalesce(nullif(trim(wrote->>'bio'), ''),
        (select snapshot->>'bio' from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = winner), ''), p_author);
      o := o || jsonb_build_object('toId', next_id, 'authorId', p_author);
    end if;
  elsif p->'draw' = 'true' then
    if not is_final then perform eights_private.fail('invalid', 'Only the final can end in a draw. Choose a winner or merge them.'); end if;
    o := jsonb_build_object('type', 'draw'); next_id := null;
  else
    if not (settings->>'allowMerges')::boolean then perform eights_private.fail('not_allowed', 'Merges are off in this bracket.'); end if;
    wrote := p->'merge';
    primary_id := eights_private.primary_parent(p_room, rd, wrote);
    next_id := eights_private.make_form(p_room, rd, array[primary_id] || array_remove(rd.entrants, primary_id),
      wrote->>'name', coalesce(trim(wrote->>'bio'), ''), p_author);
    o := jsonb_build_object('type', 'merge', 'primaryId', primary_id, 'toId', next_id, 'authorId', p_author,
      'note', nullif(left(trim(coalesce(wrote->>'mergeNote', '')), 1000), ''));
  end if;
  -- A host who records the same form again does not become its writer.
  if p_correcting and o ? 'authorId' then
    select v#>>'{outcome,authorId}' into original from jsonb_array_elements(rd.superseded) v where v#>>'{outcome,toId}' = next_id limit 1;
    o := o || jsonb_build_object('authorId', coalesce(original, p_author));
  end if;
  update eights_private.bracket_rounds set status = 'resolved', outcome = o, advance_id = next_id, pending = pending - 'evolution' - 'merge',
    resolved_at = eights_private.now_ms(), is_revision = p_revision where id = p_round;
end;
$$;

CREATE FUNCTION eights_private.refresh_ballot_names(p_room text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare entry record; names jsonb;
begin
  for entry in select key, value->>'awardId' id from eights_private.brackets b, jsonb_each(b.awards) where b.room_id = p_room loop
    select jsonb_object_agg(n->>'id', n->'name') into names from jsonb_array_elements(eights_private.ballot_nominees(p_room, entry.key)) n;
    if names is null then continue; end if;
    update public.awards a set result = fresh.result, ballot_state = fresh.state, updated_at = now() from (
      select id, case when result is not null then eights_private.rename_choices(result, names) end result,
        case when ballot_state is not null then ballot_state || case when ballot_state ? 'nominees' then jsonb_build_object('nominees', eights_private.rename_choices(ballot_state->'nominees', names)) else '{}' end
          || case when ballot_state ? 'runoffPool' then jsonb_build_object('runoffPool', eights_private.rename_choices(ballot_state->'runoffPool', names)) else '{}' end end state
      from public.awards where id = entry.id) fresh
      where a.id = fresh.id and (a.result is distinct from fresh.result or a.ballot_state is distinct from fresh.state);
    update public.votes set nominee_name = names->>nominee_id where award_id = entry.id and names ? nominee_id and nominee_name <> names->>nominee_id;
  end loop;
end;
$$;

CREATE FUNCTION eights_private.refuse_bracket(p_room_id text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if exists (select from public.rooms where id = p_room_id and data->>'mode' = 'brackets') then
    raise exception 'A bracket publishes with its championship' using errcode = '42501';
  end if;
end;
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

CREATE FUNCTION eights_private.release_slot(p_slot text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare s eights_private.bracket_slots%rowtype; was_created boolean;
begin
  select * into s from eights_private.bracket_slots where id = p_slot;
  if s.entity_id is null then return; end if;
  delete from eights_private.bracket_forms where room_id = s.room_id and kind = s.kind and id = s.entity_id returning is_created into was_created;
  if was_created and s.kind = 'combatant' then
    update public.combatants set source = 'created', updated_at = now() where id = s.entity_id and status = 'stashed';
  end if;
  update eights_private.bracket_slots set entity_id = null, submitted_by = null where id = p_slot;
end;
$$;

CREATE FUNCTION eights_private.relink_all_brackets(p_old text, p_new text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare target text;
begin
  for target in select b.room_id from eights_private.brackets b order by b.room_id loop
    if exists (select from public.rooms where id = target and position(to_jsonb(p_old)::text in data::text) > 0)
       or exists (select from eights_private.bracket_forms where room_id = target and (submitted_by = p_old or snapshot->>'ownerId' = p_old))
       or exists (select from eights_private.bracket_slots where room_id = target and p_old in (assignee, submitted_by))
       or exists (select from eights_private.bracket_work w join eights_private.bracket_slots s on s.id = w.slot_id where s.room_id = target and w.author = p_old)
       or exists (select from eights_private.bracket_requests where room_id = target and actor = p_old)
       or exists (select from eights_private.bracket_rounds r where r.room_id = target and position(to_jsonb(p_old)::text in to_jsonb(r)::text) > 0) then
      perform eights_private.bracket_relink(target, p_old, p_new);
      perform eights_private.bracket_commit(target, false);
    end if;
  end loop;
end;
$$;

CREATE FUNCTION eights_private.rename_choices(p_list jsonb, p_names jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select coalesce(jsonb_agg(case when p_names ? (c->>'id') then c || jsonb_build_object('name', p_names->(c->>'id')) else c end order by n), '[]')
  from jsonb_array_elements(p_list) with ordinality l(c, n)
$$;

CREATE FUNCTION eights_private.reopen_bios() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  new.bios := '{}';
  return new;
end;
$$;

CREATE FUNCTION eights_private.replace_identity_references(p_value jsonb, p_old text, p_new text, p_context text DEFAULT ''::text) RETURNS jsonb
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

CREATE FUNCTION eights_private.replace_room_identity(p_value jsonb, p_old text, p_new text, p_context text DEFAULT ''::text) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
declare result jsonb := eights_private.replace_identity_references(p_value, p_old, p_new, p_context); seated boolean;
begin
  if p_context <> '' or jsonb_typeof(result) is distinct from 'object' then return result; end if;
  -- Each handoff names who gave the game and who took it.
  if jsonb_typeof(result->'hostTransitions') = 'array' then
    result := jsonb_set(result, '{hostTransitions}', (select coalesce(jsonb_agg(case when jsonb_typeof(h) = 'object' then h
        || case when h->>'from' = p_old then jsonb_build_object('from', p_new) else '{}' end
        || case when h->>'to' = p_old then jsonb_build_object('to', p_new) else '{}' end else h end order by n), '[]')
      from jsonb_array_elements(result->'hostTransitions') with ordinality x(h, n)));
  end if;
  if jsonb_typeof(result->'spectators') is distinct from 'array' then return result; end if;
  seated := jsonb_typeof(result->'players') = 'array' and result->'players' @> jsonb_build_array(jsonb_build_object('id', p_new));
  return jsonb_set(result, '{spectators}', (
    select coalesce(jsonb_agg(s order by n), '[]') from jsonb_array_elements(result->'spectators') with ordinality x(s, n)
    where s->>'id' is distinct from p_new
      or (not seated and n = (select min(m) from jsonb_array_elements(result->'spectators') with ordinality y(t, m) where t->>'id' = p_new))));
end;
$$;

CREATE FUNCTION eights_private.retire_ballot(p_room text, p_type text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare old_id text;
begin
  select awards->p_type->>'awardId' into old_id from eights_private.brackets where room_id = p_room;
  if old_id is null then return; end if;
  update eights_private.brackets set awards = awards - p_type, award_history = award_history || jsonb_build_array(jsonb_build_object(
      'award', (select to_jsonb(a) from public.awards a where a.id = old_id),
      'votes', (select coalesce(jsonb_agg(to_jsonb(v)), '[]') from public.votes v where v.award_id = old_id), 'replacedAt', now())) where room_id = p_room;
  delete from public.votes where award_id = old_id;
  delete from public.awards where id = old_id;
end;
$$;

CREATE FUNCTION eights_private.reveal(p_kind text, p_id text) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  update eights_private.bracket_forms set is_secret = false where kind = p_kind and id = p_id and is_secret;
  delete from eights_private.withheld_creations where kind = p_kind and id = p_id;
$$;

CREATE FUNCTION eights_private.reveal_classic_use() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare actor text := public.eights_current_actor(); hidden record;
begin
  if actor is null then return null; end if;
  for hidden in
    select kind, id from eights_private.bracket_forms where is_secret and snapshot->>'ownerId' = actor
    union
    select w.kind, w.id from eights_private.withheld_creations w
      left join public.combatants c on w.kind = 'combatant' and c.id = w.id
      left join public.arenas a on w.kind = 'arena' and a.id = w.id
      where coalesce(c.owner_id, a.owner_id) = actor
  loop
    if eights_private.classic_uses(new.data, hidden.kind, hidden.id, actor) then
      perform eights_private.reveal(hidden.kind, hidden.id);
    end if;
  end loop;
  return null;
end;
$$;

CREATE FUNCTION eights_private.reveal_published() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform eights_private.reveal(tg_argv[0], new.id);
  return null;
end;
$$;

CREATE FUNCTION eights_private.reword(p_room text, p_kind text, p_id text, p jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare w jsonb := eights_private.clean_work(p); form record; born jsonb;
begin
  if trim(w->>'name') = '' then perform eights_private.fail('invalid', 'Give it a name first.'); end if;
  update eights_private.bracket_forms set snapshot = snapshot || jsonb_build_object('name', trim(w->>'name'))
      || case when p_kind = 'combatant' then case when p ? 'bio' then jsonb_build_object('bio', w->'bio') else '{}' end
      else case when p ? 'bio' then jsonb_build_object('description', w->'bio') else '{}' end
        || case when p ? 'houseRules' then jsonb_build_object('houseRules', nullif(w->>'houseRules', '')) else '{}' end end
    where room_id = p_room and kind = p_kind and id = p_id and is_shown;
  if not found then perform eights_private.fail('invalid', 'That entry is not in this bracket.'); end if;
  if p_kind = 'arena' then
    update public.arenas a set name = trim(w->>'name'), bio = case when p ? 'bio' then w->>'bio' else a.bio end,
        rules = case when p ? 'houseRules' then w->>'houseRules' else a.rules end, updated_at = now()
      from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'arena' and f.id = p_id and f.is_created and a.id = p_id and a.status = 'stashed';
    return;
  end if;
  update public.combatants c set name = trim(w->>'name'), bio = case when p ? 'bio' then w->>'bio' else c.bio end, updated_at = now()
    from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant' and f.id = p_id and f.is_created and c.id = p_id and c.status = 'stashed';
  -- Origin stories made in this bracket quote the name.
  for form in select * from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and parents <> '{}' loop
    born := form.snapshot->'bornFrom';
    if born->>'opponentId' = p_id then born := born || jsonb_build_object('opponentName', trim(w->>'name')); end if;
    if form.parents[1] = p_id then born := born || jsonb_build_object('parentName', trim(w->>'name')); end if;
    if born ? 'parentIds' then
      born := born || jsonb_build_object('parentNames', (select jsonb_agg(case when id = p_id then to_jsonb(trim(w->>'name')) else born->'parentNames'->(n::integer - 1) end order by n)
        from jsonb_array_elements_text(born->'parentIds') with ordinality parent(id, n)));
    end if;
    if born is distinct from form.snapshot->'bornFrom' then
      update eights_private.bracket_forms set snapshot = jsonb_set(snapshot, '{bornFrom}', born) where room_id = p_room and kind = 'combatant' and id = form.id;
      update public.combatants set lineage = jsonb_set(lineage, '{bornFrom}', born), updated_at = now() where id = form.id and status = 'stashed';
    end if;
  end loop;
end;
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

CREATE FUNCTION eights_private.round_resolved(p_round jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT COALESCE(p_round->'winner', 'null') <> 'null' OR COALESCE(p_round->'draw', 'null') NOT IN ('null', 'false')
$$;

CREATE FUNCTION eights_private.round_result(p_round jsonb, p_combatant_id text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT CASE
    WHEN p_round IS NULL OR p_combatant_id IS NULL THEN NULL
    WHEN p_round#>>'{winner,id}' IS NOT NULL THEN
      CASE WHEN p_round#>>'{winner,id}' = p_combatant_id THEN 'win' ELSE 'loss' END
    WHEN jsonb_typeof(p_round->'merge') = 'object' THEN
      CASE
        WHEN jsonb_typeof(p_round->'merge'->'fromIds') = 'array' THEN
          CASE WHEN p_round->'merge'->'fromIds' ? p_combatant_id THEN 'win' ELSE NULL END
        WHEN jsonb_typeof(p_round->'draw'->'combatantIds') = 'array' THEN
          CASE WHEN p_round->'draw'->'combatantIds' ? p_combatant_id THEN 'win' ELSE NULL END
        ELSE 'win'
      END
    WHEN p_round->'draw' = 'true'::jsonb THEN
      CASE WHEN p_round->>'drawOutcome' = 'all_advance' THEN 'win' ELSE 'draw' END
    WHEN jsonb_typeof(p_round->'draw') = 'object' THEN
      CASE
        WHEN jsonb_typeof(p_round->'draw'->'combatantIds') = 'array' AND p_round->'draw'->'combatantIds' ? p_combatant_id THEN
          CASE WHEN p_round->>'drawOutcome' = 'all_advance' THEN 'win' ELSE 'draw' END
        ELSE 'loss'
      END
    ELSE NULL
  END
$$;

CREATE FUNCTION eights_private.save_room_authorized(p_id text, p_data jsonb, p_expected_revision bigint DEFAULT NULL::bigint) RETURNS bigint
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

CREATE FUNCTION eights_private.set_opening(p_room text, p_step text, p_index integer) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare o jsonb; steps text[]; place integer;
begin
  select opening into o from eights_private.brackets where room_id = p_room;
  steps := eights_private.opening_steps(o);
  place := array_position(steps, p_step);
  update eights_private.brackets set phase = case when p_step = 'done' then 'play' else 'opening' end, opening = o || jsonb_build_object(
    'step', p_step, 'index', p_index, 'total', case when p_step in ('combatants','arenas') then jsonb_array_length(o->p_step) else 1 end)
    where room_id = p_room;
  update eights_private.bracket_forms f set is_shown = true
    from unnest(array['combatants','arenas']) list(name), jsonb_array_elements_text(o->list.name) with ordinality seen(id, n)
    where f.room_id = p_room and f.kind = case list.name when 'combatants' then 'combatant' else 'arena' end and f.id = seen.id
      and not f.is_shown and (array_position(steps, list.name) < place or (list.name = p_step and seen.n <= p_index));
end;
$$;

CREATE FUNCTION eights_private.show_arena(p_room text, p_id text) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select jsonb_build_object('id', f.id, 'name', f.snapshot->'name', 'description', f.snapshot->'description',
    'houseRules', f.snapshot->'houseRules', 'tags', coalesce(f.snapshot->'tags', '[]'))
  from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'arena' and f.id = p_id
$$;

CREATE FUNCTION eights_private.show_championship(p_room text) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
declare rd eights_private.bracket_rounds%rowtype; b eights_private.brackets%rowtype; champions text[]; runner_up text;
begin
  select * into b from eights_private.brackets where room_id = p_room;
  select * into rd from eights_private.bracket_rounds where room_id = p_room order by number desc limit 1;
  if rd.outcome->>'type' = 'draw' then champions := rd.entrants;
  else champions := array[rd.advance_id]; end if;
  if rd.outcome->>'type' = 'win' then
    select id into runner_up from unnest(rd.entrants) id where id <> rd.outcome->>'winnerId';
  end if;
  return jsonb_build_object(
    'champions', (select jsonb_agg(eights_private.show_combatant(p_room, id) order by n) from unnest(champions) with ordinality c(id, n)),
    'runnerUp', eights_private.show_combatant(p_room, runner_up),
    'awards', (select coalesce(jsonb_agg(jsonb_build_object('type', key, 'awardId', value->'awardId',
        'flagged', value->>'accepted' is distinct from eights_private.ballot_subject(p_room, key)) order by key), '[]')
      from jsonb_each(b.awards)),
    'publishedAt', case when b.ended_reason = 'published' then b.publication->'at' end);
end;
$$;

CREATE FUNCTION eights_private.show_combatant(p_room text, p_id text, p_private boolean DEFAULT false) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select jsonb_strip_nulls(jsonb_build_object('id', f.id, 'name', f.snapshot->'name', 'bio', f.snapshot->'bio',
      'portrait', (select to_jsonb(p) - 'submitted_by' - 'width' - 'height' from public.combatant_portraits p
        where p.combatant_id = f.id and p.removed_at is null order by p.submitted_at desc limit 1)))
    -- Lineage from before this bracket would mark an old favorite, so it waits for the credit.
    || case when p_private or f.is_credited or f.parents <> '{}' then
      jsonb_strip_nulls(jsonb_build_object('generation', f.snapshot->'generation', 'bornFrom', f.snapshot->'bornFrom')) else '{}' end
    || case when p_private or f.is_credited then jsonb_strip_nulls(jsonb_build_object(
      'ownerId', f.snapshot->'ownerId', 'ownerName', f.snapshot->'ownerName', 'isBot', f.snapshot->'isBot',
      'submittedBy', f.submitted_by, 'submittedByName', eights_private.bracket_player_name(p_room, f.submitted_by))) else '{}' end
  from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant' and f.id = p_id
$$;

CREATE FUNCTION eights_private.show_version(p_room text, v jsonb, p_private boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
declare
  result jsonb; o jsonb := v->'outcome'; settled boolean := v->>'status' = 'resolved';
  blind boolean; formed eights_private.bracket_forms%rowtype; parent eights_private.bracket_forms%rowtype;
  evolved jsonb := v->'arena_evolution'; pending jsonb := coalesce(v->'pending', '{}'); others jsonb;
begin
  select coalesce((data->'settings'->>'blindVoting')::boolean, false) into blind from public.rooms where id = p_room;
  -- Blind picks open once every voter has chosen or the round has a result.
  blind := blind and not settled and not p_private and exists (
    select from eights_private.bracket_voters(p_room) voter where not (v->'picks' ? voter.id));
  select jsonb_build_object(
    'combatants', coalesce(jsonb_agg(eights_private.as_told(eights_private.show_combatant(p_room, id, p_private), v->'bios') order by n), '[]'),
    'arena', eights_private.show_arena(p_room, v->>'arena_id'),
    'voteNumber', v->'vote_number', 'playerReactions', v->'reactions', 'chat', v->'chat',
    'createdAt', v->'started_at', 'isRevision', v->'is_revision', 'winner', null) into result
    from jsonb_array_elements_text(v->'entrants') with ordinality e(id, n);
  if blind then
    result := result || jsonb_build_object('pickedCount', (select count(*) from jsonb_object_keys(v->'picks')));
  else
    result := result || jsonb_build_object('picks', v->'picks', 'priorVotes', v->'prior_votes');
  end if;

  if evolved <> 'null' then
    select * into formed from eights_private.bracket_forms where room_id = p_room and kind = 'arena' and id = evolved->>'toId';
    result := result || jsonb_build_object('arenaEvolution', jsonb_build_object(
      'fromId', v->'arena_id', 'fromName', result#>'{arena,name}', 'toId', formed.id, 'toName', formed.snapshot->'name',
      'toBio', formed.snapshot->'description', 'toRules', formed.snapshot->'houseRules', 'authorId', evolved->'authorId',
      'authorName', eights_private.bracket_player_name(p_room, evolved->>'authorId'),
      'variantId', formed.id, 'variantName', formed.snapshot->'name', 'snapshot', eights_private.show_arena(p_room, formed.id)));
  end if;
  if pending ? 'arena' then
    result := result || jsonb_build_object('arenaEvolutionPending', pending->'arena');
  end if;

  if not settled then
    -- Naming the writer would name the maker, so a request to "its maker" stays a reference.
    if pending ? 'evolution' then result := result || jsonb_build_object('evolutionPending',
      (pending->'evolution') - case when pending->'evolution' ? 'writerOf' then 'writerId' else '' end); end if;
    if pending ? 'merge' then result := result || jsonb_build_object('mergePending',
      (pending->'merge') - case when pending->'merge' ? 'writerOf' then 'writerId' else '' end); end if;
    return result;
  end if;

  result := result || jsonb_build_object('resolvedAt', v->'resolved_at', 'serverResolvedAt', v->'resolved_at');
  if o->>'type' = 'win' then
    result := result || jsonb_build_object('winner', eights_private.as_told(eights_private.show_combatant(p_room, o->>'winnerId', p_private), v->'bios'));
    if o->>'toId' is not null then
      select * into formed from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = o->>'toId';
      result := result || jsonb_build_object('evolution', jsonb_build_object(
        'fromId', o->'winnerId', 'fromName', result#>'{winner,name}',
        'toId', formed.id, 'toName', formed.snapshot->'name', 'toBio', coalesce(v->'bios'->formed.id, formed.snapshot->'bio'))
        || case when p_private or formed.is_credited then jsonb_build_object(
          'ownerId', formed.snapshot->'ownerId', 'ownerName', formed.snapshot->'ownerName', 'authorId', o->'authorId',
          'authorName', eights_private.bracket_player_name(p_room, o->>'authorId')) else '{}' end);
    end if;
  else
    result := result || jsonb_build_object('draw', jsonb_build_object('combatantIds', v->'entrants'),
      'drawOutcome', case when o->>'type' = 'merge' then 'all_advance' else 'no_advance' end);
    if o->>'type' = 'merge' then
      select * into formed from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = o->>'toId';
      select jsonb_build_object('coOwnerIds', jsonb_agg(f.snapshot->'ownerId'), 'coOwnerNames', jsonb_agg(f.snapshot->'ownerName'))
        into others from eights_private.bracket_forms f
        where f.room_id = p_room and f.kind = 'combatant' and v->'entrants' ? f.id and f.id <> o->>'primaryId';
      result := result || jsonb_build_object('merge', jsonb_build_object('fromIds', v->'entrants',
        'fromNames', (select jsonb_agg(c->'name') from jsonb_array_elements(result->'combatants') c),
        'primaryId', o->'primaryId', 'toId', formed.id, 'toName', formed.snapshot->'name', 'toBio', coalesce(v->'bios'->formed.id, formed.snapshot->'bio'),
        'mergeNote', o->'note')
        || case when p_private or formed.is_credited then others || jsonb_build_object(
          'primaryOwnerId', formed.snapshot->'ownerId', 'primaryOwnerName', formed.snapshot->'ownerName', 'authorId', o->'authorId',
          'authorName', eights_private.bracket_player_name(p_room, o->>'authorId')) else '{}' end);
    end if;
  end if;
  return result;
end;
$$;

CREATE FUNCTION eights_private.stamp_round_results() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE stamp jsonb := jsonb_build_object('serverResolvedAt', floor(extract(epoch FROM clock_timestamp()) * 1000));
DECLARE rounds jsonb;
BEGIN
  IF jsonb_typeof(NEW.data->'rounds') IS DISTINCT FROM 'array' THEN RETURN NEW; END IF;
  SELECT jsonb_agg((r.round - 'serverResolvedAt') || CASE
      WHEN NOT eights_private.round_resolved(r.round) THEN '{}'
      WHEN NOT eights_private.round_resolved(before.round) THEN stamp
      WHEN before.round ? 'serverResolvedAt' THEN jsonb_build_object('serverResolvedAt', before.round->'serverResolvedAt')
      ELSE '{}' END ORDER BY r.n)
    INTO rounds
    FROM jsonb_array_elements(NEW.data->'rounds') WITH ORDINALITY r(round, n)
    LEFT JOIN LATERAL (
      SELECT o.round FROM jsonb_array_elements(CASE jsonb_typeof(OLD.data->'rounds') WHEN 'array' THEN OLD.data->'rounds' ELSE '[]' END)
        WITH ORDINALITY o(round, n)
      WHERE COALESCE(o.round->>'id', o.n::text) = COALESCE(r.round->>'id', r.n::text) LIMIT 1
    ) before ON true;
  NEW.data := jsonb_set(NEW.data, '{rounds}', COALESCE(rounds, '[]'));
  RETURN NEW;
END;
$$;

CREATE FUNCTION eights_private.stash_bracket_combatant() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update public.combatants set source = 'bracket' where id = new.id and source = 'game';
  return null;
end;
$$;

CREATE FUNCTION eights_private.stash_undone_forms() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update public.combatants c set status = 'stashed', updated_at = now() where c.status = 'published' and c.id in (
      select form from jsonb_array_elements(old.data->'rounds') rd, unnest(array[rd#>>'{evolution,toId}', rd#>>'{merge,toId}']) form
      except select form from jsonb_array_elements(new.data->'rounds') rd, unnest(array[rd#>>'{evolution,toId}', rd#>>'{merge,toId}']) form)
    and c.wins + c.losses + c.draws = 0 and not eights_private.in_finished_game('combatant', c.id, new.id);
  return new;
end;
$$;

CREATE FUNCTION eights_private.swap_bio(p_bios jsonb, p_id text, p_old text, p_new text) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select case when p_bios->>p_id = p_old then p_bios || jsonb_build_object(p_id, p_new) else p_bios end
$$;

CREATE FUNCTION eights_private.sync_room_round_stats() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE old_round jsonb; new_round jsonb; i integer; n integer;
BEGIN
  IF NEW.data->>'devMode' = 'true' THEN RETURN NEW; END IF;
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

CREATE FUNCTION eights_private.trash_portrait_file() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  INSERT INTO eights_private.portrait_trash (bucket, path)
    VALUES (TG_ARGV[0], to_jsonb(OLD)->>TG_ARGV[1]) ON CONFLICT DO NOTHING;
  RETURN NULL;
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

CREATE FUNCTION eights_private.withhold_creation() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into eights_private.withheld_creations (kind, id, room_id) values (old.kind, old.id, old.room_id)
    on conflict (kind, id) do update set room_id = excluded.room_id;
  return null;
end;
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

CREATE FUNCTION public.eights_admin_end_bracket(p_room_id text, p_revision bigint) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare room public.rooms%rowtype;
begin
  select * into room from public.rooms where id = p_room_id for update;
  if room.data->>'mode' is distinct from 'brackets' or room.data->>'phase' = 'ended' then raise exception 'This bracket cannot be ended' using errcode = '22023'; end if;
  if room.revision is distinct from p_revision then raise exception 'Game changed; refresh and try again' using errcode = '40001'; end if;
  if exists (select from eights_private.brackets where room_id = p_room_id) then
    perform eights_private.bracket_end_action(p_room_id, 'end_early');
    perform eights_private.bracket_commit(p_room_id);
    return;
  end if;
  perform set_config('eights.bracket_write', 'on', true);
  update public.rooms set data = data || '{"phase":"ended","endedEarly":true,"endedByAdmin":true}', updated_at = now() where id = p_room_id;
  perform set_config('eights.bracket_write', 'off', true);
end;
$$;

CREATE FUNCTION public.eights_admin_link_guest(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare room public.rooms%rowtype; rewritten jsonb;
begin
  perform eights_private.hold_identities(array[p_guest_id, p_user_id], true);
  perform set_config('eights.identity_rewrite', 'on', true);
  -- Every room that names the guest, locked once in one order, as an account merge does.
  perform 1 from public.rooms r where position(to_jsonb(p_guest_id)::text in r.data::text) > 0 order by r.id for update;
  perform set_config('eights.bracket_write', 'on', true);
  perform eights_private.classic_admin_link_guest(p_guest_id, p_user_id, p_owner_name, p_room_updates);
  -- The checked history covers the games the guest played. A Classic room they only watched,
  -- or left before it began, is rewritten here from its locked row.
  for room in select * from public.rooms r where position(to_jsonb(p_guest_id)::text in r.data::text) > 0
      and not exists (select from eights_private.brackets b where b.room_id = r.id) order by r.id loop
    rewritten := eights_private.replace_room_identity(room.data, p_guest_id, p_user_id);
    update public.rooms set data = rewritten, updated_at = now() where id = room.id and data is distinct from rewritten;
  end loop;
  perform set_config('eights.bracket_write', 'off', true);
  perform eights_private.relink_all_brackets(p_guest_id, p_user_id);
  perform eights_private.move_player_records(p_guest_id, p_user_id);
  perform set_config('eights.identity_rewrite', 'off', true);
end;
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

CREATE FUNCTION public.eights_admin_merge_users(p_drop_id text, p_keep_id text, p_room_updates jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare room public.rooms%rowtype; kept_name text; rewritten jsonb;
begin
  perform eights_private.hold_identities(array[p_drop_id, p_keep_id], true);
  perform set_config('eights.identity_rewrite', 'on', true);
  select username into kept_name from public.users where id = p_keep_id;
  if p_drop_id is null or p_keep_id is null or p_drop_id = p_keep_id or jsonb_typeof(p_room_updates) is distinct from 'array' or kept_name is null then
    raise exception 'Invalid accounts or room updates' using errcode = '22023';
  end if;
  -- Someone can join or change a room while this waits for its lock, so every check reads the
  -- locked row. Rooms the browser left out are checked too, and brackets before they relink.
  for room in select * from public.rooms r where position(to_jsonb(p_drop_id)::text in r.data::text) > 0
      or r.id in (select value->>'id' from jsonb_array_elements(p_room_updates)) order by r.id for update loop
    if room.data->'players' @> jsonb_build_array(jsonb_build_object('id', p_drop_id))
        and room.data->'players' @> jsonb_build_array(jsonb_build_object('id', p_keep_id)) then
      raise exception 'Both accounts played in the same game; their records need separate review' using errcode = '22023';
    end if;
    continue when exists (select from eights_private.brackets where room_id = room.id);
    if room.data->>'mode' is distinct from 'brackets' and exists (select from jsonb_array_elements(p_room_updates) item
        where item->>'id' = room.id and (item#>>'{data,_revision}')::bigint <> room.revision) then
      raise exception 'A room changed; refresh and try again' using errcode = '40001';
    end if;
    -- A lobby cancelled before its draft has no bracket to relink and is closed to other changes.
    perform set_config('eights.bracket_write', 'on', true);
    if position(to_jsonb(p_drop_id)::text in room.data::text) > 0 then
      rewritten := eights_private.replace_room_identity(room.data, p_drop_id, p_keep_id);
      update public.rooms set data = rewritten, updated_at = now() where id = room.id and data is distinct from rewritten;
    end if;
    perform set_config('eights.bracket_write', 'off', true);
  end loop;
  update public.combatants set owner_id = p_keep_id, owner_name = kept_name, updated_at = now() where owner_id = p_drop_id;
  update public.arenas set owner_id = p_keep_id, owner_name = kept_name, updated_at = now() where owner_id = p_drop_id;
  update public.groups set owner_id = p_keep_id, owner_name = kept_name, updated_at = now() where owner_id = p_drop_id;
  update public.arena_playlists set owner_id = p_keep_id, owner_name = kept_name, updated_at = now() where owner_id = p_drop_id;
  update public.seasons set owner_id = p_keep_id, owner_name = kept_name, updated_at = now() where owner_id = p_drop_id;
  update public.leagues set owner_id = p_keep_id, owner_name = kept_name, updated_at = now() where owner_id = p_drop_id;
  perform eights_private.relink_all_brackets(p_drop_id, p_keep_id);
  perform eights_private.move_player_records(p_drop_id, p_keep_id);
  delete from public.users where id = p_drop_id;
  -- Its PIN and open sessions go too. Otherwise the person could sign in to an empty account.
  delete from eights_private.identities where id = p_drop_id;
  perform set_config('eights.identity_rewrite', 'off', true);
end;
$$;

CREATE FUNCTION public.eights_admin_reopen_bracket(p_room_id text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare b eights_private.brackets%rowtype; round jsonb; made record; heir text;
begin
  -- Lock this room before the publication lock, matching bracket_act and hold_publication.
  perform 1 from public.rooms where id = p_room_id for update;
  perform pg_advisory_xact_lock(hashtextextended('publication', 0));
  select * into b from eights_private.brackets where room_id = p_room_id;
  if b.phase is distinct from 'ended' then raise exception 'This bracket is not ended' using errcode = '22023'; end if;
  if b.ended_reason = 'early' then perform eights_private.bracket_end_action(p_room_id, 'reopen');
  else
    for round in select value from jsonb_array_elements(b.publication->'stats') loop perform eights_private.apply_round_stats(round, -1); end loop;
    for made in select 'combatant' kind, 'combatants' list, value id from jsonb_array_elements_text(b.publication->'combatants')
        union all select 'arena', 'arenas', value from jsonb_array_elements_text(b.publication->'arenas')
        union all select 'playlist', 'playlists', value from jsonb_array_elements_text(b.publication->'playlists') loop
      select x.room_id into heir from eights_private.brackets x join eights_private.finished_games_with(made.kind, made.id, p_room_id) g on g = x.room_id
        where x.ended_reason = 'published' order by x.ended_at, x.room_id limit 1;
      update eights_private.brackets x set publication = jsonb_set(x.publication, array[made.list], (x.publication->made.list) || to_jsonb(made.id))
        where x.room_id = heir and not x.publication->made.list ? made.id;
    end loop;
    update public.combatants set status = 'stashed', updated_at = now() where b.publication->'combatants' ? id and status = 'published'
      and not eights_private.in_finished_game('combatant', id, p_room_id);
    update public.arenas set status = 'stashed', updated_at = now() where b.publication->'arenas' ? id and status = 'published'
      and not eights_private.in_finished_game('arena', id, p_room_id);
    update public.arena_playlists set status = 'stashed', updated_at = now() where b.publication->'playlists' ? id::text and status = 'published'
      and not eights_private.in_finished_game('playlist', id::text, p_room_id);
    delete from public.awards where b.publication->'awards' ? id;
    update public.awards set recipient_id = null, recipient_name = null, awarded_at = null, updated_at = now()
      where id in (select value->>'awardId' from jsonb_each(b.awards));
    update eights_private.brackets set phase = 'review', ended_reason = null, ended_at = null, publication = null,
      award_history = award_history || jsonb_build_array(jsonb_build_object('publication', b.publication, 'reopenedAt', now())) where room_id = p_room_id;
  end if;
  perform eights_private.bracket_commit(p_room_id);
end;
$$;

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

CREATE FUNCTION public.eights_bracket_act(p_room_id text, p_action text, p_payload jsonb, p_request_id uuid, p_expected_revision bigint) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if p_action = 'spectate' then perform eights_private.hold_identities(array[public.eights_current_actor()]); end if;
  return eights_private.bracket_act(p_room_id, p_action, p_payload, p_request_id, p_expected_revision);
end;
$$;

CREATE FUNCTION public.eights_bracket_preview(p_room_id text, p_payload jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare actor text := public.eights_current_actor(); result jsonb; target text := p_payload->>'roundId'; change jsonb := p_payload->'change';
  is_spelling boolean; before text[]; room public.rooms%rowtype;
begin
  select * into room from public.rooms where id = p_room_id for update;
  if actor is null or room.data->>'mode' is distinct from 'brackets' or room.data->>'host' is distinct from actor then
    perform eights_private.fail('not_allowed', 'Only the host can do that.');
  end if;
  if not exists (select from eights_private.brackets where room_id = p_room_id and phase in ('play','review')) then
    perform eights_private.fail('stale', 'The bracket has moved on.');
  end if;
  select coalesce(array_agg(round_id), '{}') into before from eights_private.bracket_trace(p_room_id) where state in ('live','resolved') and round_id <> target;
  result := jsonb_build_object('previewToken', eights_private.change_token(p_room_id, target, change));
  begin
    is_spelling := eights_private.apply_change(p_room_id, actor, target, change);
    result := result || (select jsonb_build_object('spelling', is_spelling,
        'affected', coalesce(jsonb_agg(jsonb_build_object('roundId', round_id, 'reason', reason) order by number) filter (where state = 'affected'), '[]'),
        'kept', coalesce(jsonb_agg(round_id order by number) filter (where state <> 'affected' and round_id = any (before)), '[]'))
      from eights_private.bracket_trace(p_room_id));
    result := result || jsonb_build_object('awards', (select coalesce(jsonb_agg(key order by key), '[]') from eights_private.brackets b, jsonb_each(b.awards)
      where b.room_id = p_room_id and value->>'accepted' is distinct from eights_private.ballot_subject(p_room_id, key)));
    raise exception using errcode = 'P0999';
  exception when sqlstate 'P0999' then null;
  end;
  return result;
end;
$$;

CREATE FUNCTION public.eights_bracket_view(p_room_id text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select eights_private.bracket_view(p_room_id, public.eights_current_actor())
$$;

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
begin
  perform eights_private.hold_identities(array(select seat->>'id' from unnest(array['players','spectators']) list,
    lateral jsonb_array_elements(case when jsonb_typeof(p_new_room->list) = 'array' then p_new_room->list else '[]' end) seat));
  return eights_private.continue_series(p_previous_id, p_expected_revision, p_new_room);
end;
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

CREATE FUNCTION public.eights_leave_lobby(p_room_id text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  actor text := public.eights_current_actor();
  game jsonb;
  remaining jsonb;
begin
  select data into game from public.rooms where id = p_room_id for update;
  if game->>'phase' is distinct from 'lobby' then
    raise exception 'This room is no longer in the lobby.' using errcode = '40001';
  end if;
  if actor is null or game->>'host' = actor or not exists (
    select from jsonb_array_elements(game->'players') p
    where p->>'id' = actor and not coalesce((p->>'isBot')::boolean, false)
  ) then
    raise exception 'Only a non-host player can leave this lobby.' using errcode = '42501';
  end if;

  select jsonb_agg(p order by n) into remaining
  from jsonb_array_elements(game->'players') with ordinality as seats(p, n)
  where p->>'id' is distinct from actor;
  update public.rooms
  set data = jsonb_set(game, '{players}', remaining)
             #- array['combatants', actor] #- array['drafts', actor],
      updated_at = now()
  where id = p_room_id;

  delete from eights_private.host_assists where room_id = p_room_id and identity_id = actor;
  update public.room_invitations set status = 'declined'
  where room_id = p_room_id and invitee_id = actor and status = 'pending';
end;
$$;

CREATE FUNCTION public.eights_link_room_identity(p_room_id text, p_guest_token text, p_expected_revision bigint) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare actor text := public.eights_current_actor(); guest text := eights_private.session_identity(p_guest_token); room public.rooms%rowtype; account text; result jsonb;
begin
  perform eights_private.hold_identities(array[actor, guest]);
  actor := public.eights_current_actor(); guest := eights_private.session_identity(p_guest_token);
  perform set_config('eights.identity_rewrite', 'on', true);
  select * into room from public.rooms where id = p_room_id for update;
  if not exists (select from eights_private.brackets where room_id = p_room_id) then
    -- The Classic link checks both sessions first; only then do the guest's other records move.
    result := eights_private.classic_link_room_identity(p_room_id, p_guest_token, p_expected_revision);
    perform eights_private.move_withheld(guest, actor);
    perform eights_private.move_player_records(guest, actor, p_room_id);
    perform set_config('eights.identity_rewrite', 'off', true);
    return result;
  end if;
  select username into account from eights_private.identities where id = actor and username is not null;
  if actor is null or guest is null or account is null or (guest <> actor and not exists (
    select from eights_private.identities where id = guest and username is null)) then
    raise exception 'Both the guest and account sessions are required' using errcode = '42501';
  end if;
  if room.revision is distinct from p_expected_revision then raise exception 'Room changed since it was loaded' using errcode = '40001'; end if;
  if not room.data->'players' @> jsonb_build_array(jsonb_build_object('id', guest)) then
    raise exception 'Guest is not in this game' using errcode = '42501';
  end if;
  if guest <> actor and room.data->'players' @> jsonb_build_array(jsonb_build_object('id', actor)) then
    raise exception 'Both identities participated in this game; their records need separate review' using errcode = '22023';
  end if;
  if guest <> actor then
    update public.combatants c set owner_id = actor, owner_name = account, updated_at = now() from eights_private.bracket_forms f
      where f.room_id = p_room_id and f.kind = 'combatant' and f.id = c.id and c.owner_id = guest;
    update public.arenas c set owner_id = actor, owner_name = account, updated_at = now() from eights_private.bracket_forms f
      where f.room_id = p_room_id and f.kind = 'arena' and f.id = c.id and c.owner_id = guest;
    perform eights_private.move_withheld(guest, actor);
  end if;
  perform eights_private.bracket_relink(p_room_id, guest, actor);
  perform eights_private.bracket_commit(p_room_id, false);
  perform set_config('eights.identity_rewrite', 'off', true);
  return eights_private.bracket_view(p_room_id, actor);
end;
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

CREATE FUNCTION public.eights_override_reveal(p_id text, p_data jsonb, p_expected_revision bigint) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare game jsonb;
begin
  select data into game from public.rooms where id = p_id for update;
  if public.eights_current_actor() is null or game->>'host' is distinct from public.eights_current_actor()
     or game->>'phase' is distinct from 'battle' or p_data->>'phase' is distinct from 'voting'
     or (p_data->>'currentRound')::int is distinct from (game->>'currentRound')::int + 1 then
    raise exception 'Game host required to override a reveal';
  end if;
  delete from eights_private.round_writers where room_id = p_id;
  return public.eights_save_room_authorized(p_id,p_data,p_expected_revision);
end;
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
     OR (p_fighter_id IS NOT NULL AND NOT EXISTS (
       SELECT FROM jsonb_array_elements(rd->'combatants') c WHERE c->>'id' = p_fighter_id)) THEN
    RAISE EXCEPTION 'Invalid voter or pick' USING ERRCODE = '42501';
  END IF;
  UPDATE public.rooms SET data = jsonb_set(game,ARRAY['rounds',idx::text,'picks'],
    CASE WHEN p_fighter_id IS NULL THEN COALESCE(rd->'picks','{}'::jsonb) - actor
         ELSE COALESCE(rd->'picks','{}'::jsonb) || jsonb_build_object(actor,p_fighter_id)
    END), updated_at = now()
    WHERE id = p_room_id RETURNING data INTO game;
  RETURN game;
END;
$$;

CREATE FUNCTION public.eights_portrait_begin(p_token text, p_combatant_id text, p_request_id uuid, p_submit boolean, p_expected_version bigint) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := eights_private.session_identity(p_token);
DECLARE problem text := eights_private.portrait_access_error(p_token, p_combatant_id);
DECLARE existing eights_private.portrait_saves%ROWTYPE; conflict jsonb;
BEGIN
  IF problem IS NOT NULL THEN RETURN jsonb_build_object('error', problem); END IF;
  IF p_request_id IS NULL OR p_submit IS NULL OR p_expected_version IS NULL THEN RETURN '{"error":"invalid"}'; END IF;
  -- One save at a time for each player keeps the limits below exact.
  PERFORM pg_advisory_xact_lock(hashtextextended('portrait:' || actor, 0));
  SELECT * INTO existing FROM eights_private.portrait_saves WHERE request_id = p_request_id FOR UPDATE;
  IF FOUND THEN
    IF existing.combatant_id <> p_combatant_id OR existing.is_submission <> p_submit OR
       (existing.is_swept AND existing.result IS NULL) THEN
      RETURN '{"error":"invalid"}';
    END IF;
    -- The combatant changed owner mid-save, as when a guest's seat is linked to an account.
    -- Access was checked above, so its owner now may continue the save or collect its result.
    IF existing.actor_id <> actor THEN
      UPDATE eights_private.portrait_saves SET actor_id = actor WHERE request_id = p_request_id;
    END IF;
    IF existing.result IS NOT NULL THEN RETURN existing.result; END IF;
  END IF;
  conflict := eights_private.portrait_conflict(p_combatant_id, p_expected_version);
  IF conflict IS NOT NULL THEN RETURN conflict; END IF;
  IF existing.request_id IS NULL THEN
    IF (SELECT count(*) FILTER (WHERE created_at > now() - interval '10 minutes') >= 20 OR count(*) >= 150
        FROM eights_private.portrait_saves WHERE actor_id = actor AND created_at > now() - interval '1 day') THEN
      RETURN '{"error":"rate_limit"}';
    END IF;
    INSERT INTO eights_private.portrait_saves (request_id, actor_id, combatant_id, is_submission)
      VALUES (p_request_id, actor, p_combatant_id, p_submit);
  END IF;
  RETURN '{"ready":true}';
END;
$$;

CREATE FUNCTION public.eights_portrait_discard(p_files jsonb) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  INSERT INTO eights_private.portrait_trash (bucket, path)
    SELECT f->>'bucket', f->>'path' FROM jsonb_array_elements(p_files) f
    WHERE NOT EXISTS (SELECT 1 FROM public.combatant_portraits WHERE image_path = f->>'path' AND removed_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM eights_private.portrait_drawings WHERE psd_path = f->>'path')
    ON CONFLICT DO NOTHING
$$;

CREATE FUNCTION public.eights_portrait_finish(p_token text, p_request_id uuid, p_expected_version bigint, p_psd_path text, p_image_path text, p_size integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := eights_private.session_identity(p_token);
DECLARE save eights_private.portrait_saves%ROWTYPE; conflict jsonb; outcome jsonb; portrait public.combatant_portraits%ROWTYPE;
BEGIN
  IF actor IS NULL THEN RETURN '{"error":"session"}'; END IF;
  SELECT * INTO save FROM eights_private.portrait_saves WHERE request_id = p_request_id AND actor_id = actor FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"invalid"}'; END IF;
  -- Serializes saves from other devices, transfers and deletion.
  PERFORM 1 FROM public.combatants WHERE id = save.combatant_id AND owner_id = actor FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"not_owner"}'; END IF;
  IF save.result IS NOT NULL THEN RETURN save.result; END IF;
  IF save.is_swept OR p_expected_version IS NULL THEN RETURN '{"error":"invalid"}'; END IF;
  conflict := eights_private.portrait_conflict(save.combatant_id, p_expected_version);
  IF conflict IS NOT NULL THEN RETURN conflict; END IF;
  -- The first call comes before any file work, to see whether the save may go ahead.
  IF p_psd_path IS NULL THEN RETURN jsonb_build_object('ready', true, 'submit', save.is_submission); END IF;
  IF (p_image_path IS NOT NULL) <> save.is_submission THEN RETURN '{"error":"invalid"}'; END IF;

  INSERT INTO eights_private.portrait_drawings (combatant_id, psd_path, version) VALUES (save.combatant_id, p_psd_path, 1)
    ON CONFLICT (combatant_id) DO UPDATE SET psd_path = EXCLUDED.psd_path, version = eights_private.portrait_drawings.version + 1, updated_at = now();
  outcome := jsonb_build_object('version', p_expected_version + 1);
  IF save.is_submission THEN
    INSERT INTO public.combatant_portraits (combatant_id, image_path, width, height, submitted_by)
      VALUES (save.combatant_id, p_image_path, p_size, p_size, actor) RETURNING * INTO portrait;
    outcome := outcome || jsonb_build_object('portrait', to_jsonb(portrait));
  END IF;
  UPDATE eights_private.portrait_saves SET result = outcome WHERE request_id = p_request_id;
  RETURN outcome;
END;
$$;

CREATE FUNCTION public.eights_portrait_open(p_token text, p_combatant_id text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COALESCE(
    (SELECT jsonb_build_object('error', problem) FROM eights_private.portrait_access_error(p_token, p_combatant_id) problem
      WHERE problem IS NOT NULL),
    (SELECT jsonb_build_object('version', version, 'path', psd_path) FROM eights_private.portrait_drawings
      WHERE combatant_id = p_combatant_id),
    '{"version":0}'::jsonb)
$$;

CREATE FUNCTION public.eights_portrait_remove(p_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE removed_path text;
BEGIN
  UPDATE public.combatant_portraits SET removed_at = now() WHERE id = p_id AND removed_at IS NULL RETURNING image_path INTO removed_path;
  IF NOT FOUND THEN RETURN EXISTS (SELECT 1 FROM public.combatant_portraits WHERE id = p_id); END IF;
  INSERT INTO eights_private.portrait_trash (bucket, path) VALUES ('portraits', removed_path) ON CONFLICT DO NOTHING;
  RETURN true;
END;
$$;

CREATE FUNCTION public.eights_portrait_trash(p_deleted jsonb, p_abandoned_after interval DEFAULT '1 day'::interval) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  DELETE FROM eights_private.portrait_trash t USING jsonb_array_elements(COALESCE(p_deleted, '[]')) d
    WHERE t.bucket = d->>'bucket' AND t.path = d->>'path';
  WITH old AS (
    UPDATE eights_private.portrait_saves SET is_swept = true
      WHERE NOT is_swept AND created_at < now() - p_abandoned_after RETURNING request_id
  )
  INSERT INTO eights_private.portrait_trash (bucket, path)
    SELECT 'portrait-drawings', 'incoming/' || request_id || extension FROM old, unnest(ARRAY['.psd', '.png']) extension
    ON CONFLICT DO NOTHING;
  -- Keep results long enough for any realistic retry.
  DELETE FROM eights_private.portrait_saves WHERE created_at < now() - interval '30 days' AND is_swept;
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('bucket', bucket, 'path', path)), '[]')
    FROM (SELECT * FROM eights_private.portrait_trash LIMIT 100) batch);
END;
$$;

CREATE FUNCTION public.eights_publish_game_arenas(p_room_id text, p_ids text[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform eights_private.refuse_bracket(p_room_id);
  perform eights_private.classic_publish_arenas(p_room_id, case when p_ids is not null then
    array(select id from unnest(p_ids) id where id is null or id <> all (eights_private.hidden_ids('arena'))) end);
end;
$$;

CREATE FUNCTION public.eights_publish_game_combatants(p_room_id text, p_ids text[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform eights_private.refuse_bracket(p_room_id);
  perform eights_private.classic_publish_combatants(p_room_id, case when p_ids is not null then
    array(select id from unnest(p_ids) id where id is null or id <> all (eights_private.hidden_ids('combatant'))) end);
end;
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

CREATE FUNCTION public.eights_round_writers(p_room text, p_round text, p_editor uuid DEFAULT NULL::uuid, p_fighter text DEFAULT NULL::text) RETURNS text[]
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  game jsonb;
  rd jsonb;
  me text := public.eights_current_actor();
begin
  if p_editor is null then
    select data into game from public.rooms where id = p_room;
  else
    select data into game from public.rooms where id = p_room for update;
  end if;
  if not eights_private.human_player(game, me) then raise exception 'Player required'; end if;
  rd := game->'rounds'->-1;
  if p_editor is not null then
    delete from eights_private.round_writers where room_id = p_room and
      (expires_at <= now() or (actor = me and editor = p_editor));
    if p_fighter is not null then
      if game->>'phase' not in ('vote','voting','battle') or rd->>'id' is distinct from p_round or
        not exists (select from jsonb_array_elements(rd->'combatants') c where c->>'id' = p_fighter
          and (me = game->>'host' or me = c->>'ownerId')) then
        raise exception 'This fighter is no longer editable';
      end if;
      insert into eights_private.round_writers values (p_room,p_round,me,p_editor,now()+interval '30 seconds');
    end if;
  end if;
  return array(select distinct actor from eights_private.round_writers
    where room_id = p_room and round_id = p_round and expires_at > now() order by actor);
end;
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
begin
  perform eights_private.hold_identities(array(
    select seat->>'id' from unnest(array['players','spectators']) list,
      lateral jsonb_array_elements(case when jsonb_typeof(p_data->list) = 'array' then p_data->list else '[]' end) seat
    where not exists (select from public.rooms r where r.id = p_id
      and (r.data->'players' @> jsonb_build_array(jsonb_build_object('id', seat->'id')) or r.data->'spectators' @> jsonb_build_array(jsonb_build_object('id', seat->'id'))))));
  return eights_private.save_room_authorized(p_id, p_data, p_expected_revision);
end;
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
  SELECT c INTO parent
    FROM jsonb_array_elements(COALESCE(old_round->'combatants','[]'::jsonb)) WITH ORDINALITY AS x(c, c_ord)
    WHERE c->>'id' = p_variant->'lineage'->>'parentId' AND parent_ids ? (c->>'id')
    ORDER BY (c->>'ownerId' IS DISTINCT FROM COALESCE(story->>'ownerId', story->>'primaryOwnerId')), c_ord
    LIMIT 1;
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

CREATE FUNCTION public.eights_save_workshop_combatant(p_id text, p_name text, p_bio text, p_tags text[], p_group_ids text[], p_create boolean, p_status text DEFAULT 'stashed'::text, p_bio_history jsonb DEFAULT '[]'::jsonb, p_expected_version integer DEFAULT NULL::integer) RETURNS void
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
      WHERE id = p_id AND owner_id = actor AND source IN ('created','bracket') AND text_version = p_expected_version;
    IF NOT FOUND AND EXISTS (SELECT 1 FROM public.combatants WHERE id = p_id AND owner_id = actor AND source IN ('created','bracket')) THEN
      RAISE EXCEPTION 'This combatant changed since you opened it.' USING DETAIL = 'stale';
    END IF;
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
    CONSTRAINT awards_recipient_type_check CHECK ((recipient_type = ANY (ARRAY['combatant'::text, 'player'::text, 'round'::text, 'arena'::text]))),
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
  IF a.layer = 'game' AND room_data->>'mode' = 'brackets' AND room_data->>'phase' = 'review' AND EXISTS (
    SELECT FROM eights_private.brackets b WHERE b.room_id = context_room AND b.awards->a.type->>'awardId' = a.id
      AND b.awards->a.type->>'accepted' = eights_private.ballot_subject(context_room,a.type)) THEN
    authority := room_data->>'host';
    IF eights_private.current_assistant(context_room,actor,authority) THEN authority := actor; END IF;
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
        VALUES(gen_random_uuid()::text,a.id,actor,voters->>actor,p_nominee_id,COALESCE(nominee->>'type','combatant'),nominee->>'name',p_phase);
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

  -- A bracket keeps the result aside. Publishing the championship hands out the awards.
  IF room_data->>'mode' = 'brackets' THEN
    UPDATE public.awards SET result = COALESCE(leaders,'[]'::jsonb),ballot_state = NULL,co_award = shared,updated_at = stamp
      WHERE id = a.id RETURNING * INTO a;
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

CREATE TABLE eights_private.bracket_forms (
    room_id text NOT NULL,
    kind text NOT NULL,
    id text NOT NULL,
    snapshot jsonb NOT NULL,
    submitted_by text,
    parents text[] DEFAULT '{}'::text[] NOT NULL,
    is_created boolean DEFAULT false NOT NULL,
    is_secret boolean DEFAULT false NOT NULL,
    is_shown boolean DEFAULT false NOT NULL,
    is_credited boolean DEFAULT false NOT NULL,
    bio_history jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT bracket_forms_kind_check CHECK ((kind = ANY (ARRAY['combatant'::text, 'arena'::text])))
);

CREATE TABLE eights_private.bracket_requests (
    room_id text NOT NULL,
    request_id uuid NOT NULL,
    actor text NOT NULL,
    action text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE eights_private.bracket_slots ALTER COLUMN ordinal ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME eights_private.bracket_slots_ordinal_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE eights_private.bracket_work (
    slot_id text NOT NULL,
    author text NOT NULL,
    work jsonb NOT NULL
);

CREATE TABLE eights_private.brackets (
    room_id text NOT NULL,
    phase text NOT NULL,
    resume_phase text,
    ended_reason text,
    ended_at timestamp with time zone,
    structural_revision bigint DEFAULT 0 NOT NULL,
    playlist jsonb DEFAULT '[]'::jsonb NOT NULL,
    opening jsonb,
    repair_path text,
    awards jsonb DEFAULT '{}'::jsonb NOT NULL,
    award_history jsonb DEFAULT '[]'::jsonb NOT NULL,
    publication jsonb,
    CONSTRAINT brackets_ended_reason_check CHECK ((ended_reason = ANY (ARRAY['early'::text, 'published'::text]))),
    CONSTRAINT brackets_phase_check CHECK ((phase = ANY (ARRAY['draft'::text, 'opening'::text, 'play'::text, 'review'::text, 'ended'::text]))),
    CONSTRAINT brackets_repair_path_check CHECK ((repair_path = ANY (ARRAY['revise'::text, 'replay'::text])))
);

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

CREATE TABLE eights_private.portrait_drawings (
    combatant_id text NOT NULL,
    psd_path text NOT NULL,
    version bigint NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE eights_private.portrait_saves (
    request_id uuid NOT NULL,
    actor_id text NOT NULL,
    combatant_id text NOT NULL,
    is_submission boolean NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    result jsonb,
    is_swept boolean DEFAULT false NOT NULL
);

CREATE TABLE eights_private.portrait_trash (
    bucket text NOT NULL,
    path text NOT NULL
);

CREATE TABLE eights_private.room_presence (
    room_id text NOT NULL,
    identity_id text NOT NULL,
    last_seen timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE eights_private.round_writers (
    room_id text NOT NULL,
    round_id text NOT NULL,
    actor text NOT NULL,
    editor uuid NOT NULL,
    expires_at timestamp with time zone NOT NULL
);

CREATE TABLE eights_private.sessions (
    token_hash text NOT NULL,
    identity_id text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    recovery_room_id text
);

CREATE TABLE eights_private.withheld_creations (
    kind text NOT NULL,
    id text NOT NULL,
    room_id text NOT NULL,
    withheld_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT withheld_creations_kind_check CHECK ((kind = ANY (ARRAY['combatant'::text, 'arena'::text])))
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
    pools text[] DEFAULT '{}'::text[] NOT NULL,
    bio_history jsonb DEFAULT '[]'::jsonb NOT NULL
);

CREATE TABLE public.combatant_groups (
    combatant_id text NOT NULL,
    group_id text NOT NULL,
    added_at timestamp with time zone DEFAULT now() NOT NULL,
    added_by text NOT NULL
);

CREATE TABLE public.combatant_portraits (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    combatant_id text NOT NULL,
    image_path text NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    submitted_by text NOT NULL,
    submitted_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    removed_at timestamp with time zone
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
    removed_by text,
    text_version integer DEFAULT 0 NOT NULL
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
    CONSTRAINT votes_nominee_type_check CHECK ((nominee_type = ANY (ARRAY['combatant'::text, 'player'::text, 'round'::text, 'arena'::text]))),
    CONSTRAINT votes_phase_check CHECK ((phase = ANY (ARRAY['nomination'::text, 'runoff'::text])))
);

ALTER TABLE ONLY eights_private.bracket_forms
    ADD CONSTRAINT bracket_forms_pkey PRIMARY KEY (room_id, kind, id);

ALTER TABLE ONLY eights_private.bracket_requests
    ADD CONSTRAINT bracket_requests_pkey PRIMARY KEY (room_id, request_id);

ALTER TABLE ONLY eights_private.bracket_rounds
    ADD CONSTRAINT bracket_rounds_pkey PRIMARY KEY (id);

ALTER TABLE ONLY eights_private.bracket_rounds
    ADD CONSTRAINT bracket_rounds_room_id_number_key UNIQUE (room_id, number);

ALTER TABLE ONLY eights_private.bracket_slots
    ADD CONSTRAINT bracket_slots_pkey PRIMARY KEY (id);

ALTER TABLE ONLY eights_private.bracket_work
    ADD CONSTRAINT bracket_work_pkey PRIMARY KEY (slot_id, author);

ALTER TABLE ONLY eights_private.brackets
    ADD CONSTRAINT brackets_pkey PRIMARY KEY (room_id);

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

ALTER TABLE ONLY eights_private.portrait_drawings
    ADD CONSTRAINT portrait_drawings_pkey PRIMARY KEY (combatant_id);

ALTER TABLE ONLY eights_private.portrait_saves
    ADD CONSTRAINT portrait_saves_pkey PRIMARY KEY (request_id);

ALTER TABLE ONLY eights_private.portrait_trash
    ADD CONSTRAINT portrait_trash_pkey PRIMARY KEY (bucket, path);

ALTER TABLE ONLY eights_private.room_presence
    ADD CONSTRAINT room_presence_pkey PRIMARY KEY (room_id, identity_id);

ALTER TABLE ONLY eights_private.round_writers
    ADD CONSTRAINT round_writers_pkey PRIMARY KEY (room_id, round_id, actor, editor);

ALTER TABLE ONLY eights_private.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (token_hash);

ALTER TABLE ONLY eights_private.withheld_creations
    ADD CONSTRAINT withheld_creations_pkey PRIMARY KEY (kind, id);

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

ALTER TABLE ONLY public.combatant_portraits
    ADD CONSTRAINT combatant_portraits_image_path_key UNIQUE (image_path);

ALTER TABLE ONLY public.combatant_portraits
    ADD CONSTRAINT combatant_portraits_pkey PRIMARY KEY (id);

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

CREATE INDEX bracket_forms_entity ON eights_private.bracket_forms USING btree (kind, id);

CREATE INDEX bracket_forms_secret ON eights_private.bracket_forms USING btree (kind, id) WHERE is_secret;

CREATE UNIQUE INDEX bracket_slots_no_duplicates ON eights_private.bracket_slots USING btree (room_id, kind, entity_id) WHERE (entity_id IS NOT NULL);

CREATE INDEX bracket_slots_room ON eights_private.bracket_slots USING btree (room_id);

CREATE UNIQUE INDEX identities_username_lower_idx ON eights_private.identities USING btree (lower(username));

CREATE INDEX portrait_saves_actor ON eights_private.portrait_saves USING btree (actor_id, created_at DESC);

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

CREATE UNIQUE INDEX bracket_distinctions ON public.awards USING btree (layer, scope_id, type, recipient_id) WHERE (type = ANY (ARRAY['champion'::text, 'runner_up'::text]));

CREATE INDEX combatant_groups_group_idx ON public.combatant_groups USING btree (group_id);

CREATE INDEX combatant_portraits_latest ON public.combatant_portraits USING btree (combatant_id, submitted_at DESC);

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

CREATE TRIGGER reopen_bios BEFORE UPDATE ON eights_private.bracket_rounds FOR EACH ROW WHEN (((new.status = 'live'::text) AND ((old.status <> 'live'::text) OR (old.started_at IS DISTINCT FROM new.started_at)))) EXECUTE FUNCTION eights_private.reopen_bios();

CREATE TRIGGER stash_bracket_combatant AFTER INSERT ON eights_private.bracket_forms FOR EACH ROW WHEN (((new.kind = 'combatant'::text) AND new.is_created AND (new.parents = '{}'::text[]))) EXECUTE FUNCTION eights_private.stash_bracket_combatant();

CREATE TRIGGER trash_old_psd AFTER UPDATE OF psd_path ON eights_private.portrait_drawings FOR EACH ROW WHEN ((old.psd_path IS DISTINCT FROM new.psd_path)) EXECUTE FUNCTION eights_private.trash_portrait_file('portrait-drawings', 'psd_path');

CREATE TRIGGER trash_psd AFTER DELETE ON eights_private.portrait_drawings FOR EACH ROW EXECUTE FUNCTION eights_private.trash_portrait_file('portrait-drawings', 'psd_path');

CREATE TRIGGER withhold_creation AFTER DELETE ON eights_private.bracket_forms FOR EACH ROW WHEN (old.is_secret) EXECUTE FUNCTION eights_private.withhold_creation();

CREATE TRIGGER aa_guard_bracket_room BEFORE INSERT OR UPDATE ON public.rooms FOR EACH ROW EXECUTE FUNCTION eights_private.guard_bracket_room();

CREATE TRIGGER arena_reaction_count_sync AFTER INSERT OR DELETE OR UPDATE ON public.arena_reactions FOR EACH ROW EXECUTE FUNCTION public.sync_arena_reaction_counts();

CREATE TRIGGER ballot_voters BEFORE INSERT ON public.awards FOR EACH ROW WHEN ((new.ballot_state IS NOT NULL)) EXECUTE FUNCTION eights_private.ballot_voters();

CREATE TRIGGER clear_undone_mvp BEFORE UPDATE ON public.rooms FOR EACH ROW WHEN ((old.data ? 'mvpVote'::text)) EXECUTE FUNCTION eights_private.clear_undone_mvp();

CREATE TRIGGER completed_room_awards AFTER UPDATE ON public.rooms FOR EACH ROW WHEN (((new.data ->> 'mode'::text) IS DISTINCT FROM 'brackets'::text)) EXECUTE FUNCTION eights_private.completed_room_awards();

CREATE TRIGGER completed_season_awards AFTER UPDATE ON public.seasons FOR EACH ROW WHEN (((old.status <> 'ended'::text) AND (new.status = 'ended'::text))) EXECUTE FUNCTION eights_private.completed_season_awards();

CREATE TRIGGER count_text_version BEFORE UPDATE ON public.combatants FOR EACH ROW WHEN ((((old.name IS DISTINCT FROM new.name) OR (old.bio IS DISTINCT FROM new.bio)) OR (old.bio_history IS DISTINCT FROM new.bio_history))) EXECUTE FUNCTION eights_private.count_text_version();

CREATE TRIGGER eights_sync_round_stats AFTER UPDATE OF data ON public.rooms FOR EACH ROW WHEN (((new.data ->> 'mode'::text) IS DISTINCT FROM 'brackets'::text)) EXECUTE FUNCTION eights_private.sync_room_round_stats();

CREATE TRIGGER groups_check_update BEFORE UPDATE ON public.groups FOR EACH ROW EXECUTE FUNCTION public.check_group_update();

CREATE TRIGGER guard_bracket_creation BEFORE DELETE ON public.arenas FOR EACH ROW EXECUTE FUNCTION eights_private.guard_bracket_creation('arena');

CREATE TRIGGER guard_bracket_creation BEFORE DELETE ON public.combatants FOR EACH ROW EXECUTE FUNCTION eights_private.guard_bracket_creation('combatant');

CREATE TRIGGER guard_classic_combatants BEFORE INSERT OR UPDATE OF data ON public.rooms FOR EACH ROW WHEN (((new.data ->> 'mode'::text) IS DISTINCT FROM 'brackets'::text)) EXECUTE FUNCTION eights_private.guard_classic_combatants();

CREATE TRIGGER guard_game_handoff BEFORE INSERT OR UPDATE ON public.rooms FOR EACH ROW EXECUTE FUNCTION eights_private.guard_game_handoff();

CREATE TRIGGER guard_room_ballots BEFORE UPDATE ON public.rooms FOR EACH ROW WHEN (((new.data ->> 'mode'::text) IS DISTINCT FROM 'brackets'::text)) EXECUTE FUNCTION eights_private.guard_room_ballots();

CREATE TRIGGER guard_round_picks BEFORE UPDATE ON public.rooms FOR EACH ROW WHEN (((old.data ->> 'phase'::text) = ANY (ARRAY['vote'::text, 'voting'::text]))) EXECUTE FUNCTION eights_private.guard_round_picks();

CREATE TRIGGER guard_round_reveal BEFORE UPDATE OF data ON public.rooms FOR EACH ROW EXECUTE FUNCTION eights_private.guard_reveal();

CREATE TRIGGER hold_publication BEFORE UPDATE OF data ON public.rooms FOR EACH ROW WHEN ((((new.data ->> 'mode'::text) IS DISTINCT FROM 'brackets'::text) AND (((new.data -> 'rounds'::text) IS DISTINCT FROM (old.data -> 'rounds'::text)) OR ((new.data ->> 'phase'::text) IS DISTINCT FROM (old.data ->> 'phase'::text)) OR ((new.data ->> 'devMode'::text) IS DISTINCT FROM (old.data ->> 'devMode'::text)) OR ((new.data ->> 'endedEarly'::text) IS DISTINCT FROM (old.data ->> 'endedEarly'::text)) OR ((new.data ->> 'cancelledAt'::text) IS DISTINCT FROM (old.data ->> 'cancelledAt'::text)) OR ((new.data -> 'players'::text) IS DISTINCT FROM (old.data -> 'players'::text)) OR ((new.data -> 'combatants'::text) IS DISTINCT FROM (old.data -> 'combatants'::text))))) EXECUTE FUNCTION eights_private.hold_publication();

CREATE TRIGGER hold_writer BEFORE INSERT OR UPDATE OF owner_id ON public.arena_playlists FOR EACH ROW EXECUTE FUNCTION eights_private.hold_writer('owner_id');

CREATE TRIGGER hold_writer BEFORE INSERT OR UPDATE OF user_id ON public.arena_reactions FOR EACH ROW EXECUTE FUNCTION eights_private.hold_writer('user_id');

CREATE TRIGGER hold_writer BEFORE INSERT OR UPDATE OF owner_id ON public.arenas FOR EACH ROW EXECUTE FUNCTION eights_private.hold_writer('owner_id');

CREATE TRIGGER hold_writer BEFORE INSERT OR UPDATE OF added_by ON public.combatant_groups FOR EACH ROW EXECUTE FUNCTION eights_private.hold_writer('added_by');

CREATE TRIGGER hold_writer BEFORE INSERT OR UPDATE OF owner_id ON public.combatants FOR EACH ROW EXECUTE FUNCTION eights_private.hold_writer('owner_id');

CREATE TRIGGER hold_writer BEFORE INSERT OR UPDATE OF owner_id ON public.groups FOR EACH ROW EXECUTE FUNCTION eights_private.hold_writer('owner_id');

CREATE TRIGGER hold_writer BEFORE INSERT OR UPDATE OF owner_id ON public.leagues FOR EACH ROW EXECUTE FUNCTION eights_private.hold_writer('owner_id');

CREATE TRIGGER hold_writer BEFORE INSERT OR UPDATE OF invitee_id, invited_by ON public.room_invitations FOR EACH ROW EXECUTE FUNCTION eights_private.hold_writer('invitee_id', 'invited_by');

CREATE TRIGGER hold_writer BEFORE INSERT OR UPDATE OF owner_id ON public.seasons FOR EACH ROW EXECUTE FUNCTION eights_private.hold_writer('owner_id');

CREATE TRIGGER hold_writer BEFORE INSERT OR UPDATE OF voter_id ON public.votes FOR EACH ROW EXECUTE FUNCTION eights_private.hold_writer('voter_id');

CREATE TRIGGER link_ballot_voter AFTER UPDATE ON public.rooms FOR EACH ROW WHEN (((old.data -> 'players'::text) IS DISTINCT FROM (new.data -> 'players'::text))) EXECUTE FUNCTION eights_private.link_ballot_voter();

CREATE TRIGGER portrait_needs_review AFTER INSERT OR UPDATE OF removed_at ON public.combatant_portraits FOR EACH ROW EXECUTE FUNCTION eights_private.portrait_needs_review();

CREATE TRIGGER publish_completed_game AFTER UPDATE OF data ON public.rooms FOR EACH ROW WHEN ((((new.data ->> 'mode'::text) IS DISTINCT FROM 'brackets'::text) AND (((new.data -> 'rounds'::text) IS DISTINCT FROM (old.data -> 'rounds'::text)) OR ((new.data ->> 'phase'::text) IS DISTINCT FROM (old.data ->> 'phase'::text)) OR ((new.data ->> 'devMode'::text) IS DISTINCT FROM (old.data ->> 'devMode'::text)) OR ((new.data ->> 'endedEarly'::text) IS DISTINCT FROM (old.data ->> 'endedEarly'::text)) OR ((new.data ->> 'cancelledAt'::text) IS DISTINCT FROM (old.data ->> 'cancelledAt'::text)) OR ((new.data -> 'players'::text) IS DISTINCT FROM (old.data -> 'players'::text)) OR ((new.data -> 'combatants'::text) IS DISTINCT FROM (old.data -> 'combatants'::text))))) EXECUTE FUNCTION eights_private.publish_completed_game();

CREATE TRIGGER release_demoted_helper AFTER UPDATE OF is_super_host ON public.users FOR EACH ROW WHEN ((old.is_super_host AND (NOT new.is_super_host))) EXECUTE FUNCTION eights_private.release_demoted_helper();

CREATE TRIGGER reveal_classic_use AFTER INSERT OR UPDATE OF data ON public.rooms FOR EACH ROW WHEN (((new.data ->> 'mode'::text) IS DISTINCT FROM 'brackets'::text)) EXECUTE FUNCTION eights_private.reveal_classic_use();

CREATE TRIGGER reveal_published AFTER UPDATE OF status ON public.arenas FOR EACH ROW WHEN ((new.status = 'published'::text)) EXECUTE FUNCTION eights_private.reveal_published('arena');

CREATE TRIGGER reveal_published AFTER UPDATE OF status ON public.combatants FOR EACH ROW WHEN ((new.status = 'published'::text)) EXECUTE FUNCTION eights_private.reveal_published('combatant');

CREATE TRIGGER rooms_bump_revision BEFORE UPDATE ON public.rooms FOR EACH ROW EXECUTE FUNCTION public.bump_room_revision();

CREATE TRIGGER season_ballots BEFORE INSERT OR UPDATE ON public.seasons FOR EACH ROW EXECUTE FUNCTION eights_private.season_ballots();

CREATE TRIGGER stamp_round_results BEFORE UPDATE OF data ON public.rooms FOR EACH ROW WHEN ((((old.data -> 'rounds'::text) IS DISTINCT FROM (new.data -> 'rounds'::text)) AND ((new.data ->> 'mode'::text) IS DISTINCT FROM 'brackets'::text))) EXECUTE FUNCTION eights_private.stamp_round_results();

CREATE TRIGGER stash_undone_forms AFTER UPDATE OF data ON public.rooms FOR EACH ROW WHEN ((((new.data ->> 'mode'::text) IS DISTINCT FROM 'brackets'::text) AND (jsonb_typeof((old.data -> 'rounds'::text)) = 'array'::text) AND (jsonb_typeof((new.data -> 'rounds'::text)) = 'array'::text) AND (jsonb_array_length((new.data -> 'rounds'::text)) < jsonb_array_length((old.data -> 'rounds'::text))))) EXECUTE FUNCTION eights_private.stash_undone_forms();

CREATE TRIGGER trash_image AFTER DELETE ON public.combatant_portraits FOR EACH ROW EXECUTE FUNCTION eights_private.trash_portrait_file('portraits', 'image_path');

CREATE TRIGGER watch_room_host AFTER INSERT OR UPDATE ON public.rooms FOR EACH ROW EXECUTE FUNCTION eights_private.watch_room_host();

ALTER TABLE ONLY eights_private.bracket_forms
    ADD CONSTRAINT bracket_forms_room_id_fkey FOREIGN KEY (room_id) REFERENCES eights_private.brackets(room_id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.bracket_requests
    ADD CONSTRAINT bracket_requests_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.bracket_rounds
    ADD CONSTRAINT bracket_rounds_room_id_fkey FOREIGN KEY (room_id) REFERENCES eights_private.brackets(room_id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.bracket_slots
    ADD CONSTRAINT bracket_slots_room_id_fkey FOREIGN KEY (room_id) REFERENCES eights_private.brackets(room_id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.bracket_work
    ADD CONSTRAINT bracket_work_slot_id_fkey FOREIGN KEY (slot_id) REFERENCES eights_private.bracket_slots(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.brackets
    ADD CONSTRAINT brackets_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.guest_recovery
    ADD CONSTRAINT guest_recovery_identity_id_fkey FOREIGN KEY (identity_id) REFERENCES eights_private.identities(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.host_assists
    ADD CONSTRAINT host_assists_identity_id_fkey FOREIGN KEY (identity_id) REFERENCES eights_private.identities(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.host_assists
    ADD CONSTRAINT host_assists_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.host_watch
    ADD CONSTRAINT host_watch_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.portrait_drawings
    ADD CONSTRAINT portrait_drawings_combatant_id_fkey FOREIGN KEY (combatant_id) REFERENCES public.combatants(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.room_presence
    ADD CONSTRAINT room_presence_identity_id_fkey FOREIGN KEY (identity_id) REFERENCES eights_private.identities(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.room_presence
    ADD CONSTRAINT room_presence_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.round_writers
    ADD CONSTRAINT round_writers_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE;

ALTER TABLE ONLY eights_private.sessions
    ADD CONSTRAINT sessions_identity_id_fkey FOREIGN KEY (identity_id) REFERENCES eights_private.identities(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.arena_playlist_slots
    ADD CONSTRAINT arena_playlist_slots_playlist_id_fkey FOREIGN KEY (playlist_id) REFERENCES public.arena_playlists(id);

ALTER TABLE ONLY public.combatant_portraits
    ADD CONSTRAINT combatant_portraits_combatant_id_fkey FOREIGN KEY (combatant_id) REFERENCES public.combatants(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.votes
    ADD CONSTRAINT votes_award_id_fkey FOREIGN KEY (award_id) REFERENCES public.awards(id);

ALTER TABLE eights_private.bracket_forms ENABLE ROW LEVEL SECURITY;

ALTER TABLE eights_private.bracket_requests ENABLE ROW LEVEL SECURITY;

ALTER TABLE eights_private.bracket_rounds ENABLE ROW LEVEL SECURITY;

ALTER TABLE eights_private.bracket_slots ENABLE ROW LEVEL SECURITY;

ALTER TABLE eights_private.bracket_work ENABLE ROW LEVEL SECURITY;

ALTER TABLE eights_private.brackets ENABLE ROW LEVEL SECURITY;

ALTER TABLE eights_private.portrait_drawings ENABLE ROW LEVEL SECURITY;

ALTER TABLE eights_private.portrait_saves ENABLE ROW LEVEL SECURITY;

ALTER TABLE eights_private.portrait_trash ENABLE ROW LEVEL SECURITY;

ALTER TABLE eights_private.withheld_creations ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.arena_playlist_slots ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.arena_playlists ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.arena_reactions ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.arenas ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.awards ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.combatant_groups ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.combatant_portraits ENABLE ROW LEVEL SECURITY;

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

CREATE POLICY "hosts delete room_invitations" ON public.room_invitations FOR DELETE TO anon, authenticated USING (EXISTS (SELECT 1 FROM public.rooms r WHERE r.id = room_id AND r.data->>'host' = public.eights_current_actor()));

CREATE POLICY "hosts insert room_invitations" ON public.room_invitations FOR INSERT TO anon, authenticated WITH CHECK (invited_by = public.eights_current_actor() AND status = 'pending' AND EXISTS (SELECT 1 FROM public.rooms r WHERE r.id = room_id AND r.data->>'host' = public.eights_current_actor() AND r.data->>'phase' = 'lobby'));

CREATE POLICY "public read" ON public.rooms FOR SELECT USING (true);

CREATE POLICY "public read arena_playlist_slots" ON public.arena_playlist_slots FOR SELECT USING ((arena_id <> ALL (ARRAY( SELECT unnest(eights_private.hidden_ids('arena'::text)) AS unnest))));

CREATE POLICY "public read arena_playlists" ON public.arena_playlists FOR SELECT USING (true);

CREATE POLICY "public read arena_reactions" ON public.arena_reactions FOR SELECT USING ((arena_id <> ALL (ARRAY( SELECT unnest(eights_private.hidden_ids('arena'::text)) AS unnest))));

CREATE POLICY "public read arenas" ON public.arenas FOR SELECT USING ((id <> ALL (ARRAY( SELECT unnest(eights_private.hidden_ids('arena'::text)) AS unnest))));

CREATE POLICY "public read awards" ON public.awards FOR SELECT USING (true);

CREATE POLICY "public read combatant_groups" ON public.combatant_groups FOR SELECT USING ((combatant_id <> ALL (ARRAY( SELECT unnest(eights_private.hidden_ids('combatant'::text)) AS unnest))));

CREATE POLICY "public read combatants" ON public.combatants FOR SELECT USING ((id <> ALL (ARRAY( SELECT unnest(eights_private.hidden_ids('combatant'::text)) AS unnest))));

CREATE POLICY "public read groups" ON public.groups FOR SELECT USING (true);

CREATE POLICY "public read leagues" ON public.leagues FOR SELECT USING (true);

CREATE POLICY "public read portraits" ON public.combatant_portraits FOR SELECT USING ((combatant_id <> ALL (ARRAY( SELECT unnest(eights_private.hidden_ids('combatant'::text)) AS unnest))));

CREATE POLICY "public read room_invitations" ON public.room_invitations FOR SELECT USING (true);

CREATE POLICY "public read seasons" ON public.seasons FOR SELECT USING (true);

CREATE POLICY "public read users" ON public.users FOR SELECT USING (true);

CREATE POLICY "invitees update room_invitations" ON public.room_invitations FOR UPDATE TO anon, authenticated USING (invitee_id = public.eights_current_actor() AND status = 'pending') WITH CHECK (invitee_id = public.eights_current_actor() AND status IN ('accepted', 'declined'));

ALTER TABLE public.room_invitations ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.seasons ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.votes ENABLE ROW LEVEL SECURITY;

-- Explicit schema, table, column, and function privileges (resetting Supabase defaults).
REVOKE ALL ON SCHEMA eights_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SCHEMA public FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA public TO PUBLIC;
GRANT USAGE ON SCHEMA public TO anon;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT USAGE ON SCHEMA public TO service_role;

REVOKE ALL ON TABLE eights_private.bracket_forms FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.bracket_requests FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.bracket_rounds FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.bracket_slots FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.bracket_work FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.brackets FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.game_mvp_records FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.guest_recovery FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.host_assists FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.host_watch FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.identities FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.login_attempts FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.portrait_drawings FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.portrait_saves FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.portrait_trash FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.room_presence FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.round_writers FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.sessions FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE eights_private.withheld_creations FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.arena_playlist_slots FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.arena_playlists FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.arena_reactions FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.arenas FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.awards FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.combatant_groups FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.combatant_portraits FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.combatants FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.groups FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.leagues FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.room_invitations FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.rooms FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.seasons FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.users FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.votes FROM PUBLIC, anon, authenticated, service_role;
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE public.arena_playlist_slots TO anon;
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE public.arena_playlist_slots TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.arena_playlist_slots TO service_role;
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE public.arena_playlists TO anon;
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE public.arena_playlists TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.arena_playlists TO service_role;
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE public.arena_reactions TO anon;
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE public.arena_reactions TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.arena_reactions TO service_role;
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE public.arenas TO anon;
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE public.arenas TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.arenas TO service_role;
GRANT SELECT ON TABLE public.awards TO anon;
GRANT SELECT ON TABLE public.awards TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.awards TO service_role;
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE public.combatant_groups TO anon;
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE public.combatant_groups TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.combatant_groups TO service_role;
GRANT SELECT ON TABLE public.combatant_portraits TO anon;
GRANT SELECT ON TABLE public.combatant_portraits TO authenticated;
GRANT SELECT ON TABLE public.combatant_portraits TO service_role;
GRANT SELECT ON TABLE public.combatants TO anon;
GRANT SELECT ON TABLE public.combatants TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.combatants TO service_role;
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE public.groups TO anon;
GRANT DELETE, INSERT, SELECT, UPDATE ON TABLE public.groups TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.groups TO service_role;
GRANT INSERT, SELECT, UPDATE ON TABLE public.leagues TO anon;
GRANT INSERT, SELECT, UPDATE ON TABLE public.leagues TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.leagues TO service_role;
GRANT DELETE, INSERT, SELECT ON TABLE public.room_invitations TO anon;
GRANT DELETE, INSERT, SELECT ON TABLE public.room_invitations TO authenticated;
GRANT UPDATE(status) ON TABLE public.room_invitations TO anon;
GRANT UPDATE(status) ON TABLE public.room_invitations TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.room_invitations TO service_role;
GRANT SELECT ON TABLE public.rooms TO anon;
GRANT SELECT ON TABLE public.rooms TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.rooms TO service_role;
GRANT INSERT, SELECT, UPDATE ON TABLE public.seasons TO anon;
GRANT INSERT, SELECT, UPDATE ON TABLE public.seasons TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.seasons TO service_role;
GRANT SELECT ON TABLE public.users TO anon;
GRANT SELECT ON TABLE public.users TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.users TO service_role;
GRANT SELECT ON TABLE public.votes TO anon;
GRANT SELECT ON TABLE public.votes TO authenticated;
GRANT DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.votes TO service_role;

GRANT UPDATE(bio_history) ON TABLE public.combatants TO anon;
GRANT UPDATE(bio_history) ON TABLE public.combatants TO authenticated;
GRANT INSERT(bio) ON TABLE public.combatants TO anon;
GRANT UPDATE(bio) ON TABLE public.combatants TO anon;
GRANT INSERT(bio) ON TABLE public.combatants TO authenticated;
GRANT UPDATE(bio) ON TABLE public.combatants TO authenticated;
GRANT INSERT(id) ON TABLE public.combatants TO anon;
GRANT INSERT(id) ON TABLE public.combatants TO authenticated;
GRANT INSERT(name) ON TABLE public.combatants TO anon;
GRANT UPDATE(name) ON TABLE public.combatants TO anon;
GRANT INSERT(name) ON TABLE public.combatants TO authenticated;
GRANT UPDATE(name) ON TABLE public.combatants TO authenticated;
GRANT INSERT(owner_id) ON TABLE public.combatants TO anon;
GRANT INSERT(owner_id) ON TABLE public.combatants TO authenticated;
GRANT INSERT(owner_name) ON TABLE public.combatants TO anon;
GRANT INSERT(owner_name) ON TABLE public.combatants TO authenticated;
GRANT INSERT(source) ON TABLE public.combatants TO anon;
GRANT UPDATE(source) ON TABLE public.combatants TO anon;
GRANT INSERT(source) ON TABLE public.combatants TO authenticated;
GRANT UPDATE(source) ON TABLE public.combatants TO authenticated;
GRANT INSERT(status) ON TABLE public.combatants TO anon;
GRANT UPDATE(status) ON TABLE public.combatants TO anon;
GRANT INSERT(status) ON TABLE public.combatants TO authenticated;
GRANT UPDATE(status) ON TABLE public.combatants TO authenticated;
GRANT INSERT(tags) ON TABLE public.combatants TO anon;
GRANT UPDATE(tags) ON TABLE public.combatants TO anon;
GRANT INSERT(tags) ON TABLE public.combatants TO authenticated;
GRANT UPDATE(tags) ON TABLE public.combatants TO authenticated;
GRANT INSERT(updated_at) ON TABLE public.combatants TO anon;
GRANT UPDATE(updated_at) ON TABLE public.combatants TO anon;
GRANT INSERT(updated_at) ON TABLE public.combatants TO authenticated;
GRANT UPDATE(updated_at) ON TABLE public.combatants TO authenticated;
GRANT UPDATE(favorite_combatant_id) ON TABLE public.users TO anon;
GRANT UPDATE(favorite_combatant_id) ON TABLE public.users TO authenticated;
GRANT UPDATE(favorite_combatant_name) ON TABLE public.users TO anon;
GRANT UPDATE(favorite_combatant_name) ON TABLE public.users TO authenticated;
GRANT UPDATE(updated_at) ON TABLE public.users TO anon;
GRANT UPDATE(updated_at) ON TABLE public.users TO authenticated;

REVOKE ALL ON SEQUENCE eights_private.bracket_slots_ordinal_seq FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION eights_private.apply_change(p_room text, p_actor text, p_round text, change jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.apply_round_stats(p_round jsonb, p_direction integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.archive_round(p_id text, p_keep text[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.as_told(p_combatant jsonb, p_bios jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.assistant_result_allowed(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.assistant_room_change_allowed(p_old jsonb, p_new jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.automatic_awards(target_layer text, scope text, games jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.ballot_nominees(p_room text, p_type text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.ballot_subject(p_room text, p_type text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.ballot_voters() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bot_picks(p_room text, p_entrants text[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_act(p_room_id text, p_action text, p_payload jsonb, p_request_id uuid, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_advance_opening(p_room text, p_action text, p jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_begin(p_room text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_commit(p_room text, p_structural boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_correct(p_room text, p_actor text, p_action text, p jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_current(p_room text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_draft_action(p_room text, p_actor text, p_action text, p_payload jsonb, p_seen bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_edit_bio(p_room text, p_actor text, p_is_host boolean, p jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_end_action(p_room text, p_action text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_finish_action(p_room text, p_actor text, p_action text, p jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_leave(p_room text, p_player text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_play_action(p_room text, p_actor text, p_can_host boolean, p_action text, p jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_player_name(p_room text, p_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_public(p_room text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_publish(p_room text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_relink(p_room text, p_old text, p_new text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_settings(s jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_spectate(p_room text, p_actor text, p_name text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_start_draft(p_room text, p_actor text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_start_round(p_room text, p_round text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_submit(p_room text, s eights_private.bracket_slots, p_actor text, p_work jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_trace(p_room text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_undo(p_room text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_view(p_room text, p_actor text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.bracket_voters(p_room text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.change_token(p_room text, p_round text, change jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.check_new_name(p_room text, p_kind text, p_name text, p_round text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.classic_admin_link_guest(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.classic_game_complete(p_data jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.classic_link_room_identity(p_room_id text, p_guest_token text, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.classic_publish_arenas(p_room_id text, p_ids text[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.classic_publish_combatants(p_room_id text, p_ids text[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.classic_uses(game jsonb, p_kind text, p_id text, p_owner text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.clean_work(p_work jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.clear_undone_mvp() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.completed_room_awards() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.completed_season_awards() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.continue_series(p_previous_id text, p_expected_revision bigint, p_new_room jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.count_text_version() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.current_assistant(p_room_id text, p_actor text, p_host_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.deal(p_room text, n integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.deal_arenas(p_rule text, p_pool integer, p_field integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.delegated_decline_allowed(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.delegated_evolution_allowed(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.delegated_merge_allowed(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.delegated_variant_exists(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.evolve_arena(p_room text, p_round text, p jsonb, p_author text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.fail(p_code text, p_message text, p_hint jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.fill_bot_slots(p_room text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.finished_games_with(p_kind text, p_id text, p_except text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.fix_bio(p_room text, p_id text, p_told text, p_new text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.guard_bracket_creation() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.guard_bracket_room() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.guard_classic_combatants() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.guard_game_handoff() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.guard_reveal() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.guard_room_ballots() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.guard_round_picks() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.hidden_ids(p_kind text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.hold_identities(p_ids text[], p_retiring boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.hold_publication() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.hold_writer() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.host_absent(game_id text, host_id text, checked_at timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.host_status(game_id text, claiming boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.human_player(game jsonb, actor text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.in_finished_game(p_kind text, p_id text, p_except text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.is_bot(p_room text, p_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.is_known(p_kind text, p_id text, p_owner text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.keep_bio(v jsonb, p_id text, p_bio text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.link_ballot_voter() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.make_form(p_room text, rd eights_private.bracket_rounds, p_parents text[], p_name text, p_bio text, p_actor text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.maker_of(p_room text, rd eights_private.bracket_rounds, p_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.merge_tags_raw(old_tag text, new_tag text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.move_player_records(p_old text, p_new text, p_room text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.move_withheld(p_guest text, p_actor text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.new_session(p_identity_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.now_ms() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.open_ballot(layer_name text, scope text, kind text, room_id text, games jsonb, pool text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.opening_steps(p_opening jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.player_combatant_edit_allowed(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.player_room_change_allowed(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.playlist_arenas(p_playlist text, p_actor text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.portrait_access_error(p_token text, p_combatant_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.portrait_conflict(p_combatant_id text, p_expected_version bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.portrait_needs_review() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.primary_parent(p_room text, rd eights_private.bracket_rounds, m jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.publish_championship(p_room text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.publish_completed_game() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.record_result(p_room text, p_round text, p jsonb, p_author text, p_revision boolean, p_correcting boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.refresh_ballot_names(p_room text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.refuse_bracket(p_room_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.release_demoted_helper() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.release_slot(p_slot text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.relink_all_brackets(p_old text, p_new text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.rename_choices(p_list jsonb, p_names jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.reopen_bios() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.replace_identity_references(p_value jsonb, p_old text, p_new text, p_context text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.replace_room_identity(p_value jsonb, p_old text, p_new text, p_context text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.retire_ballot(p_room text, p_type text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.reveal(p_kind text, p_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.reveal_classic_use() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.reveal_published() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.reword(p_room text, p_kind text, p_id text, p jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.room_join_allowed(p_old jsonb, p_new jsonb, p_actor text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.round_resolved(p_round jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.round_result(p_round jsonb, p_combatant_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.save_room_authorized(p_id text, p_data jsonb, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.season_ballots() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.session_identity(p_token text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.set_opening(p_room text, p_step text, p_index integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.show_arena(p_room text, p_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.show_championship(p_room text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.show_combatant(p_room text, p_id text, p_private boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.show_version(p_room text, v jsonb, p_private boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.stamp_round_results() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.stash_bracket_combatant() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.stash_undone_forms() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.swap_bio(p_bios jsonb, p_id text, p_old text, p_new text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.sync_room_round_stats() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.trash_portrait_file() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.watch_room_host() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION eights_private.withhold_creation() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.bump_room_revision() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.check_group_update() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_admin_end_bracket(p_room_id text, p_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_admin_link_guest(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_admin_link_guest_v1(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_admin_merge_tags(p_old text, p_new text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_admin_merge_users(p_drop_id text, p_keep_id text, p_room_updates jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_admin_reopen_bracket(p_room_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_admin_reset_pin(p_username text, p_pin text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_bracket_act(p_room_id text, p_action text, p_payload jsonb, p_request_id uuid, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_bracket_preview(p_room_id text, p_payload jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_bracket_view(p_room_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_can_edit_membership(p_group_id text, p_combatant_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_claim_host_assistance(p_room_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_continue_series(p_previous_id text, p_expected_revision bigint, p_new_room jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_current_actor() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_delete_stashed_combatant(p_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_delete_stashed_group(p_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_delete_stashed_playlist(p_id uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_end_series_draft(p_room_id text, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_guest_session() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_is_super_host() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_issue_guest_recovery(p_token text, p_room_id text, p_guest_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_leave_lobby(p_room_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_link_room_identity(p_room_id text, p_guest_token text, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_login(p_username text, p_pin text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_open_room_ballot(p_room_id text, p_revision bigint, p_kind text, p_pool text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_override_reveal(p_id text, p_data jsonb, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_owns_playlist(p_playlist_id uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_pick_round(p_room_id text, p_round_id text, p_fighter_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_portrait_begin(p_token text, p_combatant_id text, p_request_id uuid, p_submit boolean, p_expected_version bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_portrait_discard(p_files jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_portrait_finish(p_token text, p_request_id uuid, p_expected_version bigint, p_psd_path text, p_image_path text, p_size integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_portrait_open(p_token text, p_combatant_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_portrait_remove(p_id uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_portrait_trash(p_deleted jsonb, p_abandoned_after interval) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_publish_game_arenas(p_room_id text, p_ids text[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_publish_game_combatants(p_room_id text, p_ids text[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_redeem_guest_recovery(p_room_id text, p_recovery_token text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_register(p_token text, p_username text, p_pin text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_remove_draft_player(p_room_id text, p_player_id text, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_replace_combatant_groups(p_combatant_id text, p_group_ids text[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_replace_group_combatants(p_group_id text, p_combatant_ids text[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_replace_playlist_slots(p_playlist_id uuid, p_arena_ids text[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_revoke_guest_recovery(p_token text, p_room_id text, p_guest_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_revoke_session(p_token text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_room_heartbeat(p_room_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_round_writers(p_room text, p_round text, p_editor uuid, p_fighter text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_save_arena_variant(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_save_room_authorized(p_id text, p_data jsonb, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_save_room_authorized_v1(p_id text, p_data jsonb, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_save_room_authorized_v2(p_id text, p_data jsonb, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_save_room_authorized_v3(p_id text, p_data jsonb, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_save_room_authorized_v4(p_id text, p_data jsonb, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_save_room_variant(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_save_room_variant_v1(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_save_workshop_combatant(p_id text, p_name text, p_bio text, p_tags text[], p_group_ids text[], p_create boolean, p_status text, p_bio_history jsonb, p_expected_version integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_session(p_token text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_spectator_host_status(p_room_id text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_submit_ballot(p_award_id text, p_phase text, p_nominee_id text, p_close boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_superhost_arena_metadata(p_id text, p_tags text[], p_pools text[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_superhost_combatant_action(p_id text, p_action text, p_tags text[], p_note text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_transfer_game_host(p_room_id text, p_new_host text, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.eights_upsert_own_draft_combatant(p_id text, p_name text, p_bio text, p_owner_id text, p_owner_name text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_tag_suggestions(prefix text, limit_n integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.increment_combatant_stats(p_id text, p_wins integer, p_losses integer, p_draws integer, p_heart integer, p_angry integer, p_cry integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.merge_tags(old_tag text, new_tag text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.save_room(p_id text, p_data jsonb, p_expected_revision bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.sync_arena_reaction_counts() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION eights_private.hidden_ids(p_kind text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bump_room_revision() TO PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_group_update() TO PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.eights_admin_end_bracket(p_room_id text, p_revision bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.eights_admin_link_guest(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.eights_admin_merge_tags(p_old text, p_new text) TO service_role;
GRANT EXECUTE ON FUNCTION public.eights_admin_merge_users(p_drop_id text, p_keep_id text, p_room_updates jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.eights_admin_reopen_bracket(p_room_id text) TO service_role;
GRANT EXECUTE ON FUNCTION public.eights_admin_reset_pin(p_username text, p_pin text) TO service_role;
GRANT EXECUTE ON FUNCTION public.eights_bracket_act(p_room_id text, p_action text, p_payload jsonb, p_request_id uuid, p_expected_revision bigint) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_bracket_preview(p_room_id text, p_payload jsonb) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.eights_bracket_view(p_room_id text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.eights_can_edit_membership(p_group_id text, p_combatant_id text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_claim_host_assistance(p_room_id text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_continue_series(p_previous_id text, p_expected_revision bigint, p_new_room jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_current_actor() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_delete_stashed_combatant(p_id text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_delete_stashed_group(p_id text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_delete_stashed_playlist(p_id uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_end_series_draft(p_room_id text, p_expected_revision bigint) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_guest_session() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_is_super_host() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_issue_guest_recovery(p_token text, p_room_id text, p_guest_id text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_leave_lobby(p_room_id text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.eights_link_room_identity(p_room_id text, p_guest_token text, p_expected_revision bigint) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.eights_login(p_username text, p_pin text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_open_room_ballot(p_room_id text, p_revision bigint, p_kind text, p_pool text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_override_reveal(p_id text, p_data jsonb, p_expected_revision bigint) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.eights_owns_playlist(p_playlist_id uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_pick_round(p_room_id text, p_round_id text, p_fighter_id text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_portrait_begin(p_token text, p_combatant_id text, p_request_id uuid, p_submit boolean, p_expected_version bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.eights_portrait_discard(p_files jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.eights_portrait_finish(p_token text, p_request_id uuid, p_expected_version bigint, p_psd_path text, p_image_path text, p_size integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.eights_portrait_open(p_token text, p_combatant_id text) TO service_role;
GRANT EXECUTE ON FUNCTION public.eights_portrait_remove(p_id uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.eights_portrait_trash(p_deleted jsonb, p_abandoned_after interval) TO service_role;
GRANT EXECUTE ON FUNCTION public.eights_publish_game_arenas(p_room_id text, p_ids text[]) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.eights_publish_game_combatants(p_room_id text, p_ids text[]) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.eights_redeem_guest_recovery(p_room_id text, p_recovery_token text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_register(p_token text, p_username text, p_pin text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_remove_draft_player(p_room_id text, p_player_id text, p_expected_revision bigint) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_replace_combatant_groups(p_combatant_id text, p_group_ids text[]) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_replace_group_combatants(p_group_id text, p_combatant_ids text[]) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_replace_playlist_slots(p_playlist_id uuid, p_arena_ids text[]) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_revoke_guest_recovery(p_token text, p_room_id text, p_guest_id text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_revoke_session(p_token text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_room_heartbeat(p_room_id text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_round_writers(p_room text, p_round text, p_editor uuid, p_fighter text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.eights_save_arena_variant(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_save_room_authorized(p_id text, p_data jsonb, p_expected_revision bigint) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_save_room_variant(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_save_workshop_combatant(p_id text, p_name text, p_bio text, p_tags text[], p_group_ids text[], p_create boolean, p_status text, p_bio_history jsonb, p_expected_version integer) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_session(p_token text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_spectator_host_status(p_room_id text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_submit_ballot(p_award_id text, p_phase text, p_nominee_id text, p_close boolean) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_superhost_arena_metadata(p_id text, p_tags text[], p_pools text[]) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_superhost_combatant_action(p_id text, p_action text, p_tags text[], p_note text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_transfer_game_host(p_room_id text, p_new_host text, p_expected_revision bigint) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_upsert_own_draft_combatant(p_id text, p_name text, p_bio text, p_owner_id text, p_owner_name text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_tag_suggestions(prefix text, limit_n integer) TO PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.merge_tags(old_tag text, new_tag text) TO PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sync_arena_reaction_counts() TO PUBLIC, anon, authenticated, service_role;

ALTER PUBLICATION supabase_realtime ADD TABLE public.awards, public.combatant_portraits, public.rooms, public.votes;

-- No storage policies are added, so nobody can list, upload or read through the API.
-- Public images are reachable only by their long random path.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) VALUES
  ('portraits', 'portraits', true, 2097152, ARRAY['image/png']),
  ('portrait-drawings', 'portrait-drawings', false, 41943040, ARRAY['image/vnd.adobe.photoshop', 'image/png'])
  ON CONFLICT (id) DO UPDATE SET public = EXCLUDED.public, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;
