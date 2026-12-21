-- An original can change in The Workshop, on its page or from a live bracket. Each save names the
-- version it started from, so none can replace newer words or their history unseen.
alter table public.combatants add column text_version integer not null default 0;

create function eights_private.count_text_version() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.text_version := old.text_version + 1;
  return new;
end;
$$;
create trigger count_text_version before update on public.combatants for each row
  when ((old.name, old.bio, old.bio_history) is distinct from (new.name, new.bio, new.bio_history)) execute function eights_private.count_text_version();

-- Changed: an edit names the version it started from. One that names none is refused too.
drop function public.eights_save_workshop_combatant(text, text, text, text[], text[], boolean, text, jsonb);
create function public.eights_save_workshop_combatant(p_id text, p_name text, p_bio text, p_tags text[], p_group_ids text[], p_create boolean, p_status text DEFAULT 'stashed'::text, p_bio_history jsonb DEFAULT '[]'::jsonb, p_expected_version integer DEFAULT NULL) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor text := public.eights_current_actor(); actor_name text;
BEGIN
  SELECT username INTO actor_name FROM eights_private.identities WHERE id = actor;
  IF actor IS NULL OR actor_name IS NULL OR COALESCE(trim(p_id),'') = '' OR COALESCE(trim(p_name),'') = '' OR
     p_tags IS NULL OR p_group_ids IS NULL OR p_create IS NULL OR p_status NOT IN ('stashed','published') OR
     jsonb_typeof(p_bio_history) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid workshop combatant' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_group_ids) AS requested(group_id) WHERE requested.group_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.groups WHERE groups.id = requested.group_id AND (status = 'published' OR owner_id = actor OR public.eights_is_super_host())
  )) THEN RAISE EXCEPTION 'Group not found' USING ERRCODE = '22023'; END IF;
  IF p_create THEN
    INSERT INTO public.combatants (id,name,bio,tags,owner_id,owner_name,source,status,updated_at)
      VALUES (p_id,p_name,COALESCE(p_bio,''),p_tags,actor,actor_name,'created',p_status,now());
  ELSE
    UPDATE public.combatants SET name = p_name, bio = COALESCE(p_bio,''), tags = p_tags,
      bio_history = p_bio_history, updated_at = now()
      WHERE id = p_id AND owner_id = actor AND source IN ('created','bracket') AND text_version = p_expected_version;
    IF NOT FOUND AND EXISTS (SELECT 1 FROM public.combatants WHERE id = p_id AND owner_id = actor AND source IN ('created','bracket')) THEN
      RAISE EXCEPTION 'This combatant changed since you opened it.' USING DETAIL = 'stale';
    END IF;
    IF NOT FOUND THEN RAISE EXCEPTION 'Combatant not available' USING ERRCODE = '42501'; END IF;
  END IF;
  DELETE FROM public.combatant_groups WHERE combatant_id = p_id;
  INSERT INTO public.combatant_groups (combatant_id,group_id,added_by)
    SELECT DISTINCT p_id,id,actor FROM unnest(p_group_ids) id;
END;
$$;
revoke all on function public.eights_save_workshop_combatant(text, text, text, text[], text[], boolean, text, jsonb, integer) from public, anon, authenticated, service_role;
grant execute on function public.eights_save_workshop_combatant(text, text, text, text[], text[], boolean, text, jsonb, integer) to anon, authenticated;

-- Changed: checks the original's own version, and asks before a published one changes.
create or replace function eights_private.bracket_edit_bio(p_room text, p_actor text, p_is_host boolean, p jsonb) returns void
language plpgsql set search_path = '' as $$
declare rd eights_private.bracket_rounds%rowtype; f eights_private.bracket_forms%rowtype; was text; now_says text; original public.combatants%rowtype;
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
  -- The original has a life outside this bracket, so its version is checked on its own. The lock
  -- holds off a save from The Workshop until this one is done.
  select * into original from public.combatants where id = f.id and owner_id = p_actor for update;
  if original.text_version::text is distinct from p->>'originalVersion' then
    perform eights_private.fail('stale', 'Your original changed while you were writing. Copy your words, then open it again.');
  end if;
  if original.status = 'published' and p->'confirmed' is distinct from 'true' then
    perform eights_private.fail('published', 'This combatant is published, so your edit will be public. Save again to confirm.');
  end if;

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
    where c.id = original.id and c.bio <> now_says;
end;
$$;

-- Changed: a correction reaches the original only while it still has the words being corrected.
create or replace function eights_private.fix_bio(p_room text, p_id text, p_told text, p_new text) returns void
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
    where f.room_id = p_room and f.kind = 'combatant' and f.id = p_id and f.is_created and c.id = p_id and c.status = 'stashed'
      and c.bio = was;
end;
$$;

-- Changed: the same rule for a form recorded again.
create or replace function eights_private.make_form(p_room text, rd eights_private.bracket_rounds, p_parents text[], p_name text, p_bio text, p_actor text) returns text
language plpgsql set search_path = '' as $$
declare
  first eights_private.bracket_forms%rowtype; row_lineage jsonb; born jsonb; code text; new_id text; generation integer; anonymous boolean;
  names jsonb; lineage jsonb; opponent eights_private.bracket_forms%rowtype; is_merge boolean := cardinality(p_parents) > 1; game jsonb; said text;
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
    select f.snapshot->>'bio' into said from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant' and f.id = new_id;
    update eights_private.bracket_forms set snapshot = snapshot || jsonb_build_object('name', trim(p_name), 'bio', p_bio, 'bornFrom', born)
      where room_id = p_room and kind = 'combatant' and id = new_id;
    update public.combatants c set name = trim(p_name), bio = case when c.bio = said then p_bio else c.bio end,
      lineage = jsonb_set(c.lineage, '{bornFrom}', born), updated_at = now() where c.id = new_id;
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

-- Changed: you.bios carries the original's version, status and bio for its owner.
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
  -- Whose bio this person may change now, and whether that reaches the original or only this bracket. Only
  -- its owner is told what the original says now, which may differ from the bracket.
  if seated and b.phase = 'play' and rd.status = 'live' then
    you := you || jsonb_build_object('bios', (select coalesce(jsonb_object_agg(f.id, case when c.id is null then jsonb_build_object('reach', 'bracket') else
        jsonb_build_object('reach', 'original', 'version', c.text_version, 'isPublished', c.status = 'published', 'bio', c.bio) end), '{}')
      from eights_private.bracket_forms f left join public.combatants c on c.id = f.id and c.owner_id = p_actor
      where f.room_id = p_room and f.kind = 'combatant' and f.id = any (rd.entrants) and (is_host or f.snapshot->>'ownerId' = p_actor)));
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

revoke all on all functions in schema eights_private from public, anon, authenticated;
grant execute on function eights_private.hidden_ids(text) to anon, authenticated;
