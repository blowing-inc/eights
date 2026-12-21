-- Fixes from an audit that played seven months of games and compared what was saved with an
-- independent record. Nothing already stored is rewritten here. Later saves follow these rules.

-- ── A retired identity takes no new seat ────────────────────────────────────
-- Retiring an identity rewrites the rooms that name it. A seat taken meanwhile in another room
-- would keep an ID nobody can sign in to. So taking a seat holds the identity, and retiring it
-- waits for that and holds it alone. Always call this before locking a room, and check the
-- session again afterwards: the wait may have ended with the identity gone.
create function eights_private.hold_identities(p_ids text[], p_retiring boolean default false) returns void
language plpgsql set search_path = '' as $$
declare held text; key bigint;
begin
  -- One order for everyone, so two calls never wait for each other.
  for held in select distinct id from unnest(p_ids) id where id is not null order by id loop
    key := hashtextextended('identity:' || held, 0);
    if p_retiring then perform pg_advisory_xact_lock(key); else perform pg_advisory_xact_lock_shared(key); end if;
  end loop;
end;
$$;

-- Creating a game and joining one. Saves that add nobody take no hold: some of them already have
-- the room locked, and the revision check covers a room that a retirement rewrote.
alter function public.eights_save_room_authorized(text,jsonb,bigint) set schema eights_private;
alter function eights_private.eights_save_room_authorized(text,jsonb,bigint) rename to save_room_authorized;
create function public.eights_save_room_authorized(p_id text, p_data jsonb, p_expected_revision bigint default null) returns bigint
language plpgsql security definer set search_path = '' as $$
begin
  perform eights_private.hold_identities(array(
    select seat->>'id' from unnest(array['players','spectators']) list,
      lateral jsonb_array_elements(case when jsonb_typeof(p_data->list) = 'array' then p_data->list else '[]' end) seat
    where not exists (select from public.rooms r where r.id = p_id
      and (r.data->'players' @> jsonb_build_array(jsonb_build_object('id', seat->'id')) or r.data->'spectators' @> jsonb_build_array(jsonb_build_object('id', seat->'id'))))));
  return eights_private.save_room_authorized(p_id, p_data, p_expected_revision);
end;
$$;

