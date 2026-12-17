-- Idempotent game-scoped MVP recording avoids broad combatant update access.
CREATE TABLE eights_private.game_mvp_records (
  room_id text NOT NULL,
  award_id text NOT NULL,
  combatant_id text NOT NULL,
  PRIMARY KEY (room_id,award_id,combatant_id)
);

CREATE FUNCTION public.eights_record_game_mvp(p_room_id text, p_award_id text, p_combatant_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor(); room_data jsonb; award public.awards%ROWTYPE;
DECLARE vote_phase text; total_votes integer; winner_votes integer; entry jsonb;
BEGIN
  SELECT data INTO room_data FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF actor IS NULL OR room_data IS NULL OR room_data->>'host' IS DISTINCT FROM actor OR
     room_data->'mvpVote'->>'awardId' IS DISTINCT FROM p_award_id THEN
    RAISE EXCEPTION 'Only the game host can record its MVP' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO award FROM public.awards WHERE scope_id = p_room_id AND scope_type = 'game' AND layer = 'game'
    AND type = 'mvp' AND recipient_type = 'combatant' AND recipient_id = p_combatant_id AND awarded_at IS NOT NULL
    AND (id = p_award_id OR (co_award AND awarded_at = (SELECT awarded_at FROM public.awards WHERE id = p_award_id))) LIMIT 1;
  IF award.id IS NULL OR NOT EXISTS (SELECT 1 FROM public.awards WHERE id = p_award_id AND scope_id = p_room_id
    AND type = 'mvp' AND awarded_at IS NOT NULL) OR NOT EXISTS (
      SELECT 1 FROM jsonb_each(COALESCE(room_data->'combatants','{}'::jsonb)) roster,
        LATERAL jsonb_array_elements(roster.value) fighter WHERE fighter->>'id' = p_combatant_id
    ) THEN RAISE EXCEPTION 'This combatant did not receive this game MVP' USING ERRCODE = '42501'; END IF;
  vote_phase := CASE WHEN EXISTS (SELECT 1 FROM public.votes WHERE award_id = p_award_id AND phase = 'runoff') THEN 'runoff' ELSE 'nomination' END;
  SELECT count(*), count(*) FILTER (WHERE nominee_id = p_combatant_id) INTO total_votes,winner_votes
    FROM public.votes WHERE award_id = p_award_id AND phase = vote_phase;
  entry := jsonb_build_object('gameCode',room_data->>'code',
    'voteShare',CASE WHEN total_votes = 0 THEN 0 ELSE round(winner_votes::numeric * 100 / total_votes)::integer END,
    'coMvp',award.co_award);
  INSERT INTO eights_private.game_mvp_records (room_id,award_id,combatant_id)
    VALUES (p_room_id,p_award_id,p_combatant_id) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.combatants SET mvp_record = mvp_record || jsonb_build_array(entry), updated_at = now() WHERE id = p_combatant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'MVP combatant not found' USING ERRCODE = '23503'; END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_record_game_mvp(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_record_game_mvp(text,text,text) TO anon, authenticated;
