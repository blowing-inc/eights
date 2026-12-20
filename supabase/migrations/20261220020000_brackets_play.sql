-- Brackets: the opening, the arena deck, rounds, votes, evolutions, merges and delegated writing.

-- One arena place per round, in play order. Evolving an arena changes what is in a place, never
-- the deal, so the whole deck can be drawn once and survives refreshes and corrections.
create function eights_private.deal_arenas(p_rule text, p_pool integer, p_field integer) returns integer[]
language plpgsql volatile set search_path = '' as $$
declare deck integer[] := '{}'; result integer[] := '{}'; stage_size integer := p_field / 2; i integer;
begin
  while stage_size >= 1 loop
    if p_rule = 'stage' then deck := '{}'; end if;
    for i in 1..stage_size loop
      if p_rule = 'random' then result := result || (1 + floor(random() * p_pool)::integer);
      else
        if cardinality(deck) = 0 then select array_agg(n order by random()) into deck from generate_series(1, p_pool) n; end if;
        result := result || deck[1]; deck := deck[2:];
      end if;
    end loop;
    stage_size := stage_size / 2;
  end loop;
  return result;
end;
$$;

create function eights_private.opening_steps(p_opening jsonb) returns text[]
language sql immutable set search_path = '' as $$
  select case when p_opening->'combatants' <> '[]' then array['combatants'] else '{}' end
    || case when p_opening->'arenas' <> '[]' then array['arenas'] else '{}' end || array['bracket','done']
$$;

-- Move the ceremony to an exact place and mark what the table has now seen.
create function eights_private.set_opening(p_room text, p_step text, p_index integer) returns void
language plpgsql set search_path = '' as $$
declare o jsonb; steps text[]; place integer;
begin
  select opening into o from eights_private.brackets where room_id = p_room;
  steps := eights_private.opening_steps(o);
  place := array_position(steps, p_step);
  update eights_private.brackets set phase = case when p_step = 'done' then 'play' else 'opening' end, opening = o || jsonb_build_object(
    'step', p_step, 'index', p_index, 'total', case when p_step in ('combatants','arenas') then jsonb_array_length(o->p_step) else 1 end)
    where room_id = p_room;
  update eights_private.bracket_forms f set is_shown = true
    from unnest(array['combatants','arenas']) list(name), jsonb_array_elements_text(o->list.name) with ordinality seen(id, n)
    where f.room_id = p_room and f.kind = case list.name when 'combatants' then 'combatant' else 'arena' end and f.id = seen.id
      and not f.is_shown and (array_position(steps, list.name) < place or (list.name = p_step and seen.n <= p_index));
end;
$$;

create function eights_private.bracket_begin(p_room text) returns void
language plpgsql set search_path = '' as $$
declare settings jsonb; needed integer; arena jsonb; o jsonb; deck integer[]; field integer; pool integer;
begin
  select data->'settings' into settings from public.rooms where id = p_room;
  if exists (select from eights_private.bracket_slots where room_id = p_room and status <> 'approved') then
    perform eights_private.fail('invalid', 'Every entry needs to be in and approved first.');
  end if;
  -- Draw what the Playlist owes the pool, around anything players brought themselves.
  needed := (settings->>'arenaCount')::integer - (settings->>'playerArenaCount')::integer;
  for arena in select a from eights_private.brackets b, jsonb_array_elements(b.playlist) a where b.room_id = p_room and not exists (
      select from eights_private.bracket_slots s where s.room_id = p_room and s.kind = 'arena' and s.entity_id = a->>'id') order by random() limit needed loop
    insert into eights_private.bracket_forms (room_id, kind, id, snapshot) values (p_room, 'arena', arena->>'id', arena);
    insert into eights_private.bracket_slots (room_id, kind, is_drafted, status, entity_id) values (p_room, 'arena', false, 'approved', arena->>'id');
  end loop;
  -- Shuffle the field once. Who submitted a combatant plays no part.
  update eights_private.bracket_slots s set position = drawn.n from (
    select id, row_number() over (partition by kind order by random()) n from eights_private.bracket_slots where room_id = p_room) drawn where s.id = drawn.id;
  select count(*) filter (where kind = 'combatant'), count(*) filter (where kind = 'arena') into field, pool
    from eights_private.bracket_slots where room_id = p_room;
  if field <> (settings->>'fieldSize')::integer or pool <> (settings->>'arenaCount')::integer then
    perform eights_private.fail('invalid', 'The field is not complete.');
  end if;
  deck := eights_private.deal_arenas(settings->>'arenaDeal', pool, field);
  insert into eights_private.bracket_rounds (room_id, number, stage, slot, pool_position)
    select p_room, n, stage, slot, deck[n] from (
      select row_number() over (order by stage, slot)::integer n, stage, slot
      from generate_series(0, log(2, field)::integer - 1) stage, lateral generate_series(0, field / (2 ^ (stage + 1))::integer - 1) slot) schedule;
  -- Introductions use their own shuffle, so their order says nothing about the pairings.
  o := jsonb_build_object(
    'combatants', case when settings->>'revealField' = 'meet' then '[]' else (select jsonb_agg(entity_id order by random())
      from eights_private.bracket_slots where room_id = p_room and kind = 'combatant') end,
    'arenas', case when (settings->>'hideArenaPool')::boolean then '[]' else (select jsonb_agg(entity_id order by random())
      from eights_private.bracket_slots where room_id = p_room and kind = 'arena') end);
  update eights_private.brackets set opening = o where room_id = p_room;
  perform eights_private.set_opening(p_room, (eights_private.opening_steps(o))[1], 1);
