-- Brackets: optional awards, the championship, early ends, reopening and linked identities.
-- Awards run on the existing ballots. Only publishing turns a bracket into permanent credit.

alter table public.awards drop constraint awards_recipient_type_check, add constraint awards_recipient_type_check
  check (recipient_type in ('combatant','player','round','arena'));
alter table public.votes drop constraint votes_nominee_type_check, add constraint votes_nominee_type_check
  check (nominee_type in ('combatant','player','round','arena'));
create unique index bracket_distinctions on public.awards (layer, scope_id, type, recipient_id) where type in ('champion','runner_up');

-- Everything that really happened, and nothing a correction replaced.
create function eights_private.ballot_nominees(p_room text, p_type text) returns jsonb
language sql stable set search_path = '' as $$
  with played as (
    select r.* from eights_private.bracket_trace(p_room) t join eights_private.bracket_rounds r on r.id = t.round_id where t.state = 'resolved'
  ), choices as (
    select f.id, f.snapshot->>'name' name, 'combatant' kind, '' detail from eights_private.bracket_forms f
      where p_type = 'memorable_combatant' and f.room_id = p_room and f.kind = 'combatant'
        and f.id in (select unnest(entrants) from played union select advance_id from played)
    union all
    select p.id, 'Round ' || p.number || ': ' || (select string_agg(f.snapshot->>'name', ' vs. ' order by array_position(p.entrants, f.id))
        from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant' and f.id = any (p.entrants)), 'round',
      array_to_string(p.entrants, ',') || ':' || (p.outcome->>'type') || ':' || coalesce(p.outcome->>'winnerId', '') || ':' || coalesce(p.advance_id, '') || ':' || p.arena_id
      from played p where p_type = 'memorable_round'
    union all
    select f.id, f.snapshot->>'name', 'arena', '' from eights_private.bracket_forms f
      where p_type = 'favorite_arena' and f.room_id = p_room and f.kind = 'arena' and f.id in (select arena_id from played)
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'type', kind, 'detail', detail) order by name, id), '[]') from choices
$$;

-- What a ballot is about. Spelling is not part of it, so fixing a typo never reopens a vote.
create function eights_private.ballot_subject(p_room text, p_type text) returns text
language sql stable set search_path = '' as $$
  select md5(coalesce(string_agg((n->>'id') || '=' || (n->>'detail'), ';' order by n->>'id'), '')) from jsonb_array_elements(eights_private.ballot_nominees(p_room, p_type)) n
$$;

create function eights_private.rename_choices(p_list jsonb, p_names jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(case when p_names ? (c->>'id') then c || jsonb_build_object('name', p_names->(c->>'id')) else c end order by n), '[]')
  from jsonb_array_elements(p_list) with ordinality l(c, n)
$$;

create function eights_private.refresh_ballot_names(p_room text) returns void
language plpgsql set search_path = '' as $$
declare entry record; names jsonb;
begin
  for entry in select key, value->>'awardId' id from eights_private.brackets b, jsonb_each(b.awards) where b.room_id = p_room loop
    select jsonb_object_agg(n->>'id', n->'name') into names from jsonb_array_elements(eights_private.ballot_nominees(p_room, entry.key)) n;
    if names is null then continue; end if;
    update public.awards a set result = fresh.result, ballot_state = fresh.state, updated_at = now() from (
      select id, case when result is not null then eights_private.rename_choices(result, names) end result,
        case when ballot_state is not null then ballot_state || case when ballot_state ? 'nominees' then jsonb_build_object('nominees', eights_private.rename_choices(ballot_state->'nominees', names)) else '{}' end
          || case when ballot_state ? 'runoffPool' then jsonb_build_object('runoffPool', eights_private.rename_choices(ballot_state->'runoffPool', names)) else '{}' end end state
      from public.awards where id = entry.id) fresh
      where a.id = fresh.id and (a.result is distinct from fresh.result or a.ballot_state is distinct from fresh.state);
    update public.votes set nominee_name = names->>nominee_id where award_id = entry.id and names ? nominee_id and nominee_name <> names->>nominee_id;
  end loop;
end;
$$;

