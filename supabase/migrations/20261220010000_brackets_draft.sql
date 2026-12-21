-- Brackets: one entry point for every action, the collective draft and the host's review.

create function eights_private.bracket_settings(s jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  result jsonb := '{"fieldSize":16,"arenaSource":"players","arenaDeal":"stage","revealField":"announce","hideArenaPool":false,
    "isPublic":false,"spectatorsAllowed":true,"anonymousCombatants":false,"blindVoting":false,"biosRequired":false,
    "allowEvolutions":true,"arenaEvolutionEnabled":false,"allowMerges":true}'::jsonb || jsonb_strip_nulls(coalesce(s, '{}'));
  field integer; arenas integer; drafted integer;
begin
  if jsonb_typeof(result->'fieldSize') <> 'number' or (result->>'fieldSize')::numeric not in (4,8,16,32) then
    perform eights_private.fail('invalid', 'Choose a field of 4, 8, 16 or 32 combatants.');
  end if;
  field := (result->>'fieldSize')::integer;
  result := jsonb_build_object('arenaCount', field / 2) || result;
  if jsonb_typeof(result->'arenaCount') <> 'number' or (result->>'arenaCount')::numeric not between 1 and 64
     or (result->>'arenaCount')::numeric % 1 <> 0 then
    perform eights_private.fail('invalid', 'Choose between 1 and 64 arenas.');
  end if;
  arenas := (result->>'arenaCount')::integer;
  if result->>'arenaSource' not in ('players','playlist','mixed') or result->>'arenaDeal' not in ('stage','exhaust','random')
     or result->>'revealField' not in ('announce','meet') then
    perform eights_private.fail('invalid', 'These bracket settings are not valid.');
  end if;
  if exists (select from unnest(array['hideArenaPool','isPublic','spectatorsAllowed','anonymousCombatants','blindVoting',
      'biosRequired','allowEvolutions','arenaEvolutionEnabled','allowMerges']) k where jsonb_typeof(result->k) <> 'boolean') then
    perform eights_private.fail('invalid', 'These bracket settings are not valid.');
  end if;
  if result->>'arenaSource' = 'mixed' then
    if jsonb_typeof(result->'playerArenaCount') is distinct from 'number' or (result->>'playerArenaCount')::numeric % 1 <> 0
       or (result->>'playerArenaCount')::numeric not between 1 and arenas - 1 then
      perform eights_private.fail('invalid', 'Choose how many arenas players fill. Leave at least one for the Playlist.');
    end if;
    drafted := (result->>'playerArenaCount')::integer;
  else
    drafted := case when result->>'arenaSource' = 'players' then arenas else 0 end;
  end if;
  return result || jsonb_build_object('playerArenaCount', drafted);
end;
$$;

-- Deal n slots evenly. The players who get one extra are drawn at random.
create function eights_private.deal(p_room text, n integer) returns text[]
language plpgsql volatile set search_path = '' as $$
declare seats text[]; result text[] := '{}'; i integer;
begin
  select array_agg(id order by random()) into seats from eights_private.bracket_voters(p_room);
  for i in 0..n - 1 loop result := result || seats[i % cardinality(seats) + 1]; end loop;
  return result;
end;
$$;

