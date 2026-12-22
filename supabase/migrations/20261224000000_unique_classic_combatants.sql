-- Prevent duplicate combatant IDs in Classic rosters and rounds, and deduplicate
-- fighter IDs in eights_private.apply_round_stats as a backstop for legacy rounds.
-- No stored records are rewritten here.

CREATE OR REPLACE FUNCTION eights_private.guard_classic_combatants() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  new_roster_ids text[];
  old_roster_ids text[];
BEGIN
  -- Roster check: only validate when the multiset of combatant IDs changes, so
  -- pre-existing legacy rooms are never wedged during round resolution or merges.
  IF TG_OP = 'INSERT' OR NEW.data->'combatants' IS DISTINCT FROM OLD.data->'combatants' THEN
    SELECT COALESCE(array_agg(id ORDER BY id), '{}'::text[])
    INTO new_roster_ids
    FROM (
      SELECT CASE WHEN jsonb_typeof(c) = 'object' THEN c->>'id' END AS id
      FROM jsonb_each(CASE WHEN jsonb_typeof(NEW.data->'combatants') = 'object' THEN NEW.data->'combatants' ELSE '{}'::jsonb END) roster,
        LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(roster.value) = 'array' THEN roster.value ELSE '[]'::jsonb END) c
    ) ids
    WHERE id IS NOT NULL;

    IF TG_OP = 'UPDATE' THEN
      SELECT COALESCE(array_agg(id ORDER BY id), '{}'::text[])
      INTO old_roster_ids
      FROM (
        SELECT CASE WHEN jsonb_typeof(c) = 'object' THEN c->>'id' END AS id
        FROM jsonb_each(CASE WHEN jsonb_typeof(OLD.data->'combatants') = 'object' THEN OLD.data->'combatants' ELSE '{}'::jsonb END) roster,
          LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(roster.value) = 'array' THEN roster.value ELSE '[]'::jsonb END) c
      ) ids
      WHERE id IS NOT NULL;
    END IF;

    IF TG_OP = 'INSERT' OR new_roster_ids IS DISTINCT FROM old_roster_ids THEN
      IF EXISTS (SELECT 1 FROM unnest(new_roster_ids) AS id GROUP BY id HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'That combatant is already in this game' USING ERRCODE = '23505';
      END IF;
    END IF;
  END IF;

  -- Round check: reject any newly added or modified round whose combatants list
  -- repeats a combatant ID.
  IF (TG_OP = 'INSERT' OR NEW.data->'rounds' IS DISTINCT FROM OLD.data->'rounds')
     AND jsonb_typeof(NEW.data->'rounds') = 'array' THEN
    IF EXISTS (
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
        AND EXISTS (SELECT 1 FROM unnest(cur_ids.ids) AS id GROUP BY id HAVING count(*) > 1)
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
