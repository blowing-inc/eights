-- Brackets: fixes from review, applied on top of the first five Brackets migrations.
-- A database that already played brackets keeps all of them. See the end for what is brought up to date.

-- ── Who may see a creation ──────────────────────────────────────────────────
-- A creation that left a bracket unseen: vetoed, replaced or passed off. It stays in its maker's
-- Stash, hidden from everyone else, until they publish it or it is seen in another game. The
-- marker belongs to the creation, so the end of the bracket changes nothing.
create table eights_private.withheld_creations (
  kind text not null check (kind in ('combatant','arena')),
  id text not null,
  -- The bracket it left, so it can follow a guest of that table to their account.
  room_id text not null,
  withheld_at timestamptz not null default now(),
  primary key (kind, id)
);
alter table eights_private.withheld_creations enable row level security;
revoke all on table eights_private.withheld_creations from public, anon, authenticated, service_role;

create or replace function eights_private.hidden_ids(p_kind text) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct id), '{}') from (
    select id from eights_private.bracket_forms
      where kind = p_kind and is_secret and snapshot->>'ownerId' is distinct from public.eights_current_actor()
    union all
    select w.id from eights_private.withheld_creations w
      left join public.combatants c on p_kind = 'combatant' and c.id = w.id
      left join public.arenas a on p_kind = 'arena' and a.id = w.id
      where w.kind = p_kind and coalesce(c.owner_id, a.owner_id) is distinct from public.eights_current_actor()
  ) hidden
$$;

create function eights_private.withhold_creation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into eights_private.withheld_creations (kind, id, room_id) values (old.kind, old.id, old.room_id)
    on conflict (kind, id) do update set room_id = excluded.room_id;
  return null;
end;
$$;
create trigger withhold_creation after delete on eights_private.bracket_forms
  for each row when (old.is_secret) execute function eights_private.withhold_creation();

-- Nothing keeps a creation hidden once the world has seen it.
create function eights_private.reveal(p_kind text, p_id text) returns void
language sql security definer set search_path = '' as $$
  update eights_private.bracket_forms set is_secret = false where kind = p_kind and id = p_id and is_secret;
  delete from eights_private.withheld_creations where kind = p_kind and id = p_id;
$$;

create function eights_private.reveal_published() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform eights_private.reveal(tg_argv[0], new.id);
  return null;
end;
$$;
create trigger reveal_published after update of status on public.combatants
  for each row when (new.status = 'published') execute function eights_private.reveal_published('combatant');
create trigger reveal_published after update of status on public.arenas
  for each row when (new.status = 'published') execute function eights_private.reveal_published('arena');

-- Classic shows everyone at the table, and the API, what a player locked in.
create function eights_private.classic_uses(game jsonb, p_kind text, p_id text, p_owner text) returns boolean
language sql immutable set search_path = '' as $$
  select game->>'mode' is distinct from 'brackets' and case when p_kind = 'combatant'
    then coalesce(game->'combatants'->p_owner @> jsonb_build_array(jsonb_build_object('id', p_id)), false)
    else coalesce(game->'players' @> jsonb_build_array(jsonb_build_object('id', p_owner)), false) and (
      coalesce(game#>>'{settings,arenaConfig,arenaSnapshot,id}' = p_id, false)
      or coalesce(game->'rounds' @> jsonb_build_array(jsonb_build_object('arena', jsonb_build_object('id', p_id))), false)) end
$$;

-- Only the maker's own move reveals it. Anyone else could otherwise copy an anonymous combatant's
-- ID into a game of their own and read who made it.
create function eights_private.reveal_classic_use() returns trigger
language plpgsql security definer set search_path = '' as $$
declare actor text := public.eights_current_actor(); hidden record;
begin
  if actor is null then return null; end if;
  for hidden in
    select kind, id from eights_private.bracket_forms where is_secret and snapshot->>'ownerId' = actor
    union
    select w.kind, w.id from eights_private.withheld_creations w
      left join public.combatants c on w.kind = 'combatant' and c.id = w.id
      left join public.arenas a on w.kind = 'arena' and a.id = w.id
      where coalesce(c.owner_id, a.owner_id) = actor
  loop
    if eights_private.classic_uses(new.data, hidden.kind, hidden.id, actor) then
      perform eights_private.reveal(hidden.kind, hidden.id);
    end if;
  end loop;
  return null;
end;
$$;
create trigger reveal_classic_use after insert or update of data on public.rooms for each row
  when (new.data->>'mode' is distinct from 'brackets') execute function eights_private.reveal_classic_use();

-- A Stash creation people have already met cannot become a secret again.
create function eights_private.is_known(p_kind text, p_id text, p_owner text) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select from eights_private.withheld_creations where kind = p_kind and id = p_id)
    and not exists (select from eights_private.bracket_forms where kind = p_kind and id = p_id and is_secret)
    and (exists (select from eights_private.bracket_forms where kind = p_kind and id = p_id and is_shown and is_credited)
      or exists (select from public.rooms r where eights_private.classic_uses(r.data, p_kind, p_id, p_owner)))
