-- Roll back a final-round MVP with its round, including an open runoff or
-- co-award. The room row serializes this with the last ballot submission.
CREATE FUNCTION eights_private.clear_undone_mvp() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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
-- Runs before guard_room_ballots.
CREATE TRIGGER clear_undone_mvp BEFORE UPDATE ON public.rooms
  FOR EACH ROW WHEN (OLD.data ? 'mvpVote') EXECUTE FUNCTION eights_private.clear_undone_mvp();
