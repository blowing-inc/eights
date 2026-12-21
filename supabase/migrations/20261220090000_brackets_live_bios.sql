-- Brackets: change a combatant's bio while its round is live. The new words hold from that round on.
-- Forms are shared by every round that shows them, so before the words change, each other round
-- keeps the ones it was played with.
alter table eights_private.bracket_rounds add column bios jsonb not null default '{}';
-- Every bio this bracket replaced, oldest first. It names nobody, so it is safe beside an anonymous form.
alter table eights_private.bracket_forms add column bio_history jsonb not null default '[]';

create function eights_private.as_told(p_combatant jsonb, p_bios jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select case when p_bios ? (p_combatant->>'id') then p_combatant || jsonb_build_object('bio', p_bios->(p_combatant->>'id')) else p_combatant end
$$;

-- One version of a round, live or replaced. It shows a form that fought in it or came out of it.
create function eights_private.keep_bio(v jsonb, p_id text, p_bio text) returns jsonb
language sql immutable set search_path = '' as $$
  select case when (coalesce(v->'entrants' ? p_id, false) or coalesce(v#>>'{outcome,toId}' = p_id, false)) and not coalesce(v->'bios' ? p_id, false)
    then v || jsonb_build_object('bios', coalesce(v->'bios', '{}') || jsonb_build_object(p_id, p_bio)) else v end
$$;

create function eights_private.swap_bio(p_bios jsonb, p_id text, p_old text, p_new text) returns jsonb
language sql immutable set search_path = '' as $$
  select case when p_bios->>p_id = p_old then p_bios || jsonb_build_object(p_id, p_new) else p_bios end
$$;

-- A round that opens again is told with today's words.
create function eights_private.reopen_bios() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.bios := '{}';
  return new;
end;
$$;
create trigger reopen_bios before update on eights_private.bracket_rounds for each row
  when (new.status = 'live' and (old.status <> 'live' or old.started_at is distinct from new.started_at)) execute function eights_private.reopen_bios();

create function eights_private.bracket_edit_bio(p_room text, p_actor text, p_is_host boolean, p jsonb) returns void
language plpgsql set search_path = '' as $$
declare rd eights_private.bracket_rounds%rowtype; f eights_private.bracket_forms%rowtype; was text; now_says text;
begin
  select r.* into rd from eights_private.bracket_rounds r join eights_private.bracket_trace(p_room) t on t.round_id = r.id
    where r.id = p->>'roundId' and t.state = 'live';
  if rd.id is null then perform eights_private.fail('stale_round', 'That round is no longer open.'); end if;
  select * into f from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = p->>'combatantId' and id = any (rd.entrants);
  if f.id is null then perform eights_private.fail('stale_round', 'That combatant is not in this round.'); end if;
  if not p_is_host and f.snapshot->>'ownerId' is distinct from p_actor then
    perform eights_private.fail('not_allowed', 'Only its owner or the host can change this bio.');
  end if;
  if jsonb_typeof(p->'bio') is distinct from 'string' or jsonb_typeof(p->'from') is distinct from 'string' then
    perform eights_private.fail('invalid', 'This bio could not be read.');
  end if;
  was := coalesce(f.snapshot->>'bio', ''); now_says := trim(p->>'bio');
  if length(now_says) > 5000 then perform eights_private.fail('invalid', 'This entry is too long.'); end if;
  if now_says = '' and (select (data->'settings'->>'biosRequired')::boolean from public.rooms where id = p_room) then
    perform eights_private.fail('invalid', 'This bracket needs a bio for every combatant.');
  end if;
  if p->>'from' <> was then perform eights_private.fail('stale', 'This bio changed while you were writing. Copy your words, then open it again.'); end if;
  if now_says = was then return; end if;

  update eights_private.bracket_rounds r set
    bios = case when r.id = rd.id then r.bios else eights_private.keep_bio(to_jsonb(r) - 'superseded', f.id, was)->'bios' end,
    superseded = (select coalesce(jsonb_agg(eights_private.keep_bio(v, f.id, was) order by n), '[]') from jsonb_array_elements(r.superseded) with ordinality old(v, n))
    where r.room_id = p_room;
  -- A replay of the opening introduces the original field.
  update eights_private.brackets set opening = opening || jsonb_build_object('bios', jsonb_build_object(f.id, was) || coalesce(opening->'bios', '{}')) where room_id = p_room;
  update eights_private.bracket_forms set snapshot = snapshot || jsonb_build_object('bio', now_says),
      bio_history = bio_history || jsonb_build_array(jsonb_build_object('bio', was, 'roundNumber', rd.number, 'at', eights_private.now_ms()))
    where room_id = p_room and kind = 'combatant' and id = f.id;
  -- The host runs this game, not someone else's collection. Only the owner reaches the original.
  update public.combatants c set bio = now_says, updated_at = now(), bio_history = c.bio_history || jsonb_build_array(jsonb_build_object(
      'name', c.name, 'bio', c.bio, 'updatedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'updatedBy', c.owner_name))
    where c.id = f.id and c.owner_id = p_actor and c.bio <> now_says;
end;
$$;

-- Correct a wording wherever this bracket shows it. A bio written for another round stays.
create function eights_private.fix_bio(p_room text, p_id text, p_told text, p_new text) returns void
language plpgsql set search_path = '' as $$
declare says text; was text;
begin
  select coalesce(snapshot->>'bio', '') into says from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = p_id;
  was := coalesce(p_told, says);
  update eights_private.bracket_rounds r set bios = eights_private.swap_bio(r.bios, p_id, was, p_new),
    superseded = (select coalesce(jsonb_agg(case when v ? 'bios' then v || jsonb_build_object('bios', eights_private.swap_bio(v->'bios', p_id, was, p_new)) else v end order by n), '[]')
      from jsonb_array_elements(r.superseded) with ordinality old(v, n)) where r.room_id = p_room;
  update eights_private.brackets set opening = opening || jsonb_build_object('bios', eights_private.swap_bio(opening->'bios', p_id, was, p_new))
    where room_id = p_room and opening ? 'bios';
  if says is distinct from was then return; end if;
  update eights_private.bracket_forms set snapshot = snapshot || jsonb_build_object('bio', p_new) where room_id = p_room and kind = 'combatant' and id = p_id;
  update public.combatants c set bio = p_new, updated_at = now() from eights_private.bracket_forms f
    where f.room_id = p_room and f.kind = 'combatant' and f.id = p_id and f.is_created and c.id = p_id and c.status = 'stashed';
end;
$$;

-- Changed: a round shows the bios it was played with.
create or replace function eights_private.show_version(p_room text, v jsonb, p_private boolean default false) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  result jsonb; o jsonb := v->'outcome'; settled boolean := v->>'status' = 'resolved';
  blind boolean; formed eights_private.bracket_forms%rowtype; parent eights_private.bracket_forms%rowtype;
  evolved jsonb := v->'arena_evolution'; pending jsonb := coalesce(v->'pending', '{}'); others jsonb;
begin
  select coalesce((data->'settings'->>'blindVoting')::boolean, false) into blind from public.rooms where id = p_room;
  -- Blind picks open once every voter has chosen or the round has a result.
  blind := blind and not settled and not p_private and exists (
    select from eights_private.bracket_voters(p_room) voter where not (v->'picks' ? voter.id));
  select jsonb_build_object(
    'combatants', coalesce(jsonb_agg(eights_private.as_told(eights_private.show_combatant(p_room, id, p_private), v->'bios') order by n), '[]'),
    'arena', eights_private.show_arena(p_room, v->>'arena_id'),
    'voteNumber', v->'vote_number', 'playerReactions', v->'reactions', 'chat', v->'chat',
    'createdAt', v->'started_at', 'isRevision', v->'is_revision', 'winner', null) into result
    from jsonb_array_elements_text(v->'entrants') with ordinality e(id, n);
  if blind then
    result := result || jsonb_build_object('pickedCount', (select count(*) from jsonb_object_keys(v->'picks')));
  else
    result := result || jsonb_build_object('picks', v->'picks', 'priorVotes', v->'prior_votes');
  end if;

  if evolved <> 'null' then
    select * into formed from eights_private.bracket_forms where room_id = p_room and kind = 'arena' and id = evolved->>'toId';
    result := result || jsonb_build_object('arenaEvolution', jsonb_build_object(
      'fromId', v->'arena_id', 'fromName', result#>'{arena,name}', 'toId', formed.id, 'toName', formed.snapshot->'name',
      'toBio', formed.snapshot->'description', 'toRules', formed.snapshot->'houseRules', 'authorId', evolved->'authorId',
      'authorName', eights_private.bracket_player_name(p_room, evolved->>'authorId'),
      'variantId', formed.id, 'variantName', formed.snapshot->'name', 'snapshot', eights_private.show_arena(p_room, formed.id)));
  end if;
  if pending ? 'arena' then
    result := result || jsonb_build_object('arenaEvolutionPending', pending->'arena');
  end if;

  if not settled then
    -- Naming the writer would name the maker, so a request to "its maker" stays a reference.
    if pending ? 'evolution' then result := result || jsonb_build_object('evolutionPending',
      (pending->'evolution') - case when pending->'evolution' ? 'writerOf' then 'writerId' else '' end); end if;
    if pending ? 'merge' then result := result || jsonb_build_object('mergePending',
      (pending->'merge') - case when pending->'merge' ? 'writerOf' then 'writerId' else '' end); end if;
    return result;
  end if;

  result := result || jsonb_build_object('resolvedAt', v->'resolved_at', 'serverResolvedAt', v->'resolved_at');
  if o->>'type' = 'win' then
    result := result || jsonb_build_object('winner', eights_private.as_told(eights_private.show_combatant(p_room, o->>'winnerId', p_private), v->'bios'));
    if o->>'toId' is not null then
      select * into formed from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = o->>'toId';
      result := result || jsonb_build_object('evolution', jsonb_build_object(
        'fromId', o->'winnerId', 'fromName', result#>'{winner,name}',
        'toId', formed.id, 'toName', formed.snapshot->'name', 'toBio', coalesce(v->'bios'->formed.id, formed.snapshot->'bio'))
        || case when p_private or formed.is_credited then jsonb_build_object(
          'ownerId', formed.snapshot->'ownerId', 'ownerName', formed.snapshot->'ownerName', 'authorId', o->'authorId',
          'authorName', eights_private.bracket_player_name(p_room, o->>'authorId')) else '{}' end);
    end if;
  else
    result := result || jsonb_build_object('draw', jsonb_build_object('combatantIds', v->'entrants'),
      'drawOutcome', case when o->>'type' = 'merge' then 'all_advance' else 'no_advance' end);
    if o->>'type' = 'merge' then
      select * into formed from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = o->>'toId';
      select jsonb_build_object('coOwnerIds', jsonb_agg(f.snapshot->'ownerId'), 'coOwnerNames', jsonb_agg(f.snapshot->'ownerName'))
        into others from eights_private.bracket_forms f
        where f.room_id = p_room and f.kind = 'combatant' and v->'entrants' ? f.id and f.id <> o->>'primaryId';
      result := result || jsonb_build_object('merge', jsonb_build_object('fromIds', v->'entrants',
        'fromNames', (select jsonb_agg(c->'name') from jsonb_array_elements(result->'combatants') c),
        'primaryId', o->'primaryId', 'toId', formed.id, 'toName', formed.snapshot->'name', 'toBio', coalesce(v->'bios'->formed.id, formed.snapshot->'bio'),
        'mergeNote', o->'note')
        || case when p_private or formed.is_credited then others || jsonb_build_object(
          'primaryOwnerId', formed.snapshot->'ownerId', 'primaryOwnerName', formed.snapshot->'ownerName', 'authorId', o->'authorId',
          'authorName', eights_private.bracket_player_name(p_room, o->>'authorId')) else '{}' end);
    end if;
  end if;
  return result;
end;
$$;

-- Changed: the opening keeps the bios it announced.
create or replace function eights_private.bracket_public(p_room text) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  game jsonb; b eights_private.brackets%rowtype; rd eights_private.bracket_rounds%rowtype; t record;
  result jsonb; rounds jsonb := '[]'; item jsonb; old_versions jsonb; entrants jsonb; feeders text[];
  step text; paired boolean; visible integer; names text[]; current_phase text; announced jsonb;
begin
  select data into game from public.rooms where id = p_room;
  select * into b from eights_private.brackets where room_id = p_room;
  step := b.opening->>'step';
  result := (select jsonb_object_agg(key, value) from jsonb_each(game) where key = any (array['id','code','mode','host',
      'seriesOwnerId','hostTransitions','players','spectators','settings','createdAt','devMode']))
    || jsonb_build_object('phase', b.phase, 'combatants', '{}'::jsonb, 'currentRound', eights_private.bracket_current(p_room));
  if b.phase = 'ended' then
    result := result || jsonb_build_object('endedReason', b.ended_reason, 'endedAt', floor(extract(epoch from b.ended_at) * 1000))
      || case when b.ended_reason = 'early' then jsonb_build_object('endedEarly', true, 'stoppedIn', b.resume_phase) else '{}' end;
  end if;
  current_phase := case when b.phase = 'ended' and b.ended_reason = 'early' then b.resume_phase else b.phase end;

  if current_phase = 'draft' then
    return result || jsonb_build_object('rounds', '[]'::jsonb, 'draft', jsonb_build_object(
      'total', (select count(*) from eights_private.bracket_slots where room_id = p_room),
      'submitted', (select count(*) from eights_private.bracket_slots where room_id = p_room and status in ('submitted','approved')),
      'approved', (select count(*) from eights_private.bracket_slots where room_id = p_room and status = 'approved'),
      'block', (select coalesce(jsonb_agg(jsonb_build_object('slotId', id, 'kind', kind) order by kind desc, id), '[]')
        from eights_private.bracket_slots where room_id = p_room and assignee is null and status in ('open','vetoed')),
      'players', (select coalesce(jsonb_agg(jsonb_build_object('playerId', p->>'id',
          'assigned', (select count(*) from eights_private.bracket_slots s where s.room_id = p_room and s.assignee = p->>'id'),
          'submitted', (select count(*) from eights_private.bracket_slots s where s.room_id = p_room and s.assignee = p->>'id'
            and s.status in ('submitted','approved'))) order by n), '[]')
        from jsonb_array_elements(game->'players') with ordinality seats(p, n))));
  end if;

  for t in select * from eights_private.bracket_trace(p_room) loop
    select * into rd from eights_private.bracket_rounds where id = t.round_id;
    -- Opening pairings are known at the bracket reveal. Later ones follow from results.
    -- Forms that meet in their first round and have been seen have met, even if it was set aside.
    paired := rd.stage > 0 or rd.status <> 'waiting'
      or (game->'settings'->>'revealField' = 'meet' and not exists (select from unnest(t.want) w(id)
        join eights_private.bracket_forms f on f.room_id = p_room and f.kind = 'combatant' and f.id = w.id where not f.is_shown))
      or (game->'settings'->>'revealField' = 'announce' and step in ('bracket','done'));
    select array_agg(f.id order by f.slot) into feeders from eights_private.bracket_rounds f
      where f.room_id = p_room and f.stage = rd.stage - 1 and f.slot / 2 = rd.slot;
    select jsonb_agg(case
        when id is null then jsonb_build_object('state', 'pending', 'fromRoundId', feeders[n])
        when not paired then jsonb_build_object('state', 'hidden')
        else jsonb_strip_nulls(jsonb_build_object('state', 'known', 'combatantId', id, 'fromRoundId', feeders[n])) end order by n)
      into entrants from unnest(t.want) with ordinality w(id, n);
    item := jsonb_build_object('id', rd.id, 'number', rd.number, 'stage', rd.stage, 'slot', rd.slot, 'status', t.state,
      'entrants', entrants, 'winner', null);
    old_versions := rd.superseded;
    if t.state in ('live','resolved') then
      item := item || (eights_private.show_version(p_room, to_jsonb(rd)));
    else
      item := item || jsonb_build_object('combatants', case when paired then (
        select coalesce(jsonb_agg(eights_private.show_combatant(p_room, id) order by n), '[]')
        from unnest(t.want) with ordinality w(id, n) where id is not null) else '[]' end);
      -- The version that no longer fits stays readable beside the matchup that replaces it.
      if t.state = 'affected' then
        old_versions := old_versions || jsonb_build_array(to_jsonb(rd) - 'superseded');
        item := item || jsonb_build_object('arena', eights_private.show_arena(p_room, t.want_arena), 'reason', t.reason);
      end if;
    end if;
    if old_versions <> '[]' then
      item := item || jsonb_build_object('superseded', (
        select jsonb_agg(eights_private.show_version(p_room, v) || jsonb_build_object('id', rd.id, 'number', rd.number) order by n)
        from jsonb_array_elements(old_versions) with ordinality o(v, n)));
    end if;
    rounds := rounds || jsonb_build_array(item);
  end loop;

  visible := case when step = 'combatants' then (b.opening->>'index')::integer
    when b.opening->'combatants' <> '[]' then jsonb_array_length(b.opening->'combatants') else 0 end;
  select coalesce(jsonb_agg(eights_private.as_told(eights_private.show_combatant(p_room, id), b.opening->'bios') order by n), '[]') into announced
    from jsonb_array_elements_text(b.opening->'combatants') with ordinality o(id, n) where n <= visible;
  visible := case when step = 'combatants' then 0 when step = 'arenas' then (b.opening->>'index')::integer
    else jsonb_array_length(b.opening->'arenas') end;
  result := result || jsonb_build_object(
    'rounds', rounds,
    'stages', (select jsonb_agg(jsonb_build_object('index', stage, 'size', size, 'roundIds', ids) order by stage)
      from (select stage, count(*) size, jsonb_agg(id order by number) ids from eights_private.bracket_rounds where room_id = p_room group by stage) s),
    'opening', jsonb_build_object('step', step, 'index', b.opening->'index', 'total', b.opening->'total', 'combatants', announced,
      'arenas', (select coalesce(jsonb_agg(eights_private.show_arena(p_room, id) order by n), '[]')
        from jsonb_array_elements_text(b.opening->'arenas') with ordinality o(id, n) where n <= visible)),
    'arenas', (select coalesce(jsonb_agg(jsonb_build_object('slotId', s.id, 'arena', eights_private.show_arena(p_room, coalesce((
          select r.arena_evolution->>'toId' from eights_private.bracket_rounds r
          where r.room_id = p_room and r.pool_position = s.position and r.status <> 'waiting' and r.arena_evolution is not null
          order by r.number desc limit 1), s.entity_id))) order by s.id), '[]')
      from eights_private.bracket_slots s join eights_private.bracket_forms f on f.room_id = s.room_id and f.kind = 'arena' and f.id = s.entity_id
      where s.room_id = p_room and s.kind = 'arena' and f.is_shown));
  if current_phase = 'review' or b.ended_reason = 'published' then
    result := result || jsonb_build_object('championship', eights_private.show_championship(p_room));
  end if;
  return result;
end;
$$;

-- Changed: you.bios lists the bios this person can change.
create or replace function eights_private.bracket_view(p_room text, p_actor text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  game jsonb; b eights_private.brackets%rowtype; rd eights_private.bracket_rounds%rowtype;
  is_host boolean; helper text; seated boolean; you jsonb; mine jsonb;
begin
  select data into game from public.rooms where id = p_room and data->>'mode' = 'brackets';
  if game is null then perform eights_private.fail('invalid', 'This bracket could not be found.'); end if;
  select * into b from eights_private.brackets where room_id = p_room;
  is_host := p_actor is not null and game->>'host' = p_actor;
  seated := p_actor is not null and eights_private.human_player(game, p_actor);
  select identity_id into helper from eights_private.host_assists where room_id = p_room;
  if helper is not null and not eights_private.current_assistant(p_room, helper, game->>'host') then helper := null; end if;
  you := jsonb_build_object('id', p_actor, 'isHost', is_host, 'canHost', is_host or coalesce(helper = p_actor, false),
    'role', case when seated then 'player' when exists (
      select from jsonb_array_elements(coalesce(game->'spectators', '[]')) s where s->>'id' = p_actor) then 'spectator' end,
    'combatantIds', '[]'::jsonb, 'writing', '[]'::jsonb);
  game := game || jsonb_build_object('actingHost', helper);
  if b.room_id is null or p_actor is null then return game || jsonb_build_object('you', you); end if;

  select * into rd from eights_private.bracket_rounds where room_id = p_room and number = eights_private.bracket_current(p_room);
  you := you || jsonb_build_object('pick', rd.picks->p_actor,
    'combatantIds', (select coalesce(jsonb_agg(entity_id order by ordinal), '[]') from eights_private.bracket_slots
      where room_id = p_room and kind = 'combatant' and submitted_by = p_actor and entity_id is not null),
    'writing', (select coalesce(jsonb_agg(jsonb_build_object('roundId', r.id, 'kind', key) order by r.number, key), '[]')
      from eights_private.bracket_rounds r, jsonb_each(r.pending) where r.room_id = p_room and value->>'writerId' = p_actor));
  -- Whose bio this person may change now, and whether that reaches the original or only this bracket.
  if seated and b.phase = 'play' and rd.status = 'live' then
    you := you || jsonb_build_object('bios', (select coalesce(jsonb_object_agg(id, case when snapshot->>'ownerId' = p_actor then 'original' else 'bracket' end), '{}')
      from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = any (rd.entrants) and (is_host or snapshot->>'ownerId' = p_actor)));
  end if;
  if game ? 'draft' then
    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('slotId', s.id, 'kind', s.kind, 'number', s.n, 'status', s.status,
        'work', w.work, 'vetoNote', s.note, 'entry', case when s.status in ('submitted','approved') then
          case when s.kind = 'arena' then eights_private.show_arena(p_room, s.entity_id) else eights_private.show_combatant(p_room, s.entity_id, true) end end))
        order by s.kind desc, s.n), '[]') into mine
      from (select *, row_number() over (partition by kind order by assigned_at, ordinal) n from eights_private.bracket_slots
        where room_id = p_room and assignee = p_actor) s
      left join eights_private.bracket_work w on w.slot_id = s.id and w.author = p_actor;
    game := jsonb_set(game, '{draft,mine}', mine);
    game := jsonb_set(game, '{draft,kept}', (select coalesce(jsonb_agg(jsonb_build_object('slotId', s.id, 'kind', s.kind, 'work', w.work)), '[]')
      from eights_private.bracket_work w join eights_private.bracket_slots s on s.id = w.slot_id
      where s.room_id = p_room and w.author = p_actor and s.assignee is distinct from p_actor));
    -- The one private exception. A temporary helper never receives it.
    if is_host then
      game := jsonb_set(game, '{draft,review}', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'slotId', s.id, 'kind', s.kind, 'status', s.status, 'approved', s.status = 'approved', 'assignee', s.assignee, 'submittedBy', s.submitted_by,
          'entry', case when s.status in ('submitted','approved') then case when s.kind = 'combatant'
            then eights_private.show_combatant(p_room, s.entity_id, true)
            else eights_private.show_arena(p_room, s.entity_id) || (select jsonb_strip_nulls(jsonb_build_object('ownerId', f.snapshot->'ownerId',
              'ownerName', f.snapshot->'ownerName', 'submittedBy', f.submitted_by, 'submittedByName', eights_private.bracket_player_name(p_room, f.submitted_by)))
              from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'arena' and f.id = s.entity_id) end
            || (select jsonb_build_object('isExisting', not f.is_created and not f.snapshot ? 'isBot') from eights_private.bracket_forms f
              where f.room_id = p_room and f.kind = s.kind and f.id = s.entity_id) end)) order by s.kind desc, s.ordinal), '[]')
        from eights_private.bracket_slots s where s.room_id = p_room));
    end if;
  end if;
  if is_host then
    game := game || jsonb_build_object('repair', (select case when count(*) > 0 then jsonb_build_object('path', coalesce(b.repair_path, 'revise'),
      'roundIds', jsonb_agg(round_id order by number)) end from eights_private.bracket_trace(p_room) where state = 'affected'));
  end if;
  return game || jsonb_build_object('you', you);