end;
$$;

create function eights_private.bracket_advance_opening(p_room text, p_action text, p jsonb) returns void
language plpgsql set search_path = '' as $$
declare o jsonb; steps text[]; here integer; there integer; target integer; total integer;
begin
  if p_action = 'skip_opening' then perform eights_private.set_opening(p_room, 'done', 1); return; end if;
  select opening into o from eights_private.brackets where room_id = p_room;
  steps := eights_private.opening_steps(o);
  here := array_position(steps, o->>'step'); there := array_position(steps, p->>'step');
  if there is null or jsonb_typeof(p->'index') is distinct from 'number' or (p->>'index')::numeric % 1 <> 0 then
    perform eights_private.fail('invalid', 'That part of the opening does not exist.');
  end if;
  target := (p->>'index')::integer;
  total := case when p->>'step' in ('combatants','arenas') then jsonb_array_length(o->(p->>'step')) else 1 end;
  if target not between 1 and total then perform eights_private.fail('invalid', 'That part of the opening does not exist.'); end if;
  if there < here or (there = here and target < (o->>'index')::integer) then
    perform eights_private.fail('invalid', 'The opening only moves forward. Anyone can replay it on their own screen.');
  end if;
  perform eights_private.set_opening(p_room, p->>'step', target);
end;
$$;

-- ── Rounds ──────────────────────────────────────────────────────────────────
create function eights_private.bot_picks(p_room text, p_entrants text[]) returns jsonb
language sql volatile set search_path = '' as $$
  select coalesce(jsonb_object_agg(id, p_entrants[1 + floor(random() * cardinality(p_entrants))::integer]), '{}')
  from eights_private.bracket_voters(p_room) where is_bot
$$;

-- Set the played version aside. p_keep names what still describes the matchup that remains.
create function eights_private.archive_round(p_id text, p_keep text[] default '{}') returns void
language sql set search_path = '' as $$
  update eights_private.bracket_rounds r set
    superseded = superseded || jsonb_build_array((to_jsonb(r) - 'superseded') || jsonb_build_object('supersededAt', eights_private.now_ms())
      || case when 'talk' = any (p_keep) then '{"chat":[],"reactions":{}}'::jsonb else '{}' end
      || case when 'picks' = any (p_keep) then '{"picks":{},"prior_votes":[]}'::jsonb else '{}' end),
    chat = case when 'talk' = any (p_keep) then chat else '[]' end,
    reactions = case when 'talk' = any (p_keep) then reactions else '{}' end,
    picks = case when 'picks' = any (p_keep) then picks else '{}' end,
    prior_votes = case when 'picks' = any (p_keep) then prior_votes else '[]' end,
    pending = pending - 'evolution' - 'merge', outcome = null, advance_id = null, resolved_at = null, is_revision = false
  where id = p_id
$$;

