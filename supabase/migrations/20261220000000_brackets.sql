-- Brackets. See docs/brackets.md.
--
-- public.rooms stays readable by everyone and holds only what an outsider may see. Drafts,
-- submitters, pairings, arena deals and hidden picks live here in eights_private. Every change
-- rebuilds the public copy from the private record, so nothing has to be scrubbed afterwards.
-- No backfill: existing rooms have no mode and stay Classic.

create table eights_private.brackets (
  room_id text primary key references public.rooms(id) on delete cascade,
  phase text not null check (phase in ('draft','opening','play','review','ended')),
  -- An early end remembers where to resume.
  resume_phase text,
  ended_reason text check (ended_reason in ('early','published')),
  ended_at timestamptz,
  -- The room revision of the last change a host decision could depend on. Picks, chat and
  -- reactions also bump the room, and must not make every host tap stale.
  structural_revision bigint not null default 0,
  -- Arenas the Playlist offered when the draft started.
  playlist jsonb not null default '[]',
  opening jsonb,
  repair_path text check (repair_path in ('revise','replay')),
  awards jsonb not null default '{}',
  award_history jsonb not null default '[]',
  publication jsonb
);

-- Each combatant or arena as this bracket knows it. Later Workshop edits do not rewrite the game.
create table eights_private.bracket_forms (
  room_id text not null references eights_private.brackets(room_id) on delete cascade,
  kind text not null check (kind in ('combatant','arena')),
  id text not null,
  snapshot jsonb not null,
  submitted_by text,
  parents text[] not null default '{}',
  -- This bracket made the catalog row.
  is_created boolean not null default false,
  -- The catalog row is hidden from everyone except its owner.
  is_secret boolean not null default false,
  -- The table has seen it, and may know who made it.
  is_shown boolean not null default false,
  is_credited boolean not null default false,
  primary key (room_id, kind, id)
);
create index bracket_forms_secret on eights_private.bracket_forms (kind, id) where is_secret;
create index bracket_forms_entity on eights_private.bracket_forms (kind, id);

create table eights_private.bracket_slots (
  id text primary key default gen_random_uuid()::text,
  room_id text not null references eights_private.brackets(room_id) on delete cascade,
  kind text not null check (kind in ('combatant','arena')),
  is_drafted boolean not null default true,
  -- Nobody assigned means the slot is on the Block.
  assignee text,
  status text not null default 'open' check (status in ('open','submitted','approved','vetoed')),
  entity_id text,
  submitted_by text,
  note text,
  changed_revision bigint not null default 0,
  -- Place in the field, or in the arena pool. Drawn when the opening begins.
  position integer,
  ordinal integer generated always as identity
);
create index bracket_slots_room on eights_private.bracket_slots (room_id);
create unique index bracket_slots_no_duplicates on eights_private.bracket_slots (room_id, kind, entity_id) where entity_id is not null;

-- Unfinished writing belongs to its author, even after the slot moves on.
create table eights_private.bracket_work (
  slot_id text not null references eights_private.bracket_slots(id) on delete cascade,
  author text not null,
  work jsonb not null,
  primary key (slot_id, author)
);

create table eights_private.bracket_rounds (
  id text primary key default gen_random_uuid()::text,
  room_id text not null references eights_private.brackets(room_id) on delete cascade,
  number integer not null,
  stage integer not null,
  slot integer not null,
  -- The arena deal is fixed for the whole bracket before the first round.
  pool_position integer not null,
  status text not null default 'waiting' check (status in ('waiting','live','resolved')),
  -- What the round was actually played with.
  entrants text[],
  arena_id text,
  vote_number integer not null default 1,
  picks jsonb not null default '{}',
  prior_votes jsonb not null default '[]',
  reactions jsonb not null default '{}',
  chat jsonb not null default '[]',
  pending jsonb not null default '{}',
  -- { type: win | draw | merge, winnerId, primaryId, toId, authorId, note }
  outcome jsonb,
  advance_id text,
  arena_evolution jsonb,
  started_at bigint,
  resolved_at bigint,
  is_revision boolean not null default false,
  superseded jsonb not null default '[]',
  unique (room_id, number)
);

-- A repeated request returns the current view and changes nothing.
create table eights_private.bracket_requests (
  room_id text not null references public.rooms(id) on delete cascade,
  request_id uuid not null,
  actor text not null,
  action text not null,
  created_at timestamptz not null default now(),
  primary key (room_id, request_id)
);