-- Someone who has left cannot hold a ballot open.
CREATE OR REPLACE FUNCTION eights_private.ballot_voters() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE voters jsonb;
BEGIN
  SELECT jsonb_object_agg(p->>'id',COALESCE(p->>'name','Guest')) INTO voters
    FROM public.rooms r, jsonb_array_elements(r.data->'players') p
    WHERE (r.id = NEW.ballot_room_id OR (NEW.layer = 'season' AND r.data->>'seasonId' = NEW.scope_id))
      AND p->>'id' IS NOT NULL AND NOT COALESCE((p->>'isBot')::boolean,false) AND NOT COALESCE((p->>'left')::boolean,false);
  NEW.ballot_state := NEW.ballot_state || jsonb_build_object('voters',COALESCE(voters,'{}'::jsonb));
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.eights_submit_ballot(p_award_id text, p_phase text, p_nominee_id text DEFAULT NULL::text, p_close boolean DEFAULT false) RETURNS public.awards
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
  IF a.layer = 'game' AND room_data->>'mode' = 'brackets' AND room_data->>'phase' = 'review' AND EXISTS (
    SELECT FROM eights_private.brackets b WHERE b.room_id = context_room AND b.awards->a.type->>'awardId' = a.id
      AND b.awards->a.type->>'accepted' = eights_private.ballot_subject(context_room,a.type)) THEN
    authority := room_data->>'host';
    IF eights_private.current_assistant(context_room,actor,authority) THEN authority := actor; END IF;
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
        VALUES(gen_random_uuid()::text,a.id,actor,voters->>actor,p_nominee_id,COALESCE(nominee->>'type','combatant'),nominee->>'name',p_phase);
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

  -- A bracket keeps the result aside. Publishing the championship hands out the awards.
  IF room_data->>'mode' = 'brackets' THEN
    UPDATE public.awards SET result = COALESCE(leaders,'[]'::jsonb),ballot_state = NULL,co_award = shared,updated_at = stamp
      WHERE id = a.id RETURNING * INTO a;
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

-- Set a ballot aside with its votes.
create function eights_private.retire_ballot(p_room text, p_type text) returns void
language plpgsql set search_path = '' as $$
declare old_id text;
begin
  select awards->p_type->>'awardId' into old_id from eights_private.brackets where room_id = p_room;
  if old_id is null then return; end if;
  update eights_private.brackets set awards = awards - p_type, award_history = award_history || jsonb_build_array(jsonb_build_object(
      'award', (select to_jsonb(a) from public.awards a where a.id = old_id),
      'votes', (select coalesce(jsonb_agg(to_jsonb(v)), '[]') from public.votes v where v.award_id = old_id), 'replacedAt', now())) where room_id = p_room;
  delete from public.votes where award_id = old_id;
  delete from public.awards where id = old_id;
end;
$$;

create function eights_private.bracket_publish(p_room text) returns void
language plpgsql set search_path = '' as $$
declare
  game jsonb; b eights_private.brackets%rowtype; final eights_private.bracket_rounds%rowtype; entry record; winner jsonb;
  stats jsonb := '[]'; fighters text[] := '{}'; places text[] := '{}'; lists text[] := '{}'; granted text[] := '{}'; champions text[]; second text; new_id text; version jsonb;
  credit boolean;
