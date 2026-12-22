-- Changed: mark SECURITY DEFINER so direct service_role room updates (admin End game)
-- succeed during voting/vote without granting EXECUTE on public.eights_current_actor
-- (started from 20261219000000_withdraw_pick.sql).
CREATE OR REPLACE FUNCTION eights_private.guard_round_picks() RETURNS trigger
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

REVOKE ALL ON FUNCTION eights_private.guard_round_picks() FROM PUBLIC, anon, authenticated;