do $$
declare name text;
begin
  foreach name in array array['brackets','bracket_forms','bracket_slots','bracket_work','bracket_rounds','bracket_requests'] loop
    execute 'alter table eights_private.' || name || ' enable row level security';
    execute 'revoke all on table eights_private.' || name || ' from public, anon, authenticated, service_role';
  end loop;
end $$;

-- ── Catalog secrecy ─────────────────────────────────────────────────────────
-- Policies run this once per query. It lives outside the API so the list itself stays private.
create function eights_private.hidden_ids(p_kind text) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct id), '{}') from eights_private.bracket_forms
  where kind = p_kind and is_secret and snapshot->>'ownerId' is distinct from public.eights_current_actor()
$$;
revoke all on function eights_private.hidden_ids(text) from public;
grant execute on function eights_private.hidden_ids(text) to anon, authenticated;

drop policy "public read combatants" on public.combatants;
create policy "public read combatants" on public.combatants for select
  using (id <> all (array(select unnest(eights_private.hidden_ids('combatant')))));
drop policy "public read arenas" on public.arenas;
create policy "public read arenas" on public.arenas for select
  using (id <> all (array(select unnest(eights_private.hidden_ids('arena')))));
drop policy "public read portraits" on public.combatant_portraits;
create policy "public read portraits" on public.combatant_portraits for select
  using (combatant_id <> all (array(select unnest(eights_private.hidden_ids('combatant')))));
drop policy "public read combatant_groups" on public.combatant_groups;
create policy "public read combatant_groups" on public.combatant_groups for select
  using (combatant_id <> all (array(select unnest(eights_private.hidden_ids('combatant')))));
drop policy "public read arena_playlist_slots" on public.arena_playlist_slots;
create policy "public read arena_playlist_slots" on public.arena_playlist_slots for select
  using (arena_id <> all (array(select unnest(eights_private.hidden_ids('arena')))));
drop policy "public read arena_reactions" on public.arena_reactions;
create policy "public read arena_reactions" on public.arena_reactions for select
  using (arena_id <> all (array(select unnest(eights_private.hidden_ids('arena')))));

-- A creation in an unfinished bracket cannot disappear from under it. Someone else's use of a
-- creation is not mentioned, so a refusal never tells its owner it was drafted.
create function eights_private.guard_bracket_creation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public.eights_current_actor() is not null and exists (
    select from eights_private.bracket_forms f join eights_private.brackets b using (room_id)
    where f.kind = tg_argv[0] and f.id = old.id and b.ended_reason is distinct from 'published'
      and (f.submitted_by = public.eights_current_actor() or f.is_created)
  ) then
    raise exception 'This creation is in a bracket. Finish the bracket before deleting it.' using errcode = '42501';
  end if;
  return old;
end;
$$;
create trigger guard_bracket_creation before delete on public.combatants
  for each row execute function eights_private.guard_bracket_creation('combatant');
create trigger guard_bracket_creation before delete on public.arenas
  for each row execute function eights_private.guard_bracket_creation('arena');

-- ── Classic paths keep away from brackets ───────────────────────────────────
-- The lobby uses ordinary saves. After that, only bracket functions may write the row.
create function eights_private.guard_bracket_room() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  actor text := public.eights_current_actor();
  handoff text[] := array['_revision','host','hostTransitions','seriesOwnerId'];
begin
  if current_setting('eights.bracket_write', true) = 'on' then return new; end if;
  if tg_op = 'UPDATE' then
    if old.data->>'mode' is distinct from new.data->>'mode' then
      raise exception 'A game cannot change its mode' using errcode = '42501';
    end if;
    if new.data->>'mode' is distinct from 'brackets' then return new; end if;
    if old.data->>'phase' <> 'lobby' then
      if (old.data - handoff) = (new.data - handoff) then return new; end if;
      raise exception 'This change is not available in a bracket' using errcode = '42501';
    end if;
    -- Closing an unused lobby. Nothing else can take it out of the lobby here.
    if new.data->>'phase' = 'ended' and new.data ? 'cancelledAt' and
       (old.data - array['_revision','phase']) = (new.data - array['_revision','phase','cancelledAt']) then
      return new;
    end if;
  elsif new.data->>'mode' is distinct from 'brackets' then return new;
  end if;
  if new.data->>'phase' is distinct from 'lobby'
     or new.data ?| array['draft','opening','stages','championship','endedReason','prevRoomId','nextRoomId','seriesId','seasonId']
     or coalesce(new.data->'rounds','[]') <> '[]' or coalesce(new.data->'combatants','{}') <> '{}' then
    raise exception 'This change is not available in a bracket' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger aa_guard_bracket_room before insert or update on public.rooms
  for each row execute function eights_private.guard_bracket_room();