begin
  select data into game from public.rooms where id = p_room;
  select * into b from eights_private.brackets where room_id = p_room;
  for entry in select key, value from jsonb_each(b.awards) loop
    if entry.value->>'accepted' is distinct from eights_private.ballot_subject(p_room, entry.key) then
      perform eights_private.fail('invalid', 'A correction changed what an award vote was about. Review it before publishing.');
    end if;
    if exists (select from public.awards where id = entry.value->>'awardId' and ballot_state is not null) then
      perform eights_private.fail('invalid', 'Close the open award vote before publishing.');
    end if;
  end loop;

  -- A test game leaves a record but earns nothing.
  credit := not coalesce((game->>'devMode')::boolean, false);
  if credit then
    for final in select * from eights_private.bracket_rounds where room_id = p_room order by number loop
      version := eights_private.show_version(p_room, to_jsonb(final), true);
      perform eights_private.apply_round_stats(version, 1);
      stats := stats || jsonb_build_array(jsonb_build_object('combatants', (select jsonb_agg(jsonb_build_object('id', c->'id')) from jsonb_array_elements(version->'combatants') c),
        'winner', version->'winner', 'draw', version->'draw', 'drawOutcome', version->'drawOutcome', 'merge', version->'merge', 'playerReactions', version->'playerReactions'));
    end loop;
    with active as (
      select entity_id id from eights_private.bracket_slots where room_id = p_room and kind = 'combatant'
      union select outcome->>'toId' from eights_private.bracket_rounds where room_id = p_room
    ), published as (
      update public.combatants c set status = 'published', updated_at = now() from active where c.id = active.id and c.status = 'stashed' returning c.id
    ) select coalesce(array_agg(id), '{}') into fighters from published;
    with active as (
      select arena_id id from eights_private.bracket_rounds where room_id = p_room
      union select arena_evolution->>'toId' from eights_private.bracket_rounds where room_id = p_room
    ), published as (
      update public.arenas a set status = 'published', updated_at = now() from active where a.id = active.id and a.status = 'stashed' returning a.id
    ) select coalesce(array_agg(id), '{}') into places from published;
    if game->'settings'->>'arenaSource' <> 'players' then
      with published as (update public.arena_playlists set status = 'published', updated_at = now()
        where id::text = game->'settings'->>'playlistId' and owner_id = game->>'host' and status = 'stashed' returning id::text)
      select coalesce(array_agg(id), '{}') into lists from published;
    end if;

    select * into final from eights_private.bracket_rounds where room_id = p_room order by number desc limit 1;
    champions := case when final.outcome->>'type' = 'draw' then final.entrants else array[final.advance_id] end;
    if final.outcome->>'type' = 'win' then select id into second from unnest(final.entrants) id where id <> final.outcome->>'winnerId'; end if;
    for entry in select id, 'champion' kind from unnest(champions) id union all select second, 'runner_up' where second is not null loop
      new_id := gen_random_uuid()::text;
      insert into public.awards (id, type, layer, scope_id, scope_type, recipient_type, recipient_id, recipient_name, co_award, awarded_at)
        select new_id, entry.kind, 'game', p_room, 'game', 'combatant', f.id, f.snapshot->>'name', entry.kind = 'champion' and cardinality(champions) > 1, now()
        from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant' and f.id = entry.id;
      granted := granted || new_id;
    end loop;
    for entry in select a.* from eights_private.brackets x, jsonb_each(x.awards) e join public.awards a on a.id = e.value->>'awardId' where x.room_id = p_room loop
      for winner in select value from jsonb_array_elements(entry.result) loop
        if winner->>'id' = entry.result#>>'{0,id}' then
          update public.awards set recipient_id = winner->>'id', recipient_name = winner->>'name', awarded_at = now(), updated_at = now() where id = entry.id;
        else
          new_id := gen_random_uuid()::text;
          insert into public.awards (id, type, layer, scope_id, scope_type, recipient_type, recipient_id, recipient_name, co_award, awarded_at)
            values (new_id, entry.type, 'game', p_room, 'game', entry.recipient_type, winner->>'id', winner->>'name', true, now());
          granted := granted || new_id;
        end if;
      end loop;
    end loop;
  end if;
  -- Exactly what was granted, so an admin correction can take back that and nothing else.
  update eights_private.brackets set phase = 'ended', ended_reason = 'published', ended_at = now(), publication = jsonb_build_object(
    'at', eights_private.now_ms(), 'stats', stats, 'combatants', to_jsonb(fighters), 'arenas', to_jsonb(places), 'playlists', to_jsonb(lists), 'awards', to_jsonb(granted))
    where room_id = p_room;
end;
$$;

