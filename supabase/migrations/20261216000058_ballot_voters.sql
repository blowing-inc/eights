-- Seal voter eligibility at opening, including for an ended season. New games
-- or roster changes cannot add votes to a ballot already in progress.
CREATE FUNCTION eights_private.ballot_voters() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE voters jsonb;
BEGIN
  SELECT jsonb_object_agg(p->>'id',COALESCE(p->>'name','Guest')) INTO voters
    FROM public.rooms r, jsonb_array_elements(r.data->'players') p
    WHERE (r.id = NEW.ballot_room_id OR (NEW.layer = 'season' AND r.data->>'seasonId' = NEW.scope_id))
      AND p->>'id' IS NOT NULL AND NOT COALESCE((p->>'isBot')::boolean,false);
  NEW.ballot_state := NEW.ballot_state || jsonb_build_object('voters',COALESCE(voters,'{}'::jsonb));
  RETURN NEW;
END;
$$;
CREATE TRIGGER ballot_voters BEFORE INSERT ON public.awards
  FOR EACH ROW WHEN (NEW.ballot_state IS NOT NULL) EXECUTE FUNCTION eights_private.ballot_voters();

-- A verified guest-to-account link moves the existing seat, including its
-- current lock and any nomination. It never grants a second pick.
CREATE FUNCTION eights_private.link_ballot_voter() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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
CREATE TRIGGER link_ballot_voter AFTER UPDATE ON public.rooms FOR EACH ROW
  WHEN (OLD.data->'players' IS DISTINCT FROM NEW.data->'players') EXECUTE FUNCTION eights_private.link_ballot_voter();

-- Null nominee is an abstention. A host close never submits a vote.
CREATE OR REPLACE FUNCTION public.eights_submit_ballot(p_award_id text, p_phase text, p_nominee_id text DEFAULT NULL, p_close boolean DEFAULT false)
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
    UPDATE public.awards SET ballot_state = jsonb_build_object('phase','runoff','lockedVoterIds','[]'::jsonb,'runoffPool',leaders,'voters',voters),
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