end;
$$;

-- Changed: a correction fixes the bio its round shows.
create or replace function eights_private.apply_change(p_room text, p_actor text, p_round text, change jsonb) returns boolean
language plpgsql set search_path = '' as $$
declare rd eights_private.bracket_rounds%rowtype; settled text;
begin
  select * into rd from eights_private.bracket_rounds where room_id = p_room and id = p_round;
  if rd.id is null or jsonb_typeof(change) is distinct from 'object' then perform eights_private.fail('invalid', 'That round could not be found.'); end if;
  if jsonb_typeof(change->'rename') = 'object' then
    perform eights_private.reword(p_room, 'combatant', change#>>'{rename,combatantId}', (change->'rename') - 'bio');
    if change->'rename' ? 'bio' then
      perform eights_private.fix_bio(p_room, change#>>'{rename,combatantId}', rd.bios->>(change#>>'{rename,combatantId}'), eights_private.clean_work(change->'rename')->>'bio');
    end if;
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

-- Changed: recording the same form again leaves a bio from a later round alone.
create or replace function eights_private.make_form(p_room text, rd eights_private.bracket_rounds, p_parents text[], p_name text, p_bio text, p_actor text) returns text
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
  -- Its bio changed in a later round. A correction here fixes the words of this round, not those.
  if rd.status <> 'live' and rd.bios ? new_id then
    perform eights_private.fix_bio(p_room, new_id, rd.bios->>new_id, p_bio);
    select f.snapshot->>'bio' into p_bio from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant' and f.id = new_id;
  end if;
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

-- Changed: edit_bio, for the owner or the host. Like a pick, it does not interrupt the host's decision.
create or replace function public.eights_bracket_act(p_room_id text, p_action text, p_payload jsonb, p_request_id uuid, p_expected_revision bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor text := public.eights_current_actor(); room public.rooms%rowtype; b eights_private.brackets%rowtype;
  is_host boolean; can_host boolean; earlier text; p jsonb := coalesce(p_payload, '{}');
  host_only text[] := array['start_draft','remove_player','approve_slot','approve_all','veto_slot','block_slot','begin_opening','advance_opening',
    'skip_opening','undo_last','apply_correction','revise_round','clear_flag','publish','end_early','reopen'];
  hosting text[] := array['start_round','advance','call_vote','resolve','request_evolution','request_merge','request_arena_evolution','take_back','open_award'];
  writing text[] := array['write_evolution','write_merge','write_arena_evolution','decline_writing'];
  playing text[] := array['save_work','submit_slot','reopen_slot','pass_off','take_on','leave_draft','pick','chat','edit_bio'];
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
    when p_action in ('pick','react','chat','edit_bio','call_vote','resolve','request_evolution','request_merge','write_evolution','write_merge','revise_round') then array['play']
    when p_action in ('request_arena_evolution','write_arena_evolution','take_back','decline_writing','undo_last','apply_correction') then array['play','review']
    when p_action in ('open_award','clear_flag','publish') then array['review']
    when p_action = 'end_early' then array['draft','opening','play','review']
    when p_action = 'reopen' then array['ended']
    when p_action = 'spectate' then array['draft','opening','play','review','ended'] end;
  if b.room_id is null and p_action <> 'start_draft' then perform eights_private.fail('stale', 'The bracket has not started.'); end if;
  if phases is null then perform eights_private.fail('invalid', 'This action could not be read.'); end if;
  if coalesce(b.phase, room.data->>'phase') <> all (phases) then
    perform eights_private.fail(case when p_action in ('pick','react','chat','edit_bio') then 'stale_round' else 'stale' end, 'The bracket has moved on.');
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
  elsif p_action = 'edit_bio' then perform eights_private.bracket_edit_bio(p_room_id, actor, is_host, p);
  else perform eights_private.bracket_play_action(p_room_id, actor, can_host, p_action, p);
  end if;

  -- Autosaves are private to one author. Announcing them would tell the table who is typing.
  if p_action = 'save_work' then
    delete from eights_private.bracket_requests where room_id = p_room_id and action = 'save_work' and created_at < now() - interval '1 hour';
  else
    perform eights_private.bracket_commit(p_room_id, p_action not in ('pick','react','chat','edit_bio','spectate'));
  end if;
  return eights_private.bracket_view(p_room_id, actor);
end;
$$;

revoke all on all functions in schema eights_private from public, anon, authenticated;
grant execute on function eights_private.hidden_ids(text) to anon, authenticated;