create function eights_private.bracket_finish_action(p_room text, p_actor text, p_action text, p jsonb) returns void
language plpgsql set search_path = '' as $$
declare kind text := p->>'type'; nominees jsonb; current_award jsonb; new_id text := gen_random_uuid()::text; subject text;
begin
  if p_action = 'publish' then perform eights_private.bracket_publish(p_room); return; end if;
  if kind is null or kind not in ('memorable_combatant','memorable_round','favorite_arena') then
    perform eights_private.fail('invalid', 'That award is not part of a bracket.');
  end if;
  select awards->kind into current_award from eights_private.brackets where room_id = p_room;
  subject := eights_private.ballot_subject(p_room, kind);
  if p_action = 'open_award' then
    if current_award->>'accepted' = subject then perform eights_private.fail('invalid', 'That vote has already been called.'); end if;
    perform eights_private.retire_ballot(p_room, kind);
    select jsonb_agg(n - 'detail') into nominees from jsonb_array_elements(eights_private.ballot_nominees(p_room, kind)) n;
    insert into public.awards (id, type, layer, scope_id, scope_type, recipient_type, ballot_room_id, ballot_state)
      values (new_id, kind, 'game', p_room, 'game', nominees#>>'{0,type}', p_room,
        jsonb_build_object('phase', 'nomination', 'nominees', nominees, 'lockedVoterIds', '[]'::jsonb));
    update eights_private.brackets set awards = awards || jsonb_build_object(kind, jsonb_build_object('awardId', new_id, 'accepted', subject)) where room_id = p_room;
    return;
  end if;
  if current_award is null then perform eights_private.fail('invalid', 'That vote has not been called.'); end if;
  -- The way out of a vote nobody will finish, or one that no longer fits.
  if p->'discard' = 'true' then perform eights_private.retire_ballot(p_room, kind); return; end if;
  if exists (select from public.awards a where a.id = current_award->>'awardId' and (a.result is null or exists (
      select from jsonb_array_elements(a.result) r where not eights_private.ballot_nominees(p_room, kind) @> jsonb_build_array(jsonb_build_object('id', r->'id'))))) then
    perform eights_private.fail('invalid', 'This result no longer fits the bracket. Vote again or leave the award out.');
  end if;
  update eights_private.brackets set awards = jsonb_set(awards, array[kind,'accepted'], to_jsonb(subject)) where room_id = p_room;
end;
$$;

create function eights_private.bracket_end_action(p_room text, p_action text) returns void
language plpgsql set search_path = '' as $$
declare b eights_private.brackets%rowtype;
begin
  select * into b from eights_private.brackets where room_id = p_room;
  if p_action = 'end_early' then
    update eights_private.brackets set resume_phase = phase, phase = 'ended', ended_reason = 'early', ended_at = now() where room_id = p_room;
  elsif b.ended_reason = 'early' then
    update eights_private.brackets set phase = resume_phase, resume_phase = null, ended_reason = null, ended_at = null where room_id = p_room;
  else perform eights_private.fail('not_allowed', 'This championship is published. An admin can reopen it.');
  end if;
end;
$$;