create function eights_private.clean_work(p_work jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare result jsonb;
begin
  if jsonb_typeof(p_work) is distinct from 'object' or exists (
    select from jsonb_each(p_work) where key in ('name','bio','houseRules','sourceId') and jsonb_typeof(value) not in ('string','null')) then
    perform eights_private.fail('invalid', 'This entry could not be read.');
  end if;
  result := jsonb_build_object('name', coalesce(p_work->>'name', ''), 'bio', coalesce(p_work->>'bio', ''),
    'houseRules', coalesce(p_work->>'houseRules', ''), 'sourceId', nullif(p_work->>'sourceId', ''));
  if length(result->>'name') > 200 or length(result->>'bio') > 5000 or length(result->>'houseRules') > 2000 then
    perform eights_private.fail('invalid', 'This entry is too long.');
  end if;
  return result;
end;
$$;

-- Let go of whatever fills a slot. A creation made for it returns to its creator's Stash.
create function eights_private.release_slot(p_slot text) returns void
language plpgsql set search_path = '' as $$
declare s eights_private.bracket_slots%rowtype; was_created boolean;
begin
  select * into s from eights_private.bracket_slots where id = p_slot;
  if s.entity_id is null then return; end if;
  delete from eights_private.bracket_forms where room_id = s.room_id and kind = s.kind and id = s.entity_id returning is_created into was_created;
  if was_created and s.kind = 'combatant' then
    update public.combatants set source = 'created', updated_at = now() where id = s.entity_id and status = 'stashed';
  end if;
  update eights_private.bracket_slots set entity_id = null, submitted_by = null where id = p_slot;
end;
$$;

-- Bots live only in the room. They have no Cast rows and no career.
create function eights_private.fill_bot_slots(p_room text) returns void
language plpgsql set search_path = '' as $$
declare
  s eights_private.bracket_slots%rowtype; new_id text; names text[]; used integer; label text; bot text; revision bigint;
  fighters text[] := array['Lorem Ipsum','Dolor Sit','Amet Consectetur','Adipiscing Elit','Sed Do Eiusmod','Tempor Incididunt','Ut Labore','Et Dolore',
    'Magna Aliqua','Enim Minim','Veniam Quis','Nostrud Exercit','Ullamco Laboris','Nisi Aliquip','Ex Ea Commodo','Consequat Duis'];
  bios text[] := array['Forged in the fires of placeholder text, their power is unknowable.','Ancient beyond reckoning. Meaning: disputed.',
    'Transcends the concept of biography.','Once defeated a semicolon in single combat.','No bio. Only vibes.',
    'Their origin story is redacted for legal reasons.','Exists primarily as a rhetorical device.','Lorem ipsum dolor sit amet — this IS their bio.'];
  places text[] := array['The Loading Dock','Placeholder Plaza','The Unrendered Void','Margin of Error','The Second Draft','Null Island',
    'The Overflow Car Park','Terms and Conditions','The Waiting Room','Untitled Document','The Blinking Cursor','Spare Conference Room B',
    'The Lost Attachment','Footnote Canyon','The Recycling Bin','Default Settings'];
begin
  select r.revision + 1 into revision from public.rooms r where id = p_room;
  for s in select slots.* from eights_private.bracket_slots slots where room_id = p_room and status in ('open','vetoed')
      and eights_private.is_bot(p_room, assignee) order by ordinal loop
    new_id := gen_random_uuid()::text;
    bot := eights_private.bracket_player_name(p_room, s.assignee);
    names := case when s.kind = 'combatant' then fighters else places end;
    -- Prefer a name nobody in this bracket has yet. A veto never brings the same name back.
    select name into label from unnest(names) name where name is distinct from s.note and not exists (
      select from eights_private.bracket_forms f where f.room_id = p_room and f.kind = s.kind and f.snapshot->>'name' = name) order by random() limit 1;
    if label is null then
      select count(*) into used from eights_private.bracket_forms where room_id = p_room and kind = s.kind;
      label := names[1 + floor(random() * cardinality(names))::integer] || ' ' || (used + 1);
    end if;
    insert into eights_private.bracket_forms (room_id, kind, id, submitted_by, snapshot) values (p_room, s.kind, new_id, s.assignee,
      jsonb_build_object('id', new_id, 'name', label, 'ownerId', s.assignee, 'ownerName', bot, 'isBot', true) || case when s.kind = 'combatant'
        then jsonb_build_object('bio', bios[1 + floor(random() * 8)::integer], 'generation', 0)
        else jsonb_build_object('description', 'A bot picked this. Nobody has been there.', 'houseRules', null, 'tags', '[]'::jsonb) end);
    update eights_private.bracket_slots set status = 'submitted', entity_id = new_id, submitted_by = s.assignee, note = null,
      changed_revision = revision where id = s.id;
  end loop;
end;
$$;

create function eights_private.playlist_arenas(p_playlist text, p_actor text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(distinct jsonb_build_object('id', a.id, 'name', a.name, 'description', a.bio, 'houseRules', nullif(a.rules, ''),
      'tags', a.tags, 'ownerId', a.owner_id, 'ownerName', a.owner_name)), '[]')
  from public.arena_playlists p join public.arena_playlist_slots s on s.playlist_id = p.id join public.arenas a on a.id = s.arena_id
  where p.id::text = p_playlist and (p.status = 'published' or p.owner_id = p_actor)
    and a.id <> all (eights_private.hidden_ids('arena'))
$$;

create function eights_private.bracket_start_draft(p_room text, p_actor text) returns void
language plpgsql set search_path = '' as $$
declare game jsonb; s jsonb; offered jsonb := '[]'; needed integer; have integer;
begin
  select data into game from public.rooms where id = p_room;
  s := eights_private.bracket_settings(game->'settings');
  if s->>'arenaSource' <> 'players' then
    offered := eights_private.playlist_arenas(s->>'playlistId', p_actor);
    needed := (s->>'arenaCount')::integer - (s->>'playerArenaCount')::integer;
    have := jsonb_array_length(offered);
    if have < needed then
      perform eights_private.fail('playlist_small', 'This Playlist has ' || have || ' of the ' || needed
        || ' arenas this bracket needs. Use fewer arenas, let players fill the gap or choose another Playlist.',
        jsonb_build_object('need', needed, 'have', have));
    end if;
  end if;
  insert into eights_private.brackets (room_id, phase, playlist) values (p_room, 'draft', offered);
  perform set_config('eights.bracket_write', 'on', true);
  update public.rooms set data = jsonb_set(game, '{settings}', s) where id = p_room;
  perform set_config('eights.bracket_write', 'off', true);
  -- Two independent deals. One player may well get both extras.
  insert into eights_private.bracket_slots (room_id, kind, assignee)
    select p_room, 'combatant', unnest(eights_private.deal(p_room, (s->>'fieldSize')::integer));
  if (s->>'playerArenaCount')::integer > 0 then
    insert into eights_private.bracket_slots (room_id, kind, assignee)
      select p_room, 'arena', unnest(eights_private.deal(p_room, (s->>'playerArenaCount')::integer));
  end if;
  perform eights_private.fill_bot_slots(p_room);
end;
$$;

create function eights_private.bracket_submit(p_room text, s eights_private.bracket_slots, p_actor text, p_work jsonb) returns void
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
        or (status = 'published' and id <> all (eights_private.hidden_ids('combatant'))));
    else
      select to_jsonb(a) into found_row from public.arenas a where id = chosen and (owner_id = p_actor
        or (status = 'published' and id <> all (eights_private.hidden_ids('arena'))));
    end if;
    if found_row is null then perform eights_private.fail('invalid', 'That creation is not available. Choose another or make a new one.'); end if;
    work := work || jsonb_build_object('name', found_row->'name', 'bio', found_row->'bio', 'houseRules', coalesce(found_row->'rules', '""'));
    new_id := chosen;
    secret := found_row->>'status' = 'stashed';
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

