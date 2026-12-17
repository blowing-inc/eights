-- Derive global result counters from room transitions. Room updates and their
-- statistics commit together, including undo and edits to a resolved round.
CREATE FUNCTION eights_private.apply_round_stats(p_round jsonb, p_direction integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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
REVOKE ALL ON FUNCTION eights_private.apply_round_stats(jsonb,integer) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION eights_private.sync_room_round_stats()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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
REVOKE ALL ON FUNCTION eights_private.sync_room_round_stats() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER eights_sync_round_stats AFTER UPDATE OF data ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION eights_private.sync_room_round_stats();
REVOKE ALL ON FUNCTION public.increment_combatant_stats(text,integer,integer,integer,integer,integer,integer) FROM PUBLIC, anon, authenticated;