-- ── Admin ───────────────────────────────────────────────────────────────────
create function public.eights_admin_end_bracket(p_room_id text, p_revision bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare room public.rooms%rowtype;
begin
  select * into room from public.rooms where id = p_room_id for update;
  if room.data->>'mode' is distinct from 'brackets' or room.data->>'phase' = 'ended' then raise exception 'This bracket cannot be ended' using errcode = '22023'; end if;
  if room.revision is distinct from p_revision then raise exception 'Game changed; refresh and try again' using errcode = '40001'; end if;
  if exists (select from eights_private.brackets where room_id = p_room_id) then
    perform eights_private.bracket_end_action(p_room_id, 'end_early');
    perform eights_private.bracket_commit(p_room_id);
    return;
  end if;
  perform set_config('eights.bracket_write', 'on', true);
  update public.rooms set data = data || '{"phase":"ended","endedEarly":true,"endedByAdmin":true}', updated_at = now() where id = p_room_id;
  perform set_config('eights.bracket_write', 'off', true);
end;
$$;

-- Reopen an early end, or take back a published championship so the host can correct it.
create function public.eights_admin_reopen_bracket(p_room_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare b eights_private.brackets%rowtype; round jsonb;
begin
  perform 1 from public.rooms where id = p_room_id for update;
  select * into b from eights_private.brackets where room_id = p_room_id;
  if b.phase is distinct from 'ended' then raise exception 'This bracket is not ended' using errcode = '22023'; end if;
  if b.ended_reason = 'early' then perform eights_private.bracket_end_action(p_room_id, 'reopen');
  else
    for round in select value from jsonb_array_elements(b.publication->'stats') loop perform eights_private.apply_round_stats(round, -1); end loop;
    update public.combatants set status = 'stashed', updated_at = now() where b.publication->'combatants' ? id and status = 'published';
    update public.arenas set status = 'stashed', updated_at = now() where b.publication->'arenas' ? id and status = 'published';
    update public.arena_playlists set status = 'stashed', updated_at = now() where b.publication->'playlists' ? id::text and status = 'published';
    delete from public.awards where b.publication->'awards' ? id;
    update public.awards set recipient_id = null, recipient_name = null, awarded_at = null, updated_at = now()
      where id in (select value->>'awardId' from jsonb_each(b.awards));
    update eights_private.brackets set phase = 'review', ended_reason = null, ended_at = null, publication = null,
      award_history = award_history || jsonb_build_array(jsonb_build_object('publication', b.publication, 'reopenedAt', now())) where room_id = p_room_id;
  end if;
  perform eights_private.bracket_commit(p_room_id);
end;
$$;

-- ── One person, two identities ──────────────────────────────────────────────
-- IDs are unguessable and quoted in JSON, so an exact token swap reaches every nested record.
create function eights_private.bracket_relink(p_room text, p_old text, p_new text) returns void
language plpgsql set search_path = '' as $$
declare a text := to_jsonb(p_old)::text; z text := to_jsonb(p_new)::text;
begin
  perform set_config('eights.bracket_write', 'on', true);
  update public.rooms set data = eights_private.replace_room_identity(data, p_old, p_new), updated_at = now()
    where id = p_room and data is distinct from eights_private.replace_room_identity(data, p_old, p_new);
  perform set_config('eights.bracket_write', 'off', true);
  update eights_private.bracket_forms set snapshot = replace(snapshot::text, a, z)::jsonb, submitted_by = case when submitted_by = p_old then p_new else submitted_by end
    where room_id = p_room;
  update eights_private.bracket_slots set assignee = case when assignee = p_old then p_new else assignee end,
    submitted_by = case when submitted_by = p_old then p_new else submitted_by end where room_id = p_room and p_old in (assignee, submitted_by);
  update eights_private.bracket_work w set author = p_new from eights_private.bracket_slots s where s.id = w.slot_id and s.room_id = p_room and w.author = p_old;
  update eights_private.bracket_rounds set picks = replace(picks::text, a, z)::jsonb, prior_votes = replace(prior_votes::text, a, z)::jsonb,
    reactions = replace(reactions::text, a, z)::jsonb, chat = replace(chat::text, a, z)::jsonb, pending = replace(pending::text, a, z)::jsonb,
    outcome = replace(outcome::text, a, z)::jsonb, arena_evolution = replace(arena_evolution::text, a, z)::jsonb,
    superseded = replace(superseded::text, a, z)::jsonb where room_id = p_room;
  update eights_private.brackets set award_history = replace(award_history::text, a, z)::jsonb, publication = replace(publication::text, a, z)::jsonb where room_id = p_room;
  update eights_private.bracket_requests set actor = p_new where room_id = p_room and actor = p_old;
end;
$$;

alter function public.eights_link_room_identity(text,text,bigint) set schema eights_private;
alter function eights_private.eights_link_room_identity(text,text,bigint) rename to classic_link_room_identity;
create function public.eights_link_room_identity(p_room_id text, p_guest_token text, p_expected_revision bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor text := public.eights_current_actor(); guest text := eights_private.session_identity(p_guest_token); room public.rooms%rowtype; account text;
begin
  select * into room from public.rooms where id = p_room_id for update;
  if not exists (select from eights_private.brackets where room_id = p_room_id) then
    return eights_private.classic_link_room_identity(p_room_id, p_guest_token, p_expected_revision);
  end if;
  select username into account from eights_private.identities where id = actor and username is not null;
  if actor is null or guest is null or account is null or (guest <> actor and not exists (
    select from eights_private.identities where id = guest and username is null)) then
    raise exception 'Both the guest and account sessions are required' using errcode = '42501';
  end if;
  if room.revision is distinct from p_expected_revision then raise exception 'Room changed since it was loaded' using errcode = '40001'; end if;
  if not room.data->'players' @> jsonb_build_array(jsonb_build_object('id', guest)) then
    raise exception 'Guest is not in this game' using errcode = '42501';
  end if;
  if guest <> actor and room.data->'players' @> jsonb_build_array(jsonb_build_object('id', actor)) then
    raise exception 'Both identities participated in this game; their records need separate review' using errcode = '22023';
  end if;
  if guest <> actor then
    update public.combatants c set owner_id = actor, owner_name = account, updated_at = now() from eights_private.bracket_forms f
      where f.room_id = p_room_id and f.kind = 'combatant' and f.id = c.id and c.owner_id = guest;
    update public.arenas c set owner_id = actor, owner_name = account, updated_at = now() from eights_private.bracket_forms f
      where f.room_id = p_room_id and f.kind = 'arena' and f.id = c.id and c.owner_id = guest;
  end if;
  perform eights_private.bracket_relink(p_room_id, guest, actor);
  perform eights_private.bracket_commit(p_room_id, false);
  return eights_private.bracket_view(p_room_id, actor);
end;
$$;

create function eights_private.relink_all_brackets(p_old text, p_new text) returns void
language plpgsql set search_path = '' as $$
declare target text;
begin
  for target in select b.room_id from eights_private.brackets b order by b.room_id loop
    if exists (select from public.rooms where id = target and position(to_jsonb(p_old)::text in data::text) > 0)
       or exists (select from eights_private.bracket_forms where room_id = target and (submitted_by = p_old or snapshot->>'ownerId' = p_old))
       or exists (select from eights_private.bracket_rounds r where r.room_id = target and position(to_jsonb(p_old)::text in to_jsonb(r)::text) > 0) then
      perform eights_private.bracket_relink(target, p_old, p_new);
      perform eights_private.bracket_commit(target, false);
    end if;
  end loop;
end;
$$;

alter function public.eights_admin_link_guest(text,text,text,jsonb) set schema eights_private;
alter function eights_private.eights_admin_link_guest(text,text,text,jsonb) rename to classic_admin_link_guest;
create function public.eights_admin_link_guest(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform set_config('eights.bracket_write', 'on', true);
  perform eights_private.classic_admin_link_guest(p_guest_id, p_user_id, p_owner_name, p_room_updates);
  perform set_config('eights.bracket_write', 'off', true);
  perform eights_private.relink_all_brackets(p_guest_id, p_user_id);
end;
$$;

-- Merge two accounts in one transaction. Classic rooms arrive already rewritten, as before. A
-- bracket keeps its record here, so the server rewrites that one itself.
create function public.eights_admin_merge_users(p_drop_id text, p_keep_id text, p_room_updates jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare item jsonb; room public.rooms%rowtype;
begin
  if p_drop_id is null or p_keep_id is null or p_drop_id = p_keep_id or jsonb_typeof(p_room_updates) is distinct from 'array'
     or not exists (select from public.users where id = p_keep_id) then
    raise exception 'Invalid accounts or room updates' using errcode = '22023';
  end if;
  if exists (select from eights_private.brackets b join public.rooms r on r.id = b.room_id where r.data->'players' @> jsonb_build_array(jsonb_build_object('id', p_drop_id))
      and r.data->'players' @> jsonb_build_array(jsonb_build_object('id', p_keep_id))) then
    raise exception 'Both accounts played in the same bracket; their records need separate review' using errcode = '22023';
  end if;
  for item in select value from jsonb_array_elements(p_room_updates) loop
    select * into room from public.rooms where id = item->>'id' for update;
    if room.id is null or exists (select from eights_private.brackets where room_id = room.id) then continue; end if;
    if item->'data' ? '_revision' and (item#>>'{data,_revision}')::bigint <> room.revision then
      raise exception 'A room changed; refresh and try again' using errcode = '40001';
    end if;
    update public.rooms set data = item->'data', updated_at = now() where id = room.id;
  end loop;
  update public.combatants set owner_id = p_keep_id, updated_at = now() where owner_id = p_drop_id;
  update public.arenas a set owner_id = p_keep_id, updated_at = now() from eights_private.bracket_forms f
    where f.kind = 'arena' and f.id = a.id and a.owner_id = p_drop_id;
  perform eights_private.relink_all_brackets(p_drop_id, p_keep_id);
  delete from public.users where id = p_drop_id;
end;
$$;

-- ── Access ──────────────────────────────────────────────────────────────────
revoke all on function public.eights_link_room_identity(text,text,bigint), public.eights_admin_link_guest(text,text,text,jsonb),
  public.eights_admin_merge_users(text,text,jsonb), public.eights_admin_end_bracket(text,bigint), public.eights_admin_reopen_bracket(text) from public, anon, authenticated;
grant execute on function public.eights_link_room_identity(text,text,bigint) to anon, authenticated;
grant execute on function public.eights_admin_link_guest(text,text,text,jsonb), public.eights_admin_merge_users(text,text,jsonb),
  public.eights_admin_end_bracket(text,bigint), public.eights_admin_reopen_bracket(text) to service_role;
-- The private schema is unreachable from the API. Keep its functions closed as well, apart from
-- the one that row policies call.
revoke all on all functions in schema eights_private from public, anon, authenticated;
grant execute on function eights_private.hidden_ids(text) to anon, authenticated;