$$;

-- A Classic game cannot publish what its maker has not played there.
create or replace function public.eights_publish_game_combatants(p_room_id text, p_ids text[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform eights_private.refuse_bracket(p_room_id);
  perform eights_private.classic_publish_combatants(p_room_id, case when p_ids is not null then
    array(select id from unnest(p_ids) id where id is null or id <> all (eights_private.hidden_ids('combatant'))) end);
end;
$$;
create or replace function public.eights_publish_game_arenas(p_room_id text, p_ids text[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform eights_private.refuse_bracket(p_room_id);
  perform eights_private.classic_publish_arenas(p_room_id, case when p_ids is not null then
    array(select id from unnest(p_ids) id where id is null or id <> all (eights_private.hidden_ids('arena'))) end);
end;
$$;

-- Changed: what a bracket sent back follows its maker to another identity.
create or replace function public.eights_link_room_identity(p_room_id text, p_guest_token text, p_expected_revision bigint) returns jsonb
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
    update public.combatants c set owner_id = actor, owner_name = account, updated_at = now() from eights_private.withheld_creations w
      where w.room_id = p_room_id and w.kind = 'combatant' and w.id = c.id and c.owner_id = guest;
    update public.arenas c set owner_id = actor, owner_name = account, updated_at = now() from eights_private.withheld_creations w
      where w.room_id = p_room_id and w.kind = 'arena' and w.id = c.id and c.owner_id = guest;
  end if;
  perform eights_private.bracket_relink(p_room_id, guest, actor);
  perform eights_private.bracket_commit(p_room_id, false);
  return eights_private.bracket_view(p_room_id, actor);
end;
$$;

create or replace function public.eights_admin_merge_users(p_drop_id text, p_keep_id text, p_room_updates jsonb) returns void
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
  update public.arenas a set owner_id = p_keep_id, updated_at = now() from eights_private.withheld_creations w
    where w.kind = 'arena' and w.id = a.id and a.owner_id = p_drop_id;
  perform eights_private.relink_all_brackets(p_drop_id, p_keep_id);
  delete from public.users where id = p_drop_id;
end;
$$;

-- Changed: what counts as a secret.
create or replace function eights_private.bracket_submit(p_room text, s eights_private.bracket_slots, p_actor text, p_work jsonb) returns void
language plpgsql set search_path = '' as $$
declare
  settings jsonb; work jsonb; chosen text; actor_name text; found_row jsonb; new_id text; created boolean := false; secret boolean;
  kept text[]; candidates integer; needed integer; revision bigint;
begin
  select data->'settings', r.revision + 1 into settings, revision from public.rooms r where id = p_room;
  actor_name := coalesce(eights_private.bracket_player_name(p_room, p_actor), '');
  if p_work is null then select w.work into p_work from eights_private.bracket_work w where slot_id = s.id and author = p_actor; end if;
  work := eights_private.clean_work(p_work);
  chosen := work->>'sourceId';
  if chosen is not null then
    if s.kind = 'combatant' then
      select to_jsonb(c) into found_row from public.combatants c where id = chosen and (owner_id = p_actor
        or (status = 'published' and id <> all (eights_private.hidden_ids('combatant')))) for share;
    else
      select to_jsonb(a) into found_row from public.arenas a where id = chosen and (owner_id = p_actor
        or (status = 'published' and id <> all (eights_private.hidden_ids('arena')))) for share;
    end if;
    if found_row is null then perform eights_private.fail('invalid', 'That creation is not available. Choose another or make a new one.'); end if;
    work := work || jsonb_build_object('name', found_row->'name', 'bio', found_row->'bio', 'houseRules', coalesce(found_row->'rules', '""'));
    new_id := chosen;
    secret := found_row->>'status' = 'stashed' and not eights_private.is_known(s.kind, new_id, p_actor);
  end if;
  if trim(work->>'name') = '' then perform eights_private.fail('invalid', 'Give it a name first.'); end if;
  if s.kind = 'combatant' and (settings->>'biosRequired')::boolean and trim(work->>'bio') = '' then
    perform eights_private.fail('invalid', 'This bracket needs a bio for every combatant.');
  end if;
  -- Say only that it is taken. Who has it, and where, stays private.
  if new_id is not null and exists (select from eights_private.bracket_slots where room_id = p_room and kind = s.kind and entity_id = new_id and id <> s.id) then
    perform eights_private.fail('duplicate', 'That one is already in this bracket. Choose another.');
  end if;
  if new_id is not null and s.kind = 'arena' and settings->>'arenaSource' = 'mixed' then
    select array_agg(entity_id) into kept from eights_private.bracket_slots where room_id = p_room and kind = 'arena' and id <> s.id and entity_id is not null;
    kept := coalesce(kept, '{}') || new_id;
    needed := (settings->>'arenaCount')::integer - (settings->>'playerArenaCount')::integer;
    select count(*) into candidates from eights_private.brackets b, jsonb_array_elements(b.playlist) a where b.room_id = p_room and a->>'id' <> all (kept);
    if candidates < needed then perform eights_private.fail('duplicate', 'The Playlist needs that arena. Choose another.'); end if;
  end if;

  if new_id is not null then
    if s.entity_id is distinct from new_id then perform eights_private.release_slot(s.id); end if;
  else
    created := true; secret := true;
    -- Reopening and submitting again keeps the same creation, so its portrait stays with it.
    if s.entity_id is not null and s.kind = 'combatant' then
      update public.combatants set name = trim(work->>'name'), bio = work->>'bio', updated_at = now()
        where id = s.entity_id and owner_id = p_actor returning id into new_id;
    elsif s.entity_id is not null then
      update public.arenas set name = trim(work->>'name'), bio = work->>'bio', rules = work->>'houseRules', updated_at = now()
        where id = s.entity_id and owner_id = p_actor returning id into new_id;
    end if;
    if new_id is null then
      perform eights_private.release_slot(s.id);
      new_id := gen_random_uuid()::text;
      -- Its secret marker is saved in the same transaction, so no reader ever sees the bare row.
      if s.kind = 'combatant' then
        insert into public.combatants (id, name, bio, owner_id, owner_name) values (new_id, trim(work->>'name'), work->>'bio', p_actor, actor_name);
      else
        insert into public.arenas (id, name, bio, rules, owner_id, owner_name)
          values (new_id, trim(work->>'name'), work->>'bio', work->>'houseRules', p_actor, actor_name);
      end if;
    end if;
    found_row := jsonb_build_object('owner_id', p_actor, 'owner_name', actor_name);
  end if;

  insert into eights_private.bracket_forms (room_id, kind, id, submitted_by, is_created, is_secret, snapshot)
    values (p_room, s.kind, new_id, p_actor, created, secret,
      jsonb_build_object('id', new_id, 'name', trim(work->>'name'), 'ownerId', found_row->'owner_id', 'ownerName', found_row->'owner_name')
      || case when s.kind = 'combatant' then jsonb_strip_nulls(jsonb_build_object('bio', work->'bio',
          'generation', coalesce(found_row#>'{lineage,generation}', '0'), 'bornFrom', found_row#>'{lineage,bornFrom}'))
        else jsonb_build_object('description', work->'bio', 'houseRules', nullif(work->>'houseRules', ''), 'tags', coalesce(found_row->'tags', '[]')) end)
    on conflict (room_id, kind, id) do update set snapshot = excluded.snapshot, submitted_by = excluded.submitted_by,
      is_created = bracket_forms.is_created or excluded.is_created, is_secret = excluded.is_secret;
  insert into eights_private.bracket_work (slot_id, author, work) values (s.id, p_actor, work)
    on conflict (slot_id, author) do update set work = excluded.work;
  update eights_private.bracket_slots set status = 'submitted', entity_id = new_id, submitted_by = p_actor, note = null, changed_revision = revision where id = s.id;
end;
$$;

-- Changed: a name held back from the table passes silently too.
create or replace function eights_private.check_new_name(p_room text, p_kind text, p_name text, p_round text) returns void
language plpgsql set search_path = '' as $$
declare former text[];
begin
  if trim(coalesce(p_name, '')) = '' then perform eights_private.fail('invalid', 'Give the new form a name.'); end if;
  if p_kind <> 'combatant' then return; end if;
  select coalesce(array_agg(v#>>'{outcome,toId}'), '{}') into former from eights_private.bracket_rounds r, jsonb_array_elements(r.superseded) v
    where r.id = p_round and v#>>'{outcome,toId}' is not null;
  if exists (select from public.combatants c where lower(c.name) = lower(trim(p_name)) and c.id <> all (former)
      and not exists (select from eights_private.bracket_forms f where f.kind = 'combatant' and f.id = c.id and f.is_secret)
      and not exists (select from eights_private.withheld_creations w where w.kind = 'combatant' and w.id = c.id))
    or exists (select from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant' and f.is_shown
      and lower(f.snapshot->>'name') = lower(trim(p_name)) and f.id <> all (former)) then
    perform eights_private.fail('invalid', '"' || trim(p_name) || '" already exists. An evolution needs a new name.');
  end if;
end;
$$;

-- Changed: a reveal lifts every marker.
create or replace function eights_private.bracket_commit(p_room text, p_structural boolean default true) returns void
language plpgsql security definer set search_path = '' as $$
declare b eights_private.brackets%rowtype; anonymous boolean; settled boolean; next_revision bigint;
begin
  select * into b from eights_private.brackets where room_id = p_room;
  select coalesce((data->'settings'->>'anonymousCombatants')::boolean, false) into anonymous from public.rooms where id = p_room;
  if b.phase in ('play','review') then
    perform eights_private.refresh_ballot_names(p_room);
    select bool_and(state = 'resolved') into settled from eights_private.bracket_trace(p_room);
    b.phase := case when settled then 'review' else 'play' end;
    update eights_private.brackets set phase = b.phase, repair_path = case when exists (
      select from eights_private.bracket_trace(p_room) where state = 'affected') then repair_path end where room_id = p_room;
  end if;
  if not anonymous or b.phase = 'review' then
    update eights_private.bracket_forms set is_credited = true where room_id = p_room and is_shown and not is_credited;
  else
    -- An elimination reveals the maker of that form and of everything it grew from.
    with recursive gone(id) as (
      select e.id from eights_private.bracket_trace(p_room) t join eights_private.bracket_rounds r on r.id = t.round_id, unnest(r.entrants) e(id)
        where t.state = 'resolved' and r.outcome->>'type' = 'win' and e.id <> r.outcome->>'winnerId'
      union
      select p.id from gone join eights_private.bracket_forms f on f.room_id = p_room and f.kind = 'combatant' and f.id = gone.id, unnest(f.parents) p(id)
    )
    update eights_private.bracket_forms f set is_credited = true from gone
      where f.room_id = p_room and f.kind = 'combatant' and f.id = gone.id and not f.is_credited;
    update eights_private.bracket_forms set is_credited = true where room_id = p_room and kind = 'arena' and is_shown and not is_credited;
  end if;
  -- Revealed here means revealed everywhere, including any bracket that still held it back.
  perform eights_private.reveal(kind, id) from eights_private.bracket_forms where room_id = p_room and is_shown and is_credited
    and (is_secret or exists (select from eights_private.withheld_creations w where w.kind = bracket_forms.kind and w.id = bracket_forms.id));

  perform set_config('eights.bracket_write', 'on', true);
  update public.rooms set data = eights_private.bracket_public(p_room), updated_at = now() where id = p_room returning revision into next_revision;
  perform set_config('eights.bracket_write', 'off', true);
  if p_structural then update eights_private.brackets set structural_revision = next_revision where room_id = p_room; end if;
end;
$$;

-- ── The host's review ───────────────────────────────────────────────────────
-- Changed: block_slot accepts a submitted or approved entry.
create or replace function eights_private.bracket_draft_action(p_room text, p_actor text, p_action text, p_payload jsonb, p_seen bigint) returns void
language plpgsql set search_path = '' as $$
declare s eights_private.bracket_slots%rowtype; n integer; target text;
begin
  if p_action in ('save_work','submit_slot','reopen_slot','pass_off','take_on','approve_slot','veto_slot','block_slot') then
    select * into s from eights_private.bracket_slots where id = p_payload->>'slotId' and room_id = p_room;
    if s.id is null then perform eights_private.fail('invalid', 'That assignment could not be found.'); end if;
  end if;
  if p_action in ('save_work','submit_slot','reopen_slot','pass_off') and s.assignee is distinct from p_actor then
    perform eights_private.fail('not_allowed', 'That assignment is not yours any more.');
  end if;
  if p_action in ('save_work','submit_slot','pass_off') and s.status not in ('open','vetoed') then
    perform eights_private.fail('invalid', 'That assignment is already in. Reopen it to make a change.');
  end if;

  case p_action
  when 'save_work' then
    insert into eights_private.bracket_work (slot_id, author, work) values (s.id, p_actor, eights_private.clean_work(p_payload->'work'))
      on conflict (slot_id, author) do update set work = excluded.work;
  when 'submit_slot' then
    perform eights_private.bracket_submit(p_room, s, p_actor, p_payload->'work');
  when 'reopen_slot' then
    if s.status not in ('submitted','approved') then perform eights_private.fail('invalid', 'That assignment is already open.'); end if;
    -- An old favorite is free for others again. A new creation stays with this slot, still secret.
    if exists (select from eights_private.bracket_forms where room_id = p_room and kind = s.kind and id = s.entity_id and not is_created) then
      perform eights_private.release_slot(s.id);
    end if;
    update eights_private.bracket_slots set status = 'open' where id = s.id;
  when 'pass_off' then
    perform eights_private.release_slot(s.id);
    update eights_private.bracket_slots set assignee = null, status = 'open', note = null where id = s.id;
  when 'take_on' then
    if s.assignee = p_actor then return; end if;
    if s.assignee is not null or s.status not in ('open','vetoed') then
      perform eights_private.fail('taken', 'Someone else took that one first.');
    end if;
    update eights_private.bracket_slots set assignee = p_actor, assigned_at = clock_timestamp(), status = 'open', note = null where id = s.id;
  when 'leave_draft' then
    if (select data->>'host' from public.rooms where id = p_room) = p_actor then
      perform eights_private.fail('not_allowed', 'Pass the host role to someone else before leaving.');
    end if;
    perform eights_private.bracket_leave(p_room, p_actor);
  when 'remove_player' then
    target := p_payload->>'playerId';
    if target = p_actor or not exists (select from eights_private.bracket_voters(p_room) where id = target) then
      perform eights_private.fail('invalid', 'That player is not in this draft.');
    end if;
    perform eights_private.bracket_leave(p_room, target);
  when 'approve_slot' then
    if s.status = 'approved' then return; end if;
    if s.status <> 'submitted' then perform eights_private.fail('stale', 'That entry was reopened. Look again.'); end if;
    -- Never approve a version the host has not seen.
    if p_seen is null or s.changed_revision > p_seen then perform eights_private.fail('stale', 'That entry just changed. Look again.'); end if;
    update eights_private.bracket_slots set status = 'approved' where id = s.id;
  when 'approve_all' then
    update eights_private.bracket_slots set status = 'approved' where room_id = p_room and status = 'submitted' and changed_revision <= p_seen;
  when 'veto_slot' then
    if s.status not in ('submitted','approved') then perform eights_private.fail('stale', 'That entry was reopened. Look again.'); end if;
    if p_seen is null or s.changed_revision > p_seen then perform eights_private.fail('stale', 'That entry just changed. Look again.'); end if;
    if eights_private.is_bot(p_room, s.assignee) then
      update eights_private.bracket_slots set note = (select snapshot->>'name' from eights_private.bracket_forms
        where room_id = p_room and kind = s.kind and id = s.entity_id) where id = s.id;
      perform eights_private.release_slot(s.id);
      update eights_private.bracket_slots set status = 'vetoed',
        assignee = case when exists (select from eights_private.bracket_voters(p_room) where id = s.assignee) then assignee end where id = s.id;
      perform eights_private.fill_bot_slots(p_room);
    else
      perform eights_private.release_slot(s.id);
      delete from eights_private.bracket_work where slot_id = s.id and author = s.submitted_by;
      update eights_private.bracket_slots set status = 'vetoed', note = nullif(left(trim(coalesce(p_payload->>'note', '')), 500), ''),
        assignee = case when exists (select from eights_private.bracket_voters(p_room) where id = s.assignee) then assignee end where id = s.id;
    end if;
  when 'block_slot' then
    -- A submitted entry is vetoed on the way. Never veto a version the host has not seen.
    if s.status in ('submitted','approved') then
      if p_seen is null or s.changed_revision > p_seen then perform eights_private.fail('stale', 'That entry just changed. Look again.'); end if;
      perform eights_private.release_slot(s.id);
      delete from eights_private.bracket_work where slot_id = s.id and author = s.submitted_by;
    end if;
    update eights_private.bracket_slots set assignee = null, status = 'open', note = null where id = s.id;
  end case;
end;
$$;

-- An approval covers the portrait the host saw. A new or removed one sends the entry back.
create function eights_private.portrait_needs_review() returns trigger
language plpgsql security definer set search_path = '' as $$
declare target text; next_revision bigint;
begin
  for target in select s.room_id from eights_private.bracket_slots s where s.kind = 'combatant' and s.entity_id = new.combatant_id
      and s.status in ('submitted','approved') order by s.room_id loop
    select revision + 1 into next_revision from public.rooms where id = target for update;
    -- Read the phase only now. The host may have begun the opening while this waited.
    update eights_private.bracket_slots s set status = 'submitted', changed_revision = next_revision from eights_private.brackets b
      where s.room_id = target and b.room_id = target and coalesce(b.resume_phase, b.phase) = 'draft'
        and s.kind = 'combatant' and s.entity_id = new.combatant_id and s.status in ('submitted','approved');
    if found then perform eights_private.bracket_commit(target); end if;
  end loop;
  return null;
end;
$$;
create trigger portrait_needs_review after insert or update of removed_at on public.combatant_portraits
  for each row execute function eights_private.portrait_needs_review();

-- ── Corrections and publication ─────────────────────────────────────────────
-- Changed: a corrected arena evolution keeps its writer.
create or replace function eights_private.apply_change(p_room text, p_actor text, p_round text, change jsonb) returns boolean
language plpgsql set search_path = '' as $$
declare rd eights_private.bracket_rounds%rowtype; settled text;
begin
  select * into rd from eights_private.bracket_rounds where room_id = p_room and id = p_round;
  if rd.id is null or jsonb_typeof(change) is distinct from 'object' then perform eights_private.fail('invalid', 'That round could not be found.'); end if;
  if jsonb_typeof(change->'rename') = 'object' then
    perform eights_private.reword(p_room, 'combatant', change#>>'{rename,combatantId}', change->'rename');
    return true;
  elsif jsonb_typeof(change->'arena') = 'object' then
    perform eights_private.reword(p_room, 'arena', rd.arena_id, change->'arena');
    return true;
  end if;
  select state into settled from eights_private.bracket_trace(p_room) where round_id = p_round;
  if settled <> 'resolved' then perform eights_private.fail('stale_round', 'Only a settled round can be corrected.'); end if;
  if change ? 'arenaEvolution' then
    if rd.arena_evolution is null then perform eights_private.fail('invalid', 'A correction cannot add an arena evolution.'); end if;
    update eights_private.bracket_rounds r set arena_evolution = null, superseded = superseded || jsonb_build_array(
        (to_jsonb(r) - 'superseded') || jsonb_build_object('supersededAt', eights_private.now_ms(), 'chat', '[]'::jsonb, 'reactions', '{}'::jsonb,
          'picks', '{}'::jsonb, 'prior_votes', '[]'::jsonb)) where id = p_round;
    if jsonb_typeof(change->'arenaEvolution') = 'object' then perform eights_private.evolve_arena(p_room, p_round, change->'arenaEvolution',
      -- Fixing someone's words does not make the host their writer.
      coalesce(rd.arena_evolution->>'authorId', p_actor)); end if;
    return false;
  end if;
  if change ? 'evolution' and not change ? 'winnerId' then
    if rd.outcome->>'type' <> 'win' then perform eights_private.fail('invalid', 'Only a winner can evolve.'); end if;
    change := change || jsonb_build_object('winnerId', rd.outcome->'winnerId');
  end if;
  -- Same two combatants, so what the table said and picked still describes this matchup.
  perform eights_private.archive_round(p_round, array['talk','picks']);
  perform eights_private.record_result(p_room, p_round, change, p_actor, false, true);
  update eights_private.bracket_rounds set resolved_at = rd.resolved_at where id = p_round;
  return false;
end;
$$;

-- Changed: undo waits for a replay, then takes back the newest result.
create or replace function eights_private.bracket_undo(p_room text) returns void
language plpgsql set search_path = '' as $$
declare open_round eights_private.bracket_rounds%rowtype; last_round eights_private.bracket_rounds%rowtype;
begin
  if exists (select from eights_private.bracket_trace(p_room) where state = 'affected') then
    perform eights_private.fail('invalid', 'Finish repairing the affected rounds first.');
  end if;
  -- A replay runs behind rounds that still stand. Reopening another one now would leave two
  -- rounds open out of order, with no way to start the one between them.
  if exists (select from eights_private.bracket_rounds r join eights_private.bracket_rounds later on later.room_id = r.room_id and later.number > r.number
      where r.room_id = p_room and r.status = 'live' and later.status <> 'waiting') then
    perform eights_private.fail('invalid', 'Finish this replay first. You can still correct an earlier round.');
  end if;
  -- After a repair the newest result is not always the highest round.
  select r.* into last_round from eights_private.bracket_rounds r where r.room_id = p_room and r.status = 'resolved'
    order by r.resolved_at desc, r.number desc limit 1;
  if last_round.id is null then perform eights_private.fail('invalid', 'There is no result to undo.'); end if;
  select r.* into open_round from eights_private.bracket_rounds r where r.room_id = p_room and r.status = 'live' limit 1;
  if open_round.id is not null then
    -- The next round had started. Set it aside, with anything people already said in it.
    if open_round.chat <> '[]' or open_round.reactions <> '{}' or open_round.prior_votes <> '[]' or open_round.arena_evolution is not null
       or exists (select from jsonb_object_keys(open_round.picks) voter where not eights_private.is_bot(p_room, voter)) then
      perform eights_private.archive_round(open_round.id);
    end if;
    update eights_private.bracket_rounds set status = 'waiting', entrants = null, arena_id = null, arena_evolution = null, started_at = null,
      pending = '{}', picks = '{}' where id = open_round.id;
  end if;
  perform eights_private.archive_round(last_round.id, array['talk']);
  update eights_private.bracket_rounds set status = 'live', arena_evolution = null, pending = '{}', vote_number = vote_number + 1,
    picks = eights_private.bot_picks(p_room, entrants) where id = last_round.id;
end;
$$;

-- Changed: nothing is published while someone is still writing.
create or replace function eights_private.bracket_publish(p_room text) returns void
language plpgsql set search_path = '' as $$
declare
  game jsonb; b eights_private.brackets%rowtype; final eights_private.bracket_rounds%rowtype; entry record; winner jsonb;
  stats jsonb := '[]'; fighters text[] := '{}'; places text[] := '{}'; lists text[] := '{}'; granted text[] := '{}'; champions text[]; second text; new_id text; version jsonb;
  credit boolean;
begin
  select data into game from public.rooms where id = p_room;
  select * into b from eights_private.brackets where room_id = p_room;
  if exists (select from eights_private.bracket_rounds where room_id = p_room and pending ? 'arena') then
    perform eights_private.fail('invalid', 'Someone is still writing what the arena became. Wait for them or take it back.');
  end if;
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

revoke all on all functions in schema eights_private from public, anon, authenticated;
grant execute on function eights_private.hidden_ids(text) to anon, authenticated;

-- ── Brackets already played ─────────────────────────────────────────────────
-- Show again whatever an old marker kept hidden after it was published, revealed in another
-- bracket or played in Classic.
do $$
declare form record;
begin
  for form in select distinct f.kind, f.id, f.snapshot->>'ownerId' owner from eights_private.bracket_forms f where f.is_secret loop
    if exists (select from public.combatants where form.kind = 'combatant' and id = form.id and status = 'published')
       or exists (select from public.arenas where form.kind = 'arena' and id = form.id and status = 'published')
       or exists (select from eights_private.bracket_forms f where f.kind = form.kind and f.id = form.id and not f.is_secret and f.is_shown and f.is_credited)
       or exists (select from public.rooms r where eights_private.classic_uses(r.data, form.kind, form.id, form.owner)) then
      perform eights_private.reveal(form.kind, form.id);
    end if;
  end loop;
end $$;

-- Hide creations that were written in a draft and then sent back. The bracket kept no list, but
-- such a row was created in the same transaction as its author's submission. An older Stash
-- creation that was entered and vetoed left no trace, so it stays as readable as it was.
insert into eights_private.withheld_creations (kind, id, room_id)
  select made.kind, made.id, sent.room_id from (
    select 'combatant' kind, id, owner_id, created_at from public.combatants where status = 'stashed'
    union all select 'arena', id, owner_id, created_at from public.arenas where status = 'stashed') made
  join eights_private.bracket_requests sent on sent.action = 'submit_slot' and sent.actor = made.owner_id and sent.created_at = made.created_at
  where not exists (select from eights_private.bracket_forms f where f.kind = made.kind and f.id = made.id)
    and not eights_private.is_known(made.kind, made.id, made.owner_id)
  on conflict do nothing;

-- A championship published with a request nobody could answer any more drops the request.
do $$
declare target text;
begin
  for target in select b.room_id from eights_private.brackets b where b.ended_reason = 'published'
      and exists (select from eights_private.bracket_rounds r where r.room_id = b.room_id and r.pending ? 'arena') loop
    update eights_private.bracket_rounds set pending = pending - 'arena' where room_id = target;
    perform eights_private.bracket_commit(target, false);
  end loop;
end $$;