create function eights_private.bracket_start_round(p_room text, p_round text) returns void
language plpgsql set search_path = '' as $$
declare t record; o jsonb;
begin
  select opening into o from eights_private.brackets where room_id = p_room;
  if o->>'step' not in ('bracket','done') then perform eights_private.fail('invalid', 'Finish the opening first.'); end if;
  select * into t from eights_private.bracket_trace(p_room) where p_round is null and state = 'ready' or round_id = p_round order by number limit 1;
  if t.round_id is null then perform eights_private.fail('invalid', 'That round could not be found.'); end if;
  if t.state = 'ready' and not exists (select from eights_private.bracket_trace(p_room) where state in ('live','affected') or (state = 'ready' and number < t.number)) then null;
  elsif t.state = 'affected' and array_position(t.want, null) is null and not exists (
    select from eights_private.bracket_trace(p_room) where number < t.number and state in ('live','affected')) then
    perform eights_private.archive_round(t.round_id);
  elsif t.state in ('live','resolved') then perform eights_private.fail('stale', 'That round has already started.');
  else perform eights_private.fail('invalid', 'Finish the earlier rounds first.');
  end if;
  if o->>'step' <> 'done' then perform eights_private.set_opening(p_room, 'done', 1); end if;
  update eights_private.bracket_forms set is_shown = true where room_id = p_room and not is_shown
    and ((kind = 'combatant' and id = any (t.want)) or (kind = 'arena' and id = t.want_arena));
  update eights_private.bracket_rounds set pending = pending - 'arena' where room_id = p_room and pending ? 'arena';
  update eights_private.bracket_rounds set status = 'live', entrants = t.want, arena_id = t.want_arena,
    -- The arena's own story still holds when only the entrants changed.
    arena_evolution = case when arena_id = t.want_arena then arena_evolution end,
    vote_number = case when superseded = '[]' then 1 else vote_number + 1 end,
    picks = eights_private.bot_picks(p_room, t.want), started_at = eights_private.now_ms() where id = t.round_id;
end;
$$;