-- Finished work stays. Everything unfinished goes to the Block.
create function eights_private.bracket_leave(p_room text, p_player text) returns void
language plpgsql set search_path = '' as $$
declare s record; game jsonb;
begin
  for s in select id from eights_private.bracket_slots where room_id = p_room and assignee = p_player and status in ('open','vetoed') loop
    perform eights_private.release_slot(s.id);
    update eights_private.bracket_slots set assignee = null, status = 'open', note = null where id = s.id;
  end loop;
  select data into game from public.rooms where id = p_room;
  perform set_config('eights.bracket_write', 'on', true);
  update public.rooms set data = jsonb_set(game, '{players}', (
    select jsonb_agg(case when p->>'id' = p_player then p || '{"left":true}' else p end order by n)
    from jsonb_array_elements(game->'players') with ordinality seats(p, n))) where id = p_room;
  perform set_config('eights.bracket_write', 'off', true);
  delete from eights_private.host_assists where room_id = p_room and identity_id = p_player;
end;
$$;

create function eights_private.bracket_draft_action(p_room text, p_actor text, p_action text, p_payload jsonb, p_seen bigint) returns void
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
    if s.status not in ('open','vetoed') then perform eights_private.fail('invalid', 'Veto the entry before putting it on the Block.'); end if;
    perform eights_private.release_slot(s.id);
    update eights_private.bracket_slots set assignee = null, status = 'open', note = null where id = s.id;
  end case;
