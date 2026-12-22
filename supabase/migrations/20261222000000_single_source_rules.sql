-- Keep round-outcome scoring in one SQL helper (eights_private.round_result),
-- matching roundResultFor in src/gameLogic.js.
-- No stored records or awards are rewritten here.

-- Single source of truth for a combatant's scoring outcome in a round.
-- Returns 'win', 'loss', 'draw', or NULL (unresolved, or left out of a merge).
CREATE OR REPLACE FUNCTION eights_private.round_result(p_round jsonb, p_combatant_id text) RETURNS text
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

-- Changed: delegate per-combatant outcome classification to eights_private.round_result
-- (started from 20261218000000_resolved_round_stats.sql). Also fixes treating JSON null
-- merge as a merge object, and handles legacy boolean draw: true consistently.
CREATE OR REPLACE FUNCTION eights_private.apply_round_stats(p_round jsonb, p_direction integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE fighter jsonb; fighter_id text; result text; heart integer; angry integer; cry integer;
BEGIN
  IF p_round#>>'{winner,id}' IS NULL
     AND p_round->'draw' IS DISTINCT FROM 'true'::jsonb
     AND jsonb_typeof(p_round->'draw') IS DISTINCT FROM 'object'
     AND jsonb_typeof(p_round->'merge') IS DISTINCT FROM 'object' THEN RETURN; END IF;
  FOR fighter IN SELECT value FROM jsonb_array_elements(COALESCE(p_round->'combatants','[]'::jsonb)) ORDER BY value->>'id' LOOP
    fighter_id := fighter->>'id';
    IF fighter_id IS NULL THEN CONTINUE; END IF;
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

-- Changed: delegate per-combatant outcome classification to eights_private.round_result
-- (started from 20261221000000_records_follow_the_player.sql) and include merge-only rounds.
CREATE OR REPLACE FUNCTION eights_private.automatic_awards(target_layer text, scope text, games jsonb) RETURNS void
language sql set search_path = '' as $$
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

-- Changed: delegate per-combatant outcome classification to eights_private.round_result
-- (started from 20261217000000_fresh_install.sql, newest definition).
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
      outcome := eights_private.round_result(new_round, fighter_id);
      IF outcome IS NULL THEN RETURN false; END IF;
      add_wins := CASE WHEN outcome = 'win' THEN 1 ELSE 0 END;
      add_losses := CASE WHEN outcome = 'loss' THEN 1 ELSE 0 END;
      add_draws := CASE WHEN outcome = 'draw' THEN 1 ELSE 0 END;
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

REVOKE ALL ON FUNCTION eights_private.round_result(jsonb, text) FROM PUBLIC, anon, authenticated;

-- True when a Classic room has completed all scheduled rounds (matching totalRoundsFor
-- in src/gameLogic.js) or closed normally (phase = 'ended'), excluding dev/early/cancelled rooms.
CREATE OR REPLACE FUNCTION eights_private.classic_game_complete(p_data jsonb) RETURNS boolean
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

REVOKE ALL ON FUNCTION eights_private.classic_game_complete(jsonb) FROM PUBLIC, anon, authenticated;

-- Changed: treat naturally completed Classic games in phase = 'battle' as finished via
-- eights_private.classic_game_complete (started from 20261221000000_records_follow_the_player.sql).
CREATE OR REPLACE FUNCTION eights_private.finished_games_with(p_kind text, p_id text, p_except text) RETURNS SETOF text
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

-- Changed: guard publication using eights_private.classic_game_complete inside SECURITY DEFINER
-- instead of the trigger WHEN clause so direct service_role updates (e.g. admin-action end game)
-- need no EXECUTE/USAGE grant on eights_private. Also publish when an already-complete room closes
-- to phase = 'ended' so pre-upgrade games with lost client publish calls still publish at room close
-- (started from 20261221000000_records_follow_the_player.sql).
CREATE OR REPLACE FUNCTION eights_private.publish_completed_game() RETURNS trigger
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

-- Changed: make SECURITY DEFINER and check eights_private.classic_game_complete inside the body
-- instead of the trigger WHEN clause so direct service_role updates require no schema grants
-- (started from 20261221000000_records_follow_the_player.sql).
CREATE OR REPLACE FUNCTION eights_private.hold_publication() RETURNS trigger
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

DROP TRIGGER IF EXISTS publish_completed_game ON public.rooms;
CREATE TRIGGER publish_completed_game AFTER UPDATE OF data ON public.rooms FOR EACH ROW
  WHEN (new.data->>'mode' is distinct from 'brackets'
    and (new.data->'rounds' is distinct from old.data->'rounds'
      or new.data->>'phase' is distinct from old.data->>'phase'
      or new.data->>'devMode' is distinct from old.data->>'devMode'
      or new.data->>'endedEarly' is distinct from old.data->>'endedEarly'
      or new.data->>'cancelledAt' is distinct from old.data->>'cancelledAt'
      or new.data->'players' is distinct from old.data->'players'
      or new.data->'combatants' is distinct from old.data->'combatants'))
  EXECUTE FUNCTION eights_private.publish_completed_game();

DROP TRIGGER IF EXISTS hold_publication ON public.rooms;
CREATE TRIGGER hold_publication BEFORE UPDATE OF data ON public.rooms FOR EACH ROW
  WHEN (new.data->>'mode' is distinct from 'brackets'
    and (new.data->'rounds' is distinct from old.data->'rounds'
      or new.data->>'phase' is distinct from old.data->>'phase'
      or new.data->>'devMode' is distinct from old.data->>'devMode'
      or new.data->>'endedEarly' is distinct from old.data->>'endedEarly'
      or new.data->>'cancelledAt' is distinct from old.data->>'cancelledAt'
      or new.data->'players' is distinct from old.data->'players'
      or new.data->'combatants' is distinct from old.data->'combatants'))
  EXECUTE FUNCTION eights_private.hold_publication();