-- Classic scoring and ballot triggers read whole rooms. A bracket earns its credit at publication.
drop trigger completed_room_awards on public.rooms;
create trigger completed_room_awards after update on public.rooms for each row
  when (new.data->>'mode' is distinct from 'brackets') execute function eights_private.completed_room_awards();
drop trigger eights_sync_round_stats on public.rooms;
create trigger eights_sync_round_stats after update of data on public.rooms for each row
  when (new.data->>'mode' is distinct from 'brackets') execute function eights_private.sync_room_round_stats();
drop trigger guard_room_ballots on public.rooms;
create trigger guard_room_ballots before update on public.rooms for each row
  when (new.data->>'mode' is distinct from 'brackets') execute function eights_private.guard_room_ballots();
drop trigger stamp_round_results on public.rooms;
create trigger stamp_round_results before update of data on public.rooms for each row
  when (old.data->'rounds' is distinct from new.data->'rounds' and new.data->>'mode' is distinct from 'brackets')
  execute function eights_private.stamp_round_results();

-- Someone who left a bracket keeps their record but holds no seat.
create or replace function eights_private.human_player(game jsonb, actor text) returns boolean
language sql immutable set search_path = '' as $$
  select exists (select from jsonb_array_elements(game->'players') p
    where p->>'id' = actor and not coalesce((p->>'isBot')::boolean,false) and not coalesce((p->>'left')::boolean,false))
$$;

alter function public.eights_publish_game_combatants(text,text[]) set schema eights_private;
alter function eights_private.eights_publish_game_combatants(text,text[]) rename to classic_publish_combatants;
alter function public.eights_publish_game_arenas(text,text[]) set schema eights_private;
alter function eights_private.eights_publish_game_arenas(text,text[]) rename to classic_publish_arenas;
create function eights_private.refuse_bracket(p_room_id text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select from public.rooms where id = p_room_id and data->>'mode' = 'brackets') then
    raise exception 'A bracket publishes with its championship' using errcode = '42501';
  end if;
