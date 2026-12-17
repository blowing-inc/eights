-- Only a trusted transition can open a ballot. Keep the historical pool fixed,
-- but check the current host/owner and participants again at submission.
ALTER TABLE public.awards ADD COLUMN ballot_room_id text, ADD COLUMN result jsonb;
CREATE UNIQUE INDEX one_vote_per_phase ON public.votes(award_id,phase,voter_id);
CREATE UNIQUE INDEX one_primary_ballot ON public.awards(layer,scope_id,type)
  WHERE ballot_state IS NOT NULL OR result IS NOT NULL;

CREATE FUNCTION eights_private.open_ballot(layer_name text, scope text, kind text, room_id text, games jsonb, pool text DEFAULT 'full')
RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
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

CREATE FUNCTION public.eights_open_room_ballot(p_room_id text, p_revision bigint, p_kind text, p_pool text DEFAULT 'full')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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

CREATE FUNCTION eights_private.season_ballots() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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
CREATE TRIGGER season_ballots BEFORE INSERT OR UPDATE ON public.seasons
  FOR EACH ROW EXECUTE FUNCTION eights_private.season_ballots();

-- Null nominee is an abstention. A host close never submits a vote.
CREATE FUNCTION public.eights_submit_ballot(p_award_id text, p_phase text, p_nominee_id text DEFAULT NULL, p_close boolean DEFAULT false)
RETURNS public.awards LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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
  SELECT jsonb_object_agg(p->>'id',COALESCE(p->>'name','Guest')) INTO voters
    FROM public.rooms r, jsonb_array_elements(r.data->'players') p
    WHERE (r.id = context_room OR r.data->>'seasonId' = season_id)
      AND p->>'id' IS NOT NULL AND NOT COALESCE((p->>'isBot')::boolean,false);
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
    UPDATE public.awards SET ballot_state = jsonb_build_object('phase','runoff','lockedVoterIds','[]'::jsonb,'runoffPool',leaders),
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
REVOKE ALL ON FUNCTION public.eights_open_room_ballot(text,bigint,text,text), public.eights_submit_ballot(text,text,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_open_room_ballot(text,bigint,text,text), public.eights_submit_ballot(text,text,text,boolean) TO anon,authenticated;

-- Room saves cannot silently abandon an open ballot or swap its reference.
CREATE FUNCTION eights_private.guard_room_ballots() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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
CREATE TRIGGER guard_room_ballots BEFORE UPDATE ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION eights_private.guard_room_ballots();

DROP POLICY "public insert awards" ON public.awards;
DROP POLICY "public update awards" ON public.awards;
DROP POLICY "public insert votes" ON public.votes;
DROP POLICY "public read votes" ON public.votes;
CREATE POLICY "own or resolved picks" ON public.votes FOR SELECT TO anon,authenticated
  USING (voter_id = public.eights_current_actor() OR EXISTS (
    SELECT 1 FROM public.awards a WHERE a.id = award_id AND a.result IS NOT NULL));
REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON public.awards,public.votes FROM anon,authenticated,PUBLIC;
DROP FUNCTION public.eights_record_game_mvp(text,text,text);