end;
$$;

-- Who may do what, and when. Every write passes through here, under the room's row lock.
create function public.eights_bracket_act(p_room_id text, p_action text, p_payload jsonb, p_request_id uuid, p_expected_revision bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor text := public.eights_current_actor(); room public.rooms%rowtype; b eights_private.brackets%rowtype;
  is_host boolean; can_host boolean; earlier text; p jsonb := coalesce(p_payload, '{}');
  host_only text[] := array['start_draft','remove_player','approve_slot','approve_all','veto_slot','block_slot','begin_opening','advance_opening',
    'skip_opening','undo_last','apply_correction','revise_round','clear_flag','publish','end_early','reopen'];
  hosting text[] := array['start_round','advance','call_vote','resolve','request_evolution','request_merge','request_arena_evolution','take_back','open_award'];
  writing text[] := array['write_evolution','write_merge','write_arena_evolution','decline_writing'];
  playing text[] := array['save_work','submit_slot','reopen_slot','pass_off','take_on','leave_draft','pick','chat'];
  -- Decisions that would mean something else if the bracket had moved on.
  guarded text[] := array['begin_opening','advance_opening','skip_opening','start_round','advance','resolve','undo_last','apply_correction',
    'revise_round','publish','end_early','reopen','open_award','clear_flag'];
  phases text[];
begin
  if actor is null then perform eights_private.fail('not_allowed', 'Your session has ended. Rejoin to continue.'); end if;
  select * into room from public.rooms where id = p_room_id for update;
  if room.id is null or room.data->>'mode' is distinct from 'brackets' then perform eights_private.fail('invalid', 'This bracket could not be found.'); end if;
  if p_request_id is null or p_action is null or jsonb_typeof(p) <> 'object' then perform eights_private.fail('invalid', 'This action could not be read.'); end if;
  select r.actor into earlier from eights_private.bracket_requests r where r.room_id = p_room_id and r.request_id = p_request_id;
  if earlier = actor then return eights_private.bracket_view(p_room_id, actor);
  elsif earlier is not null then perform eights_private.fail('invalid', 'This action could not be read.'); end if;

  is_host := room.data->>'host' = actor;
  can_host := is_host or eights_private.current_assistant(p_room_id, actor, room.data->>'host');
  if p_action = any (host_only) and not is_host then perform eights_private.fail('not_allowed', 'Only the host can do that.'); end if;
  if p_action = any (hosting) and not can_host then perform eights_private.fail('not_allowed', 'Only the host can do that.'); end if;
  if p_action = any (playing || writing) and not eights_private.human_player(room.data, actor) then
    perform eights_private.fail('not_allowed', 'Only players in this bracket can do that.');
  end if;
  if p_action = 'react' and not eights_private.human_player(room.data, actor) and not exists (
    select from jsonb_array_elements(coalesce(room.data->'spectators', '[]')) s where s->>'id' = actor) then
    perform eights_private.fail('not_allowed', 'Join as a spectator to react.');
  end if;

  select * into b from eights_private.brackets where room_id = p_room_id;
  phases := case
    when p_action = 'start_draft' then array['lobby']
    when p_action in ('save_work','submit_slot','reopen_slot','pass_off','take_on','leave_draft','remove_player','approve_slot','approve_all',
      'veto_slot','block_slot','begin_opening') then array['draft']
    when p_action in ('advance_opening','skip_opening') then array['opening']
    when p_action in ('start_round','advance') then array['opening','play']
    when p_action in ('pick','react','chat','call_vote','resolve','request_evolution','request_merge','write_evolution','write_merge','revise_round') then array['play']
    when p_action in ('request_arena_evolution','write_arena_evolution','take_back','decline_writing','undo_last','apply_correction') then array['play','review']
    when p_action in ('open_award','clear_flag','publish') then array['review']
    when p_action = 'end_early' then array['draft','opening','play','review']
    when p_action = 'reopen' then array['ended']
    when p_action = 'spectate' then array['draft','opening','play','review','ended'] end;
  if b.room_id is null and p_action <> 'start_draft' then perform eights_private.fail('stale', 'The bracket has not started.'); end if;
  if phases is null then perform eights_private.fail('invalid', 'This action could not be read.'); end if;
  if coalesce(b.phase, room.data->>'phase') <> all (phases) then
    perform eights_private.fail(case when p_action in ('pick','react','chat') then 'stale_round' else 'stale' end, 'The bracket has moved on.');
  end if;
  if p_action = 'start_draft' and p_expected_revision is distinct from room.revision then
    perform eights_private.fail('stale', 'The lobby just changed. Check it and start again.');
  end if;
  if p_action = any (guarded) and (p_expected_revision is null or p_expected_revision < b.structural_revision) then
    perform eights_private.fail('stale', 'The bracket just changed. Check it and try again.');
  end if;

  insert into eights_private.bracket_requests (room_id, request_id, actor, action) values (p_room_id, p_request_id, actor, p_action);
  if p_action = 'start_draft' then perform eights_private.bracket_start_draft(p_room_id, actor);
  elsif p_action = 'spectate' then perform eights_private.bracket_spectate(p_room_id, actor, p->>'name');
  elsif p_action in ('end_early','reopen') then perform eights_private.bracket_end_action(p_room_id, p_action);
  elsif p_action = 'begin_opening' then perform eights_private.bracket_begin(p_room_id);
  elsif phases = array['draft'] then perform eights_private.bracket_draft_action(p_room_id, actor, p_action, p, p_expected_revision);
  elsif p_action in ('advance_opening','skip_opening') then perform eights_private.bracket_advance_opening(p_room_id, p_action, p);
  elsif p_action in ('undo_last','apply_correction','revise_round') then perform eights_private.bracket_correct(p_room_id, actor, p_action, p);
  elsif p_action in ('open_award','clear_flag','publish') then perform eights_private.bracket_finish_action(p_room_id, actor, p_action, p);
  else perform eights_private.bracket_play_action(p_room_id, actor, can_host, p_action, p);
  end if;

  -- Autosaves are private to one author. Announcing them would tell the table who is typing.
  if p_action = 'save_work' then
    delete from eights_private.bracket_requests where room_id = p_room_id and action = 'save_work' and created_at < now() - interval '1 hour';
  else
    perform eights_private.bracket_commit(p_room_id, p_action not in ('pick','react','chat','spectate'));
  end if;
  return eights_private.bracket_view(p_room_id, actor);
end;
$$;
revoke all on function public.eights_bracket_act(text,text,jsonb,uuid,bigint) from public;
grant execute on function public.eights_bracket_act(text,text,jsonb,uuid,bigint) to anon, authenticated;

create function eights_private.bracket_spectate(p_room text, p_actor text, p_name text) returns void
language plpgsql set search_path = '' as $$
declare game jsonb; others jsonb; label text;
begin
  select data into game from public.rooms where id = p_room;
  if not coalesce((game->'settings'->>'spectatorsAllowed')::boolean, true) then
    perform eights_private.fail('not_allowed', 'This bracket is not open to spectators.');
  end if;
  if eights_private.human_player(game, p_actor) then perform eights_private.fail('invalid', 'You already have a seat in this bracket.'); end if;
  label := coalesce(nullif(left(trim(coalesce(p_name, '')), 40), ''), (select username from eights_private.identities where id = p_actor), 'Spectator');
  select coalesce(jsonb_agg(s order by n), '[]') into others from jsonb_array_elements(coalesce(game->'spectators', '[]')) with ordinality x(s, n)
    where s->>'id' <> p_actor;
  perform set_config('eights.bracket_write', 'on', true);
  update public.rooms set data = jsonb_set(game, '{spectators}', others || jsonb_build_array(jsonb_build_object('id', p_actor, 'name', label))) where id = p_room;
  perform set_config('eights.bracket_write', 'off', true);
end;
$$;