-- Evolution must give the story something new. A form this round already gave up may return. A
-- clash with a creation still in hiding passes silently, since refusing it would reveal the name.
create function eights_private.check_new_name(p_room text, p_kind text, p_name text, p_round text) returns void
language plpgsql set search_path = '' as $$
declare former text[];
begin
  if trim(coalesce(p_name, '')) = '' then perform eights_private.fail('invalid', 'Give the new form a name.'); end if;
  if p_kind <> 'combatant' then return; end if;
  select coalesce(array_agg(v#>>'{outcome,toId}'), '{}') into former from eights_private.bracket_rounds r, jsonb_array_elements(r.superseded) v
    where r.id = p_round and v#>>'{outcome,toId}' is not null;
  if exists (select from public.combatants c where lower(c.name) = lower(trim(p_name)) and c.id <> all (former)
      and not exists (select from eights_private.bracket_forms f where f.kind = 'combatant' and f.id = c.id and f.is_secret))
    or exists (select from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant' and f.is_shown
      and lower(f.snapshot->>'name') = lower(trim(p_name)) and f.id <> all (former)) then
    perform eights_private.fail('invalid', '"' || trim(p_name) || '" already exists. An evolution needs a new name.');
  end if;
end;
$$;

-- Create the form that comes out of a result. Recording the same one again after a correction
-- returns the original, so later rounds that met it still stand.
create function eights_private.make_form(p_room text, rd eights_private.bracket_rounds, p_parents text[], p_name text, p_bio text, p_actor text) returns text
language plpgsql set search_path = '' as $$
declare
  first eights_private.bracket_forms%rowtype; row_lineage jsonb; born jsonb; code text; new_id text; generation integer; anonymous boolean;
  names jsonb; lineage jsonb; opponent eights_private.bracket_forms%rowtype; is_merge boolean := cardinality(p_parents) > 1; game jsonb;
begin
  select data into game from public.rooms where id = p_room;
  code := coalesce(game->>'code', p_room);
  anonymous := coalesce((game->'settings'->>'anonymousCombatants')::boolean, false);
  perform eights_private.check_new_name(p_room, 'combatant', p_name, rd.id);
  if length(p_name) > 200 or length(p_bio) > 5000 then perform eights_private.fail('invalid', 'This entry is too long.'); end if;
  -- The first parent is the primary one. Its owner keeps the new form, whoever writes it.
  select * into first from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = p_parents[1];
  select max(coalesce((snapshot->>'generation')::integer, 0)) + 1, jsonb_agg(snapshot->'name' order by array_position(rd.entrants, id))
    into generation, names from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = any (p_parents);
  if is_merge then
    born := jsonb_build_object('type', 'merge', 'parentNames', names, 'parentIds', to_jsonb(rd.entrants), 'opponentName', null);
  else
    select f.* into opponent from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant'
      and f.id = any (rd.entrants) and f.id <> p_parents[1];
    born := jsonb_build_object('opponentName', opponent.snapshot->'name', 'opponentId', opponent.id);
  end if;
  born := born || jsonb_build_object('roundNumber', rd.number, 'gameCode', code, 'parentName', first.snapshot->'name');

  select v#>>'{outcome,toId}' into new_id from jsonb_array_elements(rd.superseded) v
    join eights_private.bracket_forms f on f.room_id = p_room and f.kind = 'combatant' and f.id = v#>>'{outcome,toId}'
    where f.parents = p_parents and lower(f.snapshot->>'name') = lower(trim(p_name)) limit 1;
  if new_id is not null then
    update eights_private.bracket_forms set snapshot = snapshot || jsonb_build_object('name', trim(p_name), 'bio', p_bio, 'bornFrom', born)
      where room_id = p_room and kind = 'combatant' and id = new_id;
    update public.combatants c set name = trim(p_name), bio = p_bio, lineage = jsonb_set(c.lineage, '{bornFrom}', born), updated_at = now() where c.id = new_id;
    return new_id;
  end if;

  new_id := gen_random_uuid()::text;
  insert into eights_private.bracket_forms (room_id, kind, id, submitted_by, parents, is_created, is_shown, is_secret, snapshot)
    values (p_room, 'combatant', new_id, first.submitted_by, p_parents, true, true, anonymous, jsonb_strip_nulls(jsonb_build_object(
      'id', new_id, 'name', trim(p_name), 'bio', p_bio, 'ownerId', first.snapshot->'ownerId', 'ownerName', first.snapshot->'ownerName',
      'isBot', first.snapshot->'isBot', 'generation', generation, 'bornFrom', born)));
  if coalesce((first.snapshot->>'isBot')::boolean, false) then return new_id; end if;
  select c.lineage into row_lineage from public.combatants c where c.id = p_parents[1];
  lineage := jsonb_build_object('rootId', coalesce(row_lineage->>'rootId', p_parents[1]), 'parentId', p_parents[1], 'generation', generation, 'bornFrom', born)
    || case when is_merge then jsonb_build_object('coParentIds', to_jsonb(p_parents[2:])) else '{}' end;
  insert into public.combatants (id, name, bio, owner_id, owner_name, lineage)
    values (new_id, trim(p_name), p_bio, first.snapshot->>'ownerId', coalesce(first.snapshot->>'ownerName', ''), lineage);
  insert into public.combatant_groups (combatant_id, group_id, added_by)
    select distinct new_id, group_id, p_actor from public.combatant_groups where combatant_id = any (p_parents);
  return new_id;
end;
$$;

-- Turn a combatant of this round into the person who made it. Anonymous screens cannot name one.
create function eights_private.maker_of(p_room text, rd eights_private.bracket_rounds, p_id text) returns text
language plpgsql stable set search_path = '' as $$
begin
  if p_id is null or p_id <> all (rd.entrants) then perform eights_private.fail('invalid', 'That combatant is not in this round.'); end if;
  return (select snapshot->>'ownerId' from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = p_id);
end;
$$;

create function eights_private.primary_parent(p_room text, rd eights_private.bracket_rounds, m jsonb) returns text
language plpgsql stable set search_path = '' as $$
declare found text;
begin
  if m->>'primaryId' is not null then
    perform eights_private.maker_of(p_room, rd, m->>'primaryId');
    return m->>'primaryId';
  end if;
  select id into found from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = any (rd.entrants)
    and is_credited and snapshot->>'ownerId' = m->>'ownerId' order by array_position(rd.entrants, id) limit 1;
  if found is null then perform eights_private.fail('invalid', 'Choose whose combatant leads the merge.'); end if;
  return found;
end;
$$;

-- Record a result. Every path ends here: host, delegated writer, revision and correction.
create function eights_private.record_result(p_room text, p_round text, p jsonb, p_author text, p_revision boolean default false, p_correcting boolean default false) returns void
language plpgsql set search_path = '' as $$
declare
  rd eights_private.bracket_rounds%rowtype; settings jsonb; o jsonb; winner text; next_id text; primary_id text; is_final boolean; wrote jsonb; original text;
begin
  select * into rd from eights_private.bracket_rounds where id = p_round and room_id = p_room;
  select data->'settings' into settings from public.rooms where id = p_room;
  is_final := not exists (select from eights_private.bracket_rounds where room_id = p_room and stage > rd.stage);
  if (case when p->>'winnerId' is not null then 1 else 0 end) + (case when p->'draw' = 'true' then 1 else 0 end)
     + (case when jsonb_typeof(p->'merge') = 'object' then 1 else 0 end) <> 1 then
    perform eights_private.fail('invalid', 'Choose one result for this round.');
  end if;
  if p->>'winnerId' is not null then
    winner := p->>'winnerId';
    if winner <> all (rd.entrants) then perform eights_private.fail('stale_round', 'That combatant is not in this round.'); end if;
    o := jsonb_build_object('type', 'win', 'winnerId', winner); next_id := winner;
    wrote := p->'evolution';
    if jsonb_typeof(wrote) = 'object' then
      if not (settings->>'allowEvolutions')::boolean then perform eights_private.fail('not_allowed', 'Evolutions are off in this bracket.'); end if;
      next_id := eights_private.make_form(p_room, rd, array[winner], wrote->>'name', coalesce(nullif(trim(wrote->>'bio'), ''),
        (select snapshot->>'bio' from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = winner), ''), p_author);
      o := o || jsonb_build_object('toId', next_id, 'authorId', p_author);
    end if;
  elsif p->'draw' = 'true' then
    if not is_final then perform eights_private.fail('invalid', 'Only the final can end in a draw. Choose a winner or merge them.'); end if;
    o := jsonb_build_object('type', 'draw'); next_id := null;
  else
    if not (settings->>'allowMerges')::boolean then perform eights_private.fail('not_allowed', 'Merges are off in this bracket.'); end if;
    wrote := p->'merge';
    primary_id := eights_private.primary_parent(p_room, rd, wrote);
    next_id := eights_private.make_form(p_room, rd, array[primary_id] || array_remove(rd.entrants, primary_id),
      wrote->>'name', coalesce(trim(wrote->>'bio'), ''), p_author);
    o := jsonb_build_object('type', 'merge', 'primaryId', primary_id, 'toId', next_id, 'authorId', p_author,
      'note', nullif(left(trim(coalesce(wrote->>'mergeNote', '')), 1000), ''));
  end if;
  -- A host who records the same form again does not become its writer.
  if p_correcting and o ? 'authorId' then
    select v#>>'{outcome,authorId}' into original from jsonb_array_elements(rd.superseded) v where v#>>'{outcome,toId}' = next_id limit 1;
    o := o || jsonb_build_object('authorId', coalesce(original, p_author));
  end if;
  update eights_private.bracket_rounds set status = 'resolved', outcome = o, advance_id = next_id, pending = pending - 'evolution' - 'merge',
    resolved_at = eights_private.now_ms(), is_revision = p_revision where id = p_round;
end;
$$;

create function eights_private.evolve_arena(p_room text, p_round text, p jsonb, p_author text) returns void
language plpgsql set search_path = '' as $$
declare rd eights_private.bracket_rounds%rowtype; game jsonb; before eights_private.bracket_forms%rowtype; new_id text; parent public.arenas%rowtype; generation integer;
begin
  select * into rd from eights_private.bracket_rounds where id = p_round;
  select data into game from public.rooms where id = p_room;
  if not (game->'settings'->>'arenaEvolutionEnabled')::boolean then perform eights_private.fail('not_allowed', 'Arena evolution is off in this bracket.'); end if;
  if rd.arena_evolution is not null then perform eights_private.fail('invalid', 'This arena has already evolved this round.'); end if;
  p := eights_private.clean_work(p);
  perform eights_private.check_new_name(p_room, 'arena', p->>'name', rd.id);
  select * into before from eights_private.bracket_forms where room_id = p_room and kind = 'arena' and id = rd.arena_id;
  -- The same arena story told again after a replay keeps its identity.
  select f.id into new_id from jsonb_array_elements(rd.superseded) v join eights_private.bracket_forms f on f.room_id = p_room and f.kind = 'arena'
    and f.id = v#>>'{arena_evolution,toId}' where f.parents = array[rd.arena_id] and lower(f.snapshot->>'name') = lower(trim(p->>'name')) limit 1;
  if new_id is not null then
    update eights_private.bracket_forms set snapshot = snapshot || jsonb_build_object('description', p->'bio', 'houseRules', nullif(p->>'houseRules', ''))
      where room_id = p_room and kind = 'arena' and id = new_id;
    update public.arenas set bio = p->>'bio', rules = p->>'houseRules', updated_at = now() where id = new_id;
  else
    new_id := gen_random_uuid()::text;
    insert into eights_private.bracket_forms (room_id, kind, id, submitted_by, parents, is_created, is_shown, is_credited, snapshot)
      values (p_room, 'arena', new_id, before.submitted_by, array[rd.arena_id], true, true, true, before.snapshot || jsonb_build_object(
        'id', new_id, 'name', trim(p->>'name'), 'description', p->'bio', 'houseRules', nullif(p->>'houseRules', ''),
        'ownerId', game->'host', 'ownerName', eights_private.bracket_player_name(p_room, game->>'host')));
    if not coalesce((before.snapshot->>'isBot')::boolean, false) then
      select * into parent from public.arenas where id = rd.arena_id;
      generation := coalesce(parent.generation, 0) + 1;
      insert into public.arenas (id, name, bio, rules, tags, owner_id, owner_name, root_id, parent_id, generation, born_from)
        values (new_id, trim(p->>'name'), p->>'bio', p->>'houseRules', coalesce(parent.tags, '{}'), game->>'host',
          coalesce(eights_private.bracket_player_name(p_room, game->>'host'), ''), coalesce(parent.root_id, rd.arena_id), rd.arena_id, generation,
          jsonb_build_object('gameCode', coalesce(game->>'code', p_room), 'roundNumber', rd.number, 'seriesId', null));
    end if;
  end if;
  update eights_private.bracket_rounds set arena_evolution = jsonb_build_object('toId', new_id, 'authorId', p_author), pending = pending - 'arena' where id = p_round;
end;
$$;

create function eights_private.bracket_play_action(p_room text, p_actor text, p_can_host boolean, p_action text, p jsonb) returns void
language plpgsql set search_path = '' as $$
declare
  rd eights_private.bracket_rounds%rowtype; t record; settings jsonb; kind text; request jsonb; writer text; reference text; game jsonb; said text;
begin
  if p_action in ('start_round','advance') then
    perform eights_private.bracket_start_round(p_room, p->>'roundId'); return;
  end if;
  select data into game from public.rooms where id = p_room;
  settings := game->'settings';
  select * into rd from eights_private.bracket_rounds where room_id = p_room and id = p->>'roundId';
  select * into t from eights_private.bracket_trace(p_room) where round_id = p->>'roundId';
  if rd.id is null then perform eights_private.fail('stale_round', 'That round could not be found.'); end if;
  kind := case when p_action in ('write_evolution','request_evolution') then 'evolution' when p_action in ('write_merge','request_merge') then 'merge'
    when p_action in ('write_arena_evolution','request_arena_evolution') then 'arena' else p->>'kind' end;
  if kind = 'arena' then
    if t.state not in ('live','resolved') or rd.number <> eights_private.bracket_current(p_room) then
      perform eights_private.fail('stale_round', 'An arena can only evolve during its own round.');
    end if;
  elsif t.state <> 'live' then perform eights_private.fail('stale_round', 'That round is no longer open.');
  end if;

  case p_action
  when 'pick' then
    if jsonb_typeof(p->'voteNumber') is distinct from 'number' or (p->>'voteNumber')::numeric <> rd.vote_number then
      perform eights_private.fail('stale_round', 'A new vote was called. Pick again.');
    end if;
    if p->>'combatantId' is not null and p->>'combatantId' <> all (rd.entrants) then
      perform eights_private.fail('stale_round', 'That combatant is not in this round.');
    end if;
    update eights_private.bracket_rounds set picks = case when p->>'combatantId' is null then picks - p_actor
      else picks || jsonb_build_object(p_actor, p->'combatantId') end where id = rd.id;
  when 'react' then
    if p->>'combatantId' is null or p->>'combatantId' <> all (rd.entrants) or coalesce(p->>'emoji', 'heart') not in ('heart','angry','cry') then
      perform eights_private.fail('invalid', 'That reaction could not be saved.');
    end if;
    update eights_private.bracket_rounds set reactions = reactions || jsonb_build_object(p_actor,
      case when p->>'emoji' is null then coalesce(reactions->p_actor, '{}') - (p->>'combatantId')
      else coalesce(reactions->p_actor, '{}') || jsonb_build_object(p->>'combatantId', p->'emoji') end) where id = rd.id;
  when 'chat' then
    said := trim(coalesce(p->>'text', ''));
    if said = '' or length(said) > 2000 then perform eights_private.fail('invalid', 'That message could not be sent.'); end if;
    update eights_private.bracket_rounds set chat = chat || jsonb_build_array(jsonb_build_object('playerId', p_actor,
      'playerName', coalesce(eights_private.bracket_player_name(p_room, p_actor), '?'), 'text', said, 'ts', eights_private.now_ms())) where id = rd.id;
  when 'call_vote' then
    update eights_private.bracket_rounds set prior_votes = prior_votes || jsonb_build_array(jsonb_build_object('voteNumber', vote_number, 'picks', picks)),
      vote_number = vote_number + 1, picks = eights_private.bot_picks(p_room, rd.entrants) where id = rd.id;
  when 'resolve' then
    perform eights_private.record_result(p_room, rd.id, p, p_actor);
  when 'request_evolution', 'request_merge', 'request_arena_evolution' then
    reference := p->>'writerOf';
    writer := case when reference is not null and kind <> 'arena' then eights_private.maker_of(p_room, rd, reference) else p->>'writerId' end;
    if writer is null or not eights_private.human_player(game, writer) then
      perform eights_private.fail('not_allowed', case when reference is not null then 'Its maker cannot write right now.' else 'That player cannot write right now.' end);
    end if;
    request := jsonb_strip_nulls(jsonb_build_object('writerId', writer, 'writerOf', case when kind <> 'arena' then reference end));
    if kind = 'evolution' then
      if not (settings->>'allowEvolutions')::boolean then perform eights_private.fail('not_allowed', 'Evolutions are off in this bracket.'); end if;
      if p->>'winnerId' is null or p->>'winnerId' <> all (rd.entrants) then perform eights_private.fail('invalid', 'Choose the winner first.'); end if;
      request := request || jsonb_build_object('winnerId', p->'winnerId');
    elsif kind = 'merge' then
      if not (settings->>'allowMerges')::boolean then perform eights_private.fail('not_allowed', 'Merges are off in this bracket.'); end if;
      request := request || jsonb_build_object('fromIds', to_jsonb(rd.entrants), 'primaryId', eights_private.primary_parent(p_room, rd, p));
    else
      if not (settings->>'arenaEvolutionEnabled')::boolean then perform eights_private.fail('not_allowed', 'Arena evolution is off in this bracket.'); end if;
      if rd.arena_evolution is not null then perform eights_private.fail('invalid', 'This arena has already evolved this round.'); end if;
    end if;
    -- A round waits for one result at a time.
    update eights_private.bracket_rounds set pending = case when kind = 'arena' then pending else pending - 'evolution' - 'merge' end
      || jsonb_build_object(kind, request) where id = rd.id;
  when 'write_evolution', 'write_merge' then
    request := rd.pending->kind;
    if request->>'writerId' is distinct from p_actor then perform eights_private.fail('not_allowed', 'The host took this one back.'); end if;
    perform eights_private.record_result(p_room, rd.id, case when kind = 'evolution'
      then jsonb_build_object('winnerId', request->'winnerId', 'evolution', p)
      else jsonb_build_object('merge', p || jsonb_build_object('primaryId', request->'primaryId')) end, p_actor);
  when 'write_arena_evolution' then
    if not p_can_host and rd.pending#>>'{arena,writerId}' is distinct from p_actor then
      perform eights_private.fail('not_allowed', 'The host took this one back.');
    end if;
    perform eights_private.evolve_arena(p_room, rd.id, p, p_actor);
  when 'take_back', 'decline_writing' then
    if kind is null or kind not in ('evolution','merge','arena') then perform eights_private.fail('invalid', 'This action could not be read.'); end if;
    if p_action = 'decline_writing' and rd.pending->kind->>'writerId' is distinct from p_actor then return; end if;
    update eights_private.bracket_rounds set pending = pending - kind where id = rd.id;
  end case;
end;
$$;
