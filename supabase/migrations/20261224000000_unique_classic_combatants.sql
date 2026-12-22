-- Prevent duplicate combatant IDs in Classic rosters and rounds, reserve
-- active players' returning champions, keep assistant_result_allowed aligned
-- with single-copy scoring, and deduplicate fighter IDs in apply_round_stats
-- as a backstop for legacy rounds. No stored records are rewritten here.

CREATE OR REPLACE FUNCTION eights_private.guard_classic_combatants() RETURNS trigger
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

DROP TRIGGER IF EXISTS guard_classic_combatants ON public.rooms;
CREATE TRIGGER guard_classic_combatants BEFORE INSERT OR UPDATE OF data ON public.rooms FOR EACH ROW
  WHEN (NEW.data->>'mode' IS DISTINCT FROM 'brackets')
  EXECUTE FUNCTION eights_private.guard_classic_combatants();

REVOKE ALL ON FUNCTION eights_private.guard_classic_combatants() FROM PUBLIC, anon, authenticated;

-- Changed: align with single-copy owner-matched scoring in applyWinner/applyDraw/applyMerge
-- so Super Hosts and delegated players can resolve rounds in legacy rooms with duplicate IDs
-- (started from 20261222000000_single_source_rules.sql).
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

-- Changed: deduplicate selected parents by ID in legacy duplicate rounds while
-- passing all matching entries to assistant_result_allowed so either owner's
-- single-copy score is accepted (started from 20261217000000_fresh_install.sql).
CREATE OR REPLACE FUNCTION eights_private.delegated_merge_allowed(p_old jsonb, p_new jsonb, p_actor text) RETURNS boolean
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

-- Changed: prefer the delegated owner's copy of a duplicated ID in legacy
-- rounds when checking the merge parent (started from 20261217000000_fresh_install.sql).
CREATE OR REPLACE FUNCTION eights_private.delegated_variant_exists(p_old jsonb, p_new jsonb, p_actor text) RETURNS boolean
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

-- Changed: prefer the story owner's copy of a duplicated ID in legacy rounds
-- when checking the variant parent (started from 20261217000000_fresh_install.sql).
CREATE OR REPLACE FUNCTION public.eights_save_room_variant_v1(p_room_id text, p_expected_revision bigint, p_data jsonb, p_variant jsonb) RETURNS bigint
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

-- Changed: deduplicate fighter IDs per round so a duplicate ID in a legacy or
-- malformed round is scored at most once (started from 20261222000000_single_source_rules.sql).
CREATE OR REPLACE FUNCTION eights_private.apply_round_stats(p_round jsonb, p_direction integer) RETURNS void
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