end;
$$;
create function public.eights_publish_game_combatants(p_room_id text, p_ids text[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform eights_private.refuse_bracket(p_room_id);
  perform eights_private.classic_publish_combatants(p_room_id, p_ids);
end;
$$;
create function public.eights_publish_game_arenas(p_room_id text, p_ids text[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform eights_private.refuse_bracket(p_room_id);
  perform eights_private.classic_publish_arenas(p_room_id, p_ids);
end;
$$;

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- The message is written for a player. DETAIL carries the code the client acts on.
create function eights_private.fail(p_code text, p_message text, p_hint jsonb default null) returns void
language plpgsql set search_path = '' as $$
begin
  raise exception using message = p_message, detail = p_code, hint = coalesce(p_hint::text, '');
end;
$$;

create function eights_private.now_ms() returns bigint
language sql volatile set search_path = '' as $$ select floor(extract(epoch from clock_timestamp()) * 1000)::bigint $$;

create function eights_private.bracket_player_name(p_room text, p_id text) returns text
language sql stable set search_path = '' as $$
  select p->>'name' from public.rooms r, jsonb_array_elements(r.data->'players') p where r.id = p_room and p->>'id' = p_id
$$;

-- Everyone who votes: players and bots who have not left.
create function eights_private.bracket_voters(p_room text) returns table (id text, is_bot boolean)
language sql stable set search_path = '' as $$
  select p->>'id', coalesce((p->>'isBot')::boolean, false) from public.rooms r, jsonb_array_elements(r.data->'players') p
  where r.id = p_room and not coalesce((p->>'left')::boolean, false)
$$;

create function eights_private.is_bot(p_room text, p_id text) returns boolean
language sql stable set search_path = '' as $$
  select exists (select from public.rooms r, jsonb_array_elements(r.data->'players') p
    where r.id = p_room and p->>'id' = p_id and coalesce((p->>'isBot')::boolean, false))
$$;

-- Compare what each round was played with against what feeds it now. A round whose entrants or
-- arena no longer match, or whose feeder is unsettled, is affected. Nothing stores that mark, so
-- a repair that ends with the same form advancing leaves later rounds exactly as they were.
create function eights_private.bracket_trace(p_room text)
returns table (number integer, round_id text, stage integer, slot integer, state text, want text[], want_arena text, reason text)
language plpgsql stable set search_path = '' as $$
declare
  rd eights_private.bracket_rounds%rowtype;
  field text[]; pool text[]; advancing jsonb := '{}';
begin
  select array_agg(entity_id order by position) filter (where kind = 'combatant'),
         array_agg(entity_id order by position) filter (where kind = 'arena')
    into field, pool from eights_private.bracket_slots where room_id = p_room and position is not null;
  for rd in select * from eights_private.bracket_rounds where room_id = p_room order by bracket_rounds.number loop
    number := rd.number; round_id := rd.id; stage := rd.stage; slot := rd.slot; reason := null;
    if rd.stage = 0 then want := array[field[2 * rd.slot + 1], field[2 * rd.slot + 2]];
    else want := array[advancing->>((rd.stage - 1) || ':' || (2 * rd.slot)), advancing->>((rd.stage - 1) || ':' || (2 * rd.slot + 1))];
    end if;
    want_arena := pool[rd.pool_position];
    if rd.status = 'waiting' then
      state := case when array_position(want, null) is null then 'ready' else 'waiting' end;
    elsif array_position(want, null) is not null or rd.entrants is distinct from want then
      state := 'affected'; reason := 'entrants';
    elsif rd.arena_id is distinct from want_arena then state := 'affected'; reason := 'arena';
    else state := rd.status;
    end if;
    if state = 'resolved' and rd.advance_id is not null then
      advancing := advancing || jsonb_build_object(rd.stage || ':' || rd.slot, rd.advance_id);
    end if;
    -- The evolved arena takes this place in the pool for every later draw.
    if rd.status <> 'waiting' and rd.arena_evolution is not null and rd.arena_id = want_arena then
      pool[rd.pool_position] := rd.arena_evolution->>'toId';
    end if;
    return next;
  end loop;
end;
$$;

-- The round the table is on: the first unsettled one, or the last result.
create function eights_private.bracket_current(p_room text) returns integer
language sql stable set search_path = '' as $$
  select coalesce(min(number) filter (where state in ('live','affected')), max(number) filter (where state = 'resolved'), 0)
  from eights_private.bracket_trace(p_room)
$$;

-- ── What may be shown ───────────────────────────────────────────────────────
-- p_private is for the host's review, the owner's own slots and publication.
create function eights_private.show_combatant(p_room text, p_id text, p_private boolean default false) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object('id', f.id, 'name', f.snapshot->'name', 'bio', f.snapshot->'bio',
      'portrait', (select to_jsonb(p) - 'submitted_by' - 'width' - 'height' from public.combatant_portraits p
        where p.combatant_id = f.id and p.removed_at is null order by p.submitted_at desc limit 1)))
    -- Lineage from before this bracket would mark an old favorite, so it waits for the credit.
    || case when p_private or f.is_credited or f.parents <> '{}' then
      jsonb_strip_nulls(jsonb_build_object('generation', f.snapshot->'generation', 'bornFrom', f.snapshot->'bornFrom')) else '{}' end
    || case when p_private or f.is_credited then jsonb_strip_nulls(jsonb_build_object(
      'ownerId', f.snapshot->'ownerId', 'ownerName', f.snapshot->'ownerName', 'isBot', f.snapshot->'isBot',
      'submittedBy', f.submitted_by, 'submittedByName', eights_private.bracket_player_name(p_room, f.submitted_by))) else '{}' end
  from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant' and f.id = p_id
$$;

create function eights_private.show_arena(p_room text, p_id text) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', f.id, 'name', f.snapshot->'name', 'description', f.snapshot->'description',
    'houseRules', f.snapshot->'houseRules', 'tags', coalesce(f.snapshot->'tags', '[]'))
  from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'arena' and f.id = p_id
$$;

-- One played version of a round in the shape Classic components already read. The same function
-- serves the live round, replaced versions and, with p_private, the final scoring.
create function eights_private.show_version(p_room text, v jsonb, p_private boolean default false) returns jsonb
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
    'combatants', coalesce(jsonb_agg(eights_private.show_combatant(p_room, id, p_private) order by n), '[]'),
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
    result := result || jsonb_build_object('winner', eights_private.show_combatant(p_room, o->>'winnerId', p_private));
    if o->>'toId' is not null then
      select * into formed from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and id = o->>'toId';
      result := result || jsonb_build_object('evolution', jsonb_build_object(
        'fromId', o->'winnerId', 'fromName', result#>'{winner,name}',
        'toId', formed.id, 'toName', formed.snapshot->'name', 'toBio', formed.snapshot->'bio')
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
        'primaryId', o->'primaryId', 'toId', formed.id, 'toName', formed.snapshot->'name', 'toBio', formed.snapshot->'bio',
        'mergeNote', o->'note')
        || case when p_private or formed.is_credited then others || jsonb_build_object(
          'primaryOwnerId', formed.snapshot->'ownerId', 'primaryOwnerName', formed.snapshot->'ownerName', 'authorId', o->'authorId',
          'authorName', eights_private.bracket_player_name(p_room, o->>'authorId')) else '{}' end);
    end if;
  end if;
  return result;
end;
$$;

create function eights_private.show_championship(p_room text) returns jsonb
language plpgsql stable set search_path = '' as $$
declare rd eights_private.bracket_rounds%rowtype; b eights_private.brackets%rowtype; champions text[]; runner_up text;
begin
  select * into b from eights_private.brackets where room_id = p_room;
  select * into rd from eights_private.bracket_rounds where room_id = p_room order by number desc limit 1;
  if rd.outcome->>'type' = 'draw' then champions := rd.entrants;
  else champions := array[rd.advance_id]; end if;
  if rd.outcome->>'type' = 'win' then
    select id into runner_up from unnest(rd.entrants) id where id <> rd.outcome->>'winnerId';
  end if;
  return jsonb_build_object(
    'champions', (select jsonb_agg(eights_private.show_combatant(p_room, id) order by n) from unnest(champions) with ordinality c(id, n)),
    'runnerUp', eights_private.show_combatant(p_room, runner_up),
    'awards', (select coalesce(jsonb_agg(jsonb_build_object('type', key, 'awardId', value->'awardId',
        'flagged', value->>'accepted' is distinct from eights_private.ballot_subject(p_room, key)) order by key), '[]')
      from jsonb_each(b.awards)),
    'publishedAt', case when b.ended_reason = 'published' then b.publication->'at' end);
end;
$$;

-- The whole public record, rebuilt from scratch.
create function eights_private.bracket_public(p_room text) returns jsonb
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

  for rd in select * from eights_private.bracket_rounds where room_id = p_room order by number loop
    select * into t from eights_private.bracket_trace(p_room) trace where trace.number = rd.number;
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
      item := eights_private.show_version(p_room, to_jsonb(rd)) || item
        || jsonb_build_object('winner', eights_private.show_version(p_room, to_jsonb(rd))->'winner');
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
  select coalesce(jsonb_agg(eights_private.show_combatant(p_room, id) order by n), '[]') into announced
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

-- Bring derived state up to date, then publish the new public copy. The revision it creates is
-- what tells every device to read again.
create function eights_private.bracket_commit(p_room text, p_structural boolean default true) returns void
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
  update eights_private.bracket_forms set is_secret = false where room_id = p_room and is_secret and is_shown and is_credited;

  perform set_config('eights.bracket_write', 'on', true);
  update public.rooms set data = eights_private.bracket_public(p_room), updated_at = now() where id = p_room returning revision into next_revision;
  perform set_config('eights.bracket_write', 'off', true);
  if p_structural then update eights_private.brackets set structural_revision = next_revision where room_id = p_room; end if;
end;
$$;

-- ── The caller's view ───────────────────────────────────────────────────────
create function eights_private.bracket_view(p_room text, p_actor text) returns jsonb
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
  if game ? 'draft' then
    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('slotId', s.id, 'kind', s.kind, 'number', s.n, 'status', s.status,
        'work', w.work, 'vetoNote', s.note, 'entry', case when s.status in ('submitted','approved') then
          case when s.kind = 'arena' then eights_private.show_arena(p_room, s.entity_id) else eights_private.show_combatant(p_room, s.entity_id, true) end end))
        order by s.kind desc, s.n), '[]') into mine
      from (select *, row_number() over (partition by kind order by ordinal) n from eights_private.bracket_slots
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

create function public.eights_bracket_view(p_room_id text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select eights_private.bracket_view(p_room_id, public.eights_current_actor())
$$;
revoke all on function public.eights_bracket_view(text), public.eights_publish_game_combatants(text,text[]),
  public.eights_publish_game_arenas(text,text[]) from public;
grant execute on function public.eights_bracket_view(text), public.eights_publish_game_combatants(text,text[]),
  public.eights_publish_game_arenas(text,text[]) to anon, authenticated;
