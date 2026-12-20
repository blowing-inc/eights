-- A null fighter clears the caller's pick without counting a null vote.
CREATE OR REPLACE FUNCTION eights_private.guard_round_picks() RETURNS trigger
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

CREATE OR REPLACE FUNCTION public.eights_pick_round(p_room_id text, p_round_id text, p_fighter_id text) RETURNS jsonb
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