-- The next game copies every seat. If one of them was retired during the wait, the previous game
-- has a new revision and the copy is refused.
alter function public.eights_continue_series(text,bigint,jsonb) set schema eights_private;
alter function eights_private.eights_continue_series(text,bigint,jsonb) rename to continue_series;
create function public.eights_continue_series(p_previous_id text, p_expected_revision bigint, p_new_room jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform eights_private.hold_identities(array(select seat->>'id' from unnest(array['players','spectators']) list,
    lateral jsonb_array_elements(case when jsonb_typeof(p_new_room->list) = 'array' then p_new_room->list else '[]' end) seat));
  return eights_private.continue_series(p_previous_id, p_expected_revision, p_new_room);
end;
$$;

-- Watching is the only way into a bracket after its lobby.
alter function public.eights_bracket_act(text,text,jsonb,uuid,bigint) set schema eights_private;
alter function eights_private.eights_bracket_act(text,text,jsonb,uuid,bigint) rename to bracket_act;
create function public.eights_bracket_act(p_room_id text, p_action text, p_payload jsonb, p_request_id uuid, p_expected_revision bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_action = 'spectate' then perform eights_private.hold_identities(array[public.eights_current_actor()]); end if;
  return eights_private.bracket_act(p_room_id, p_action, p_payload, p_request_id, p_expected_revision);
end;
$$;

-- Everything else a person writes under their own ID: creations, reactions, memberships, votes,
-- invitations and portraits. A write already under way holds the identity until it commits, so a
-- retirement waits for it and then moves it. A write that arrives during a retirement is refused
-- rather than left behind. It never waits, because some of these writes already hold other locks.
create function eights_private.hold_writer() returns trigger
language plpgsql set search_path = '' as $$
declare column_name text; written text;
begin
  foreach column_name in array tg_argv loop
    written := to_jsonb(new)->>column_name;
    continue when written is null or (tg_op = 'UPDATE' and written is not distinct from to_jsonb(old)->>column_name);
    if not pg_try_advisory_xact_lock_shared(hashtextextended('identity:' || written, 0)) then
      raise exception 'This account is being combined with another. Try again in a moment.' using errcode = '40001';
    end if;
  end loop;
  return new;
end;
$$;
create trigger hold_writer before insert or update of owner_id on public.combatants for each row execute function eights_private.hold_writer('owner_id');
create trigger hold_writer before insert or update of owner_id on public.arenas for each row execute function eights_private.hold_writer('owner_id');
create trigger hold_writer before insert or update of owner_id on public.groups for each row execute function eights_private.hold_writer('owner_id');
create trigger hold_writer before insert or update of owner_id on public.arena_playlists for each row execute function eights_private.hold_writer('owner_id');
create trigger hold_writer before insert or update of owner_id on public.seasons for each row execute function eights_private.hold_writer('owner_id');
create trigger hold_writer before insert or update of owner_id on public.leagues for each row execute function eights_private.hold_writer('owner_id');
create trigger hold_writer before insert or update of user_id on public.arena_reactions for each row execute function eights_private.hold_writer('user_id');
create trigger hold_writer before insert or update of added_by on public.combatant_groups for each row execute function eights_private.hold_writer('added_by');
create trigger hold_writer before insert or update of submitted_by on public.combatant_portraits for each row execute function eights_private.hold_writer('submitted_by');
create trigger hold_writer before insert or update of voter_id on public.votes for each row execute function eights_private.hold_writer('voter_id');
create trigger hold_writer before insert or update of invitee_id, invited_by on public.room_invitations for each row execute function eights_private.hold_writer('invitee_id', 'invited_by');
create trigger hold_writer before insert or update of actor_id on eights_private.portrait_saves for each row execute function eights_private.hold_writer('actor_id');

revoke all on function public.eights_save_room_authorized(text,jsonb,bigint), public.eights_continue_series(text,bigint,jsonb),
  public.eights_bracket_act(text,text,jsonb,uuid,bigint) from public, anon, authenticated, service_role;
grant execute on function public.eights_save_room_authorized(text,jsonb,bigint), public.eights_continue_series(text,bigint,jsonb),
  public.eights_bracket_act(text,text,jsonb,uuid,bigint) to anon, authenticated;

-- Only a handoff may add to a game's handoff history. Rewriting one identity as another changes
-- the names in it, so the three paths that do that say so for their own transaction.
CREATE OR REPLACE FUNCTION eights_private.guard_game_handoff() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE season text; actor text := public.eights_current_actor();
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.data ? 'hostTransitions' THEN RAISE EXCEPTION 'A new game cannot contain handoffs' USING ERRCODE = '42501'; END IF;
    IF NEW.data->>'prevRoomId' IS NOT NULL THEN
      SELECT data->>'seasonId' INTO season FROM public.rooms WHERE id = NEW.data->>'prevRoomId';
      IF NEW.data->>'seasonId' IS NOT NULL AND NEW.data->>'seasonId' IS DISTINCT FROM season THEN
        RAISE EXCEPTION 'A continuation must stay in its season' USING ERRCODE = '42501';
      END IF;
      IF season IS NOT NULL THEN NEW.data := jsonb_set(NEW.data,'{seasonId}',to_jsonb(season)); END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.data->>'seasonId' IS DISTINCT FROM NEW.data->>'seasonId' THEN
    RAISE EXCEPTION 'Game saves cannot change season membership' USING ERRCODE = '42501';
  END IF;
  IF OLD.data->'hostTransitions' IS DISTINCT FROM NEW.data->'hostTransitions'
     AND current_setting('eights.identity_rewrite', true) IS DISTINCT FROM 'on' THEN
    IF actor IS NULL OR actor IS DISTINCT FROM OLD.data->>'host' OR NEW.data->>'host' = actor
       OR NOT eights_private.human_player(OLD.data,NEW.data->>'host')
       OR NEW.data->'hostTransitions' IS DISTINCT FROM (COALESCE(OLD.data->'hostTransitions','[]'::jsonb)
         || jsonb_build_array(jsonb_build_object('from',actor,'to',NEW.data->>'host','at',now()))) THEN
      RAISE EXCEPTION 'Use transfer game host to record a handoff' USING ERRCODE = '42501';
    END IF;
    -- Older games without an explicit owner use their original host.
    IF OLD.data->>'seriesOwnerId' IS NULL THEN
      NEW.data := jsonb_set(NEW.data,'{seriesOwnerId}',to_jsonb(actor));
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- One seat each. When both identities were in a room, one as a player, the joined identity keeps
-- the player's seat and its watcher's seat goes. A spectator seat would send it to watch its own
-- game. Every caller rewrites whole rooms through this, and the recursion calls it by name, so
-- only the top level, with no context, tidies the seats.
alter function eights_private.replace_room_identity(jsonb,text,text,text) rename to replace_identity_references;
create function eights_private.replace_room_identity(p_value jsonb, p_old text, p_new text, p_context text default '') returns jsonb
language plpgsql immutable set search_path = '' as $$
declare result jsonb := eights_private.replace_identity_references(p_value, p_old, p_new, p_context); seated boolean;
begin
  if p_context <> '' or jsonb_typeof(result) <> 'object' then return result; end if;
  -- Each handoff names who gave the game and who took it.
  if jsonb_typeof(result->'hostTransitions') = 'array' then
    result := jsonb_set(result, '{hostTransitions}', (select coalesce(jsonb_agg(case when jsonb_typeof(h) = 'object' then h
        || case when h->>'from' = p_old then jsonb_build_object('from', p_new) else '{}' end
        || case when h->>'to' = p_old then jsonb_build_object('to', p_new) else '{}' end else h end order by n), '[]')
      from jsonb_array_elements(result->'hostTransitions') with ordinality x(h, n)));
  end if;
  if jsonb_typeof(result->'spectators') <> 'array' then return result; end if;
  seated := jsonb_typeof(result->'players') = 'array' and result->'players' @> jsonb_build_array(jsonb_build_object('id', p_new));
  return jsonb_set(result, '{spectators}', (
    select coalesce(jsonb_agg(s order by n), '[]') from jsonb_array_elements(result->'spectators') with ordinality x(s, n)
    where s->>'id' is distinct from p_new
      or (not seated and n = (select min(m) from jsonb_array_elements(result->'spectators') with ordinality y(t, m) where t->>'id' = p_new))));
end;
$$;

-- Changed: a bracket whose room was already rewritten still relinks. A guest linked during the
-- draft, before submitting anything, is named only by their slots and saved work.
create or replace function eights_private.relink_all_brackets(p_old text, p_new text) returns void
language plpgsql set search_path = '' as $$
declare target text;
begin
  for target in select b.room_id from eights_private.brackets b order by b.room_id loop
    if exists (select from public.rooms where id = target and position(to_jsonb(p_old)::text in data::text) > 0)
       or exists (select from eights_private.bracket_forms where room_id = target and (submitted_by = p_old or snapshot->>'ownerId' = p_old))
       or exists (select from eights_private.bracket_slots where room_id = target and p_old in (assignee, submitted_by))
       or exists (select from eights_private.bracket_work w join eights_private.bracket_slots s on s.id = w.slot_id where s.room_id = target and w.author = p_old)
       or exists (select from eights_private.bracket_requests where room_id = target and actor = p_old)
       or exists (select from eights_private.bracket_rounds r where r.room_id = target and position(to_jsonb(p_old)::text in to_jsonb(r)::text) > 0) then
      perform eights_private.bracket_relink(target, p_old, p_new);
      perform eights_private.bracket_commit(target, false);
    end if;
  end loop;
end;
$$;

-- ── One person, one record ──────────────────────────────────────────────────
-- What names a player outside a room: awards, votes, arena reactions and invitations. With a
-- room, only that game's records move. Where both identities already hold the same award or
-- cast the same vote, both entries stay as they were.
create function eights_private.move_player_records(p_old text, p_new text, p_room text default null) returns void
language plpgsql set search_path = '' as $$
declare ballot record; state jsonb;
begin
  if p_old is null or p_new is null or p_old = p_new then return; end if;
  update public.awards a set recipient_id = p_new, updated_at = now()
    where a.recipient_type = 'player' and a.recipient_id = p_old and (p_room is null or (a.scope_type = 'game' and a.scope_id = p_room))
      and not exists (select from public.awards b where b.recipient_type = 'player' and b.recipient_id = p_new
        and b.layer = a.layer and b.scope_id = a.scope_id and b.type = a.type);
  if p_room is not null then return; end if;
  -- An open ballot keeps its own list of voters and of who has voted. Both move with the vote,
  -- as eights_private.link_ballot_voter does. One person cannot hold two places on a ballot.
  for ballot in select id, ballot_state from public.awards where ballot_state->'voters' ? p_old order by id for update loop
    state := ballot.ballot_state;
    if state->'voters' ? p_new then
      raise exception 'Finish voting before combining two ballot participants' using errcode = '22023';
    end if;
    state := jsonb_set(state, '{voters}', ((state->'voters') - p_old) || jsonb_build_object(p_new, state->'voters'->>p_old));
    if state->'lockedVoterIds' ? p_old then
      state := jsonb_set(state, '{lockedVoterIds}', ((state->'lockedVoterIds') - p_old) || to_jsonb(p_new));
    end if;
    update public.awards set ballot_state = state, updated_at = now() where id = ballot.id;
  end loop;
  update public.votes v set voter_id = p_new where v.voter_id = p_old
    and not exists (select from public.votes w where w.voter_id = p_new and w.award_id = v.award_id and w.phase = v.phase);
  update public.arena_reactions r set user_id = p_new where r.user_id = p_old
    and not exists (select from public.arena_reactions s where s.user_id = p_new and s.arena_id = r.arena_id);
  update public.room_invitations set invitee_id = p_new where invitee_id = p_old;
  update public.room_invitations set invited_by = p_new where invited_by = p_old;
  update public.combatant_groups set added_by = p_new where added_by = p_old;
  update public.combatant_portraits set submitted_by = p_new where submitted_by = p_old;
  -- A finished save keeps the portrait it made, to answer a retry with the same result.
  update eights_private.portrait_saves set actor_id = case when actor_id = p_old then p_new else actor_id end,
    result = case when result#>>'{portrait,submitted_by}' = p_old then jsonb_set(result, '{portrait,submitted_by}', to_jsonb(p_new)) else result end
    where actor_id = p_old or result#>>'{portrait,submitted_by}' = p_old;
end;
$$;

-- Changed: awards follow a guest's history.
create or replace function public.eights_admin_link_guest(p_guest_id text, p_user_id text, p_owner_name text, p_room_updates jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare room public.rooms%rowtype;
begin
  perform eights_private.hold_identities(array[p_guest_id, p_user_id], true);
  perform set_config('eights.identity_rewrite', 'on', true);
  -- Every room that names the guest, locked once in one order, as an account merge does.
  perform 1 from public.rooms r where position(to_jsonb(p_guest_id)::text in r.data::text) > 0 order by r.id for update;
  perform set_config('eights.bracket_write', 'on', true);
  perform eights_private.classic_admin_link_guest(p_guest_id, p_user_id, p_owner_name, p_room_updates);
  -- The checked history covers the games the guest played. A Classic room they only watched,
  -- or left before it began, is rewritten here from its locked row.
  for room in select * from public.rooms r where position(to_jsonb(p_guest_id)::text in r.data::text) > 0
      and not exists (select from eights_private.brackets b where b.room_id = r.id) order by r.id loop
    update public.rooms set data = eights_private.replace_room_identity(room.data, p_guest_id, p_user_id), updated_at = now() where id = room.id;
  end loop;
  perform set_config('eights.bracket_write', 'off', true);
  perform eights_private.relink_all_brackets(p_guest_id, p_user_id);
  perform eights_private.move_player_records(p_guest_id, p_user_id);
  perform set_config('eights.identity_rewrite', 'off', true);
end;
$$;

-- Changed: the server rebuilds every Classic room from its locked row, as guest linking does.
-- The browser's copy only covered the top of each room and only the rooms it had loaded, so
-- round winners, picks, reactions and standings stayed with the deleted account. The payload is
-- still accepted, and still refused when it is stale, so an older client keeps working.
create or replace function public.eights_admin_merge_users(p_drop_id text, p_keep_id text, p_room_updates jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare room public.rooms%rowtype; kept_name text;
begin
  perform eights_private.hold_identities(array[p_drop_id, p_keep_id], true);
  perform set_config('eights.identity_rewrite', 'on', true);
  select username into kept_name from public.users where id = p_keep_id;
  if p_drop_id is null or p_keep_id is null or p_drop_id = p_keep_id or jsonb_typeof(p_room_updates) is distinct from 'array' or kept_name is null then
    raise exception 'Invalid accounts or room updates' using errcode = '22023';
  end if;
  -- Someone can join or change a room while this waits for its lock, so every check reads the
  -- locked row. Rooms the browser left out are checked too, and brackets before they relink.
  for room in select * from public.rooms r where position(to_jsonb(p_drop_id)::text in r.data::text) > 0
      or r.id in (select value->>'id' from jsonb_array_elements(p_room_updates)) order by r.id for update loop
    if room.data->'players' @> jsonb_build_array(jsonb_build_object('id', p_drop_id))
        and room.data->'players' @> jsonb_build_array(jsonb_build_object('id', p_keep_id)) then
      raise exception 'Both accounts played in the same game; their records need separate review' using errcode = '22023';
    end if;
    continue when exists (select from eights_private.brackets where room_id = room.id);
    if room.data->>'mode' is distinct from 'brackets' and exists (select from jsonb_array_elements(p_room_updates) item
        where item->>'id' = room.id and (item#>>'{data,_revision}')::bigint <> room.revision) then
      raise exception 'A room changed; refresh and try again' using errcode = '40001';
    end if;
    -- A lobby cancelled before its draft has no bracket to relink and is closed to other changes.
    perform set_config('eights.bracket_write', 'on', true);
    update public.rooms set data = eights_private.replace_room_identity(room.data, p_drop_id, p_keep_id), updated_at = now()
      where id = room.id and position(to_jsonb(p_drop_id)::text in room.data::text) > 0;
    perform set_config('eights.bracket_write', 'off', true);
  end loop;
  update public.combatants set owner_id = p_keep_id, owner_name = kept_name, updated_at = now() where owner_id = p_drop_id;
  update public.arenas set owner_id = p_keep_id, owner_name = kept_name, updated_at = now() where owner_id = p_drop_id;
  update public.groups set owner_id = p_keep_id, owner_name = kept_name, updated_at = now() where owner_id = p_drop_id;
  update public.arena_playlists set owner_id = p_keep_id, owner_name = kept_name, updated_at = now() where owner_id = p_drop_id;
  update public.seasons set owner_id = p_keep_id, owner_name = kept_name, updated_at = now() where owner_id = p_drop_id;
  update public.leagues set owner_id = p_keep_id, owner_name = kept_name, updated_at = now() where owner_id = p_drop_id;
  perform eights_private.relink_all_brackets(p_drop_id, p_keep_id);
  perform eights_private.move_player_records(p_drop_id, p_keep_id);
  delete from public.users where id = p_drop_id;
  -- Its PIN and open sessions go too. Otherwise the person could sign in to an empty account.
  delete from eights_private.identities where id = p_drop_id;
  perform set_config('eights.identity_rewrite', 'off', true);
end;
$$;

-- Changed: a finished game's awards follow a guest who signs in from it.
create or replace function public.eights_link_room_identity(p_room_id text, p_guest_token text, p_expected_revision bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor text := public.eights_current_actor(); guest text := eights_private.session_identity(p_guest_token); room public.rooms%rowtype; account text; result jsonb;
begin
  perform eights_private.hold_identities(array[actor, guest]);
  actor := public.eights_current_actor(); guest := eights_private.session_identity(p_guest_token);
  perform set_config('eights.identity_rewrite', 'on', true);
  select * into room from public.rooms where id = p_room_id for update;
  if not exists (select from eights_private.brackets where room_id = p_room_id) then
    -- The Classic link checks both sessions first; only then do the guest's other records move.
    result := eights_private.classic_link_room_identity(p_room_id, p_guest_token, p_expected_revision);
    perform eights_private.move_withheld(guest, actor);
    perform eights_private.move_player_records(guest, actor, p_room_id);
    perform set_config('eights.identity_rewrite', 'off', true);
    return result;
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
    perform eights_private.move_withheld(guest, actor);
  end if;
  perform eights_private.bracket_relink(p_room_id, guest, actor);
  perform eights_private.bracket_commit(p_room_id, false);
  perform set_config('eights.identity_rewrite', 'off', true);
  return eights_private.bracket_view(p_room_id, actor);
end;
$$;

-- ── Automatic awards agree with the record ──────────────────────────────────
-- Changed: a round win is what docs/glossary.md says it is. Combatants who all advance and the
-- parents of a merge win. Whoever is left out of a partial draw loses. Counting only sole
-- winners called a player with three wins shut out, and one with a loss undefeated.
create or replace function eights_private.automatic_awards(target_layer text, scope text, games jsonb) returns void
language sql set search_path = '' as $$
  with valid as (
    select g from jsonb_array_elements(games) g where g->>'phase' = 'ended'
      and not coalesce((g->>'devMode')::boolean,false) and not coalesce((g->>'endedEarly')::boolean,false)
  ), players as (
    select p->>'id' id, max(p->>'name') name from valid,jsonb_array_elements(g->'players') p
    where not coalesce((p->>'isBot')::boolean,false) and p->>'id' is not null group by 1
  ), rounds as (
    select rd from valid,jsonb_array_elements(g->'rounds') rd
    where rd->>'winner' is not null or rd->>'draw' is not null
  ), results as (
    -- The same outcomes as eights_private.apply_round_stats.
    select c->>'ownerId' owner, case
      when rd#>>'{winner,id}' is not null then case when c->>'id' = rd#>>'{winner,id}' then 'win' else 'loss' end
      when jsonb_typeof(rd->'draw') <> 'object' then 'draw'
      when rd->'draw'->'combatantIds' ? (c->>'id') then case when rd->>'drawOutcome' = 'all_advance' then 'win' else 'draw' end
      when jsonb_typeof(rd->'merge') = 'object' then null
      else 'loss' end result
    from rounds,jsonb_array_elements(rd->'combatants') c
  ), scores as (
    select id,name,
      (select count(*) from results where owner = id and result = 'win') wins,
      (select count(*) from rounds where rd#>>'{winner,ownerId}' = id and rd->>'evolution' is not null) evolutions,
      exists (select from results where owner = id and result = 'loss') lost
    from players
  ), reactions as (
    select reaction.key id,count(*) n from rounds,jsonb_each(rd->'playerReactions') pr,
      jsonb_each_text(pr.value) reaction
    where target_layer = 'game' and reaction.value in ('heart','angry','cry') group by 1
  ), fighters as (
    select c->>'id' id,max(c->>'name') name from valid,jsonb_each(g->'combatants') roster,
      jsonb_array_elements(roster.value) c
    where target_layer = 'game' and not coalesce((c->>'isBot')::boolean,false) group by 1
  ), ranked as (
    select 'most_wins' kind,id,name,wins points from scores where wins > 0
    union all select 'most_evolutions',id,name,evolutions from scores where target_layer <> 'game' and evolutions > 0
    union all select 'most_reactions',id,name,n from reactions join fighters using(id) where exists (select from players)
  ), leaders as (
    select *,max(points) over (partition by kind) best from ranked
  ), awarded as (
    select kind,id,name,points,count(*) over (partition by kind) > 1 shared from leaders where points = best
    union all select 'undefeated',id,name,null,false from scores where target_layer = 'game' and wins > 0 and not lost
    union all select 'shutout',id,name,null,false from scores where target_layer = 'game' and wins = 0 and lost
  )
  insert into public.awards(id,type,layer,scope_id,scope_type,recipient_type,recipient_id,recipient_name,value,co_award,awarded_at)
    select gen_random_uuid()::text,kind,target_layer,scope,target_layer,
      case when kind = 'most_reactions' then 'combatant' else 'player' end,id,name,points,shared,now()
    from awarded on conflict do nothing
$$;

-- ── The Cast holds what was played ──────────────────────────────────────────
-- The finished games, other than this one, that are a record of this combatant or arena. A
-- cancelled draft keeps its roster but nobody in it fought.
create function eights_private.finished_games_with(p_kind text, p_id text, p_except text) returns setof text
language sql stable set search_path = '' as $$
  select r.id from public.rooms r where r.id <> p_except and r.data->>'phase' = 'ended' and r.data->>'cancelledAt' is null
    and jsonb_typeof(r.data->'rounds') = 'array' and r.data->'rounds' <> '[]'
    and not coalesce((r.data->>'devMode')::boolean, false) and not coalesce((r.data->>'endedEarly')::boolean, false)
    and (r.data->>'mode' is distinct from 'brackets' or r.data->>'endedReason' = 'published')
    and case when p_kind = 'playlist' then case when r.data->>'mode' = 'brackets'
        then r.data#>>'{settings,arenaSource}' is distinct from 'players' and r.data#>>'{settings,playlistId}' = p_id
        else r.data#>>'{settings,arenaMode}' = 'playlist' and r.data#>>'{settings,arenaConfig,playlistId}' = p_id end
      when p_kind = 'arena' then r.data->'rounds' @> jsonb_build_array(jsonb_build_object('arena', jsonb_build_object('id', p_id)))
      else r.data->'rounds' @> jsonb_build_array(jsonb_build_object('combatants', jsonb_build_array(jsonb_build_object('id', p_id))))
        or r.data->'rounds' @> jsonb_build_array(jsonb_build_object('evolution', jsonb_build_object('toId', p_id)))
        or r.data->'rounds' @> jsonb_build_array(jsonb_build_object('merge', jsonb_build_object('toId', p_id)))
        or exists (select from jsonb_each(coalesce(nullif(r.data->'combatants', 'null'), '{}')) roster where roster.value @> jsonb_build_array(jsonb_build_object('id', p_id))) end
$$;
create function eights_private.in_finished_game(p_kind text, p_id text, p_except text) returns boolean
language sql stable set search_path = '' as $$
  select exists (select from eights_private.finished_games_with(p_kind, p_id, p_except))
$$;

-- Publish-on-game-completion no longer rests on one last call from the host's browser. The game
-- can be over while that call is lost, which left everyone who fought out of The Cast for good.
create function eights_private.publish_completed_game() returns trigger
language plpgsql security definer set search_path = '' as $$
declare size integer := coalesce((new.data#>>'{settings,rosterSize}')::integer, 8);
begin
  update public.combatants c set status = 'published', updated_at = now() where c.status = 'stashed' and c.id in (
      select f->>'id' from jsonb_each(new.data->'combatants') roster, lateral (select case when jsonb_typeof(roster.value) = 'array' then roster.value else '[]' end list) r,
        jsonb_array_elements(r.list) f where jsonb_array_length(r.list) = size
      union select rd#>>'{evolution,toId}' from jsonb_array_elements(new.data->'rounds') rd
      union select rd#>>'{merge,toId}' from jsonb_array_elements(new.data->'rounds') rd)
    -- A bracket may still be keeping one of these secret.
    and not exists (select from eights_private.bracket_forms f where f.kind = 'combatant' and f.id = c.id and f.is_secret)
    and not exists (select from eights_private.withheld_creations w where w.kind = 'combatant' and w.id = c.id);
  update public.arenas a set status = 'published', updated_at = now() where a.status = 'stashed'
    and a.id in (select rd#>>'{arena,id}' from jsonb_array_elements(new.data->'rounds') rd)
    and not exists (select from eights_private.bracket_forms f where f.kind = 'arena' and f.id = a.id and f.is_secret)
    and not exists (select from eights_private.withheld_creations w where w.kind = 'arena' and w.id = a.id);
  if new.data#>>'{settings,arenaMode}' = 'playlist' then
    update public.arena_playlists set status = 'published', updated_at = now() where status = 'stashed'
      and id::text = new.data#>>'{settings,arenaConfig,playlistId}' and owner_id = new.data->>'host';
  end if;
  return new;
end;
$$;
create trigger publish_completed_game after update of data on public.rooms for each row
  when (new.data->>'mode' is distinct from 'brackets' and new.data->>'phase' = 'ended' and old.data->>'phase' is distinct from 'ended'
    and coalesce(new.data->>'devMode', 'false') <> 'true' and coalesce(new.data->>'endedEarly', 'false') <> 'true' and new.data->>'cancelledAt' is null
    and jsonb_typeof(new.data->'rounds') = 'array' and new.data->'rounds' <> '[]' and jsonb_typeof(new.data->'combatants') = 'object')
  execute function eights_private.publish_completed_game();

-- Taking back the final round takes its new form out of The Cast. The form stays in its owner's
-- Stash, because nothing anyone wrote is thrown away.
create function eights_private.stash_undone_forms() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.combatants c set status = 'stashed', updated_at = now() where c.status = 'published' and c.id in (
      select form from jsonb_array_elements(old.data->'rounds') rd, unnest(array[rd#>>'{evolution,toId}', rd#>>'{merge,toId}']) form
      except select form from jsonb_array_elements(new.data->'rounds') rd, unnest(array[rd#>>'{evolution,toId}', rd#>>'{merge,toId}']) form)
    and c.wins + c.losses + c.draws = 0 and not eights_private.in_finished_game('combatant', c.id, new.id);
  return new;
end;
$$;
create trigger stash_undone_forms after update of data on public.rooms for each row
  when (new.data->>'mode' is distinct from 'brackets' and jsonb_typeof(old.data->'rounds') = 'array' and jsonb_typeof(new.data->'rounds') = 'array'
    and jsonb_array_length(new.data->'rounds') < jsonb_array_length(old.data->'rounds'))
  execute function eights_private.stash_undone_forms();

-- Whether something stays in The Cast depends on which other games are finished and public. So
-- publishing, finishing a Classic game and reopening take turns: otherwise a reopening could miss a
-- game being published at the same moment and take back what it shows. Each takes this lock before
-- touching any creation; the only lock it may already hold is its own game's room.
create function eights_private.hold_publication() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('publication', 0));
  return new;
end;
$$;
create trigger hold_publication before update of data on public.rooms for each row
  when (new.data->>'mode' is distinct from 'brackets' and new.data->>'phase' = 'ended' and old.data->>'phase' is distinct from 'ended')
  execute function eights_private.hold_publication();
alter function eights_private.bracket_publish(text) rename to publish_championship;
create function eights_private.bracket_publish(p_room text) returns void
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('publication', 0));
  perform eights_private.publish_championship(p_room);
end;
$$;

-- Changed: reopening a championship leaves in The Cast whatever another finished game also played.
-- Only the bracket that published a creation or Playlist lists it. If another published bracket played it too,
-- that one takes over the listing, so reopening the last of them still takes the creation back.
create or replace function public.eights_admin_reopen_bracket(p_room_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare b eights_private.brackets%rowtype; round jsonb; made record; heir text;
begin
  -- See eights_private.hold_publication.
  perform pg_advisory_xact_lock(hashtextextended('publication', 0));
  perform 1 from public.rooms where id = p_room_id for update;
  select * into b from eights_private.brackets where room_id = p_room_id;
  if b.phase is distinct from 'ended' then raise exception 'This bracket is not ended' using errcode = '22023'; end if;
  if b.ended_reason = 'early' then perform eights_private.bracket_end_action(p_room_id, 'reopen');
  else
    for round in select value from jsonb_array_elements(b.publication->'stats') loop perform eights_private.apply_round_stats(round, -1); end loop;
    for made in select 'combatant' kind, 'combatants' list, value id from jsonb_array_elements_text(b.publication->'combatants')
        union all select 'arena', 'arenas', value from jsonb_array_elements_text(b.publication->'arenas')
        union all select 'playlist', 'playlists', value from jsonb_array_elements_text(b.publication->'playlists') loop
      select x.room_id into heir from eights_private.brackets x join eights_private.finished_games_with(made.kind, made.id, p_room_id) g on g = x.room_id
        where x.ended_reason = 'published' order by x.ended_at, x.room_id limit 1;
      update eights_private.brackets x set publication = jsonb_set(x.publication, array[made.list], (x.publication->made.list) || to_jsonb(made.id))
        where x.room_id = heir and not x.publication->made.list ? made.id;
    end loop;
    update public.combatants set status = 'stashed', updated_at = now() where b.publication->'combatants' ? id and status = 'published'
      and not eights_private.in_finished_game('combatant', id, p_room_id);
    update public.arenas set status = 'stashed', updated_at = now() where b.publication->'arenas' ? id and status = 'published'
      and not eights_private.in_finished_game('arena', id, p_room_id);
    update public.arena_playlists set status = 'stashed', updated_at = now() where b.publication->'playlists' ? id::text and status = 'published'
      and not eights_private.in_finished_game('playlist', id::text, p_room_id);
    delete from public.awards where b.publication->'awards' ? id;
    update public.awards set recipient_id = null, recipient_name = null, awarded_at = null, updated_at = now()
      where id in (select value->>'awardId' from jsonb_each(b.awards));
    update eights_private.brackets set phase = 'review', ended_reason = null, ended_at = null, publication = null,
      award_history = award_history || jsonb_build_array(jsonb_build_object('publication', b.publication, 'reopenedAt', now())) where room_id = p_room_id;
  end if;
  perform eights_private.bracket_commit(p_room_id);
end;
$$;

revoke all on all functions in schema eights_private from public, anon, authenticated;
grant execute on function eights_private.hidden_ids(text) to anon, authenticated;
