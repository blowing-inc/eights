-- Brackets: undo, corrections and the two ways to repair what a correction touches.
-- Nothing is ever deleted. A replaced version moves to the round's superseded list, its form stays
-- in its owner's Stash, and every later round is compared again with what feeds it now.

-- Fix the words everywhere this bracket uses them. Old favorites keep their own Workshop text.
create function eights_private.reword(p_room text, p_kind text, p_id text, p jsonb) returns void
language plpgsql set search_path = '' as $$
declare w jsonb := eights_private.clean_work(p); form record; born jsonb;
begin
  if trim(w->>'name') = '' then perform eights_private.fail('invalid', 'Give it a name first.'); end if;
  update eights_private.bracket_forms set snapshot = snapshot || jsonb_build_object('name', trim(w->>'name'))
      || case when p_kind = 'combatant' then case when p ? 'bio' then jsonb_build_object('bio', w->'bio') else '{}' end
      else case when p ? 'bio' then jsonb_build_object('description', w->'bio') else '{}' end
        || case when p ? 'houseRules' then jsonb_build_object('houseRules', nullif(w->>'houseRules', '')) else '{}' end end
    where room_id = p_room and kind = p_kind and id = p_id and is_shown;
  if not found then perform eights_private.fail('invalid', 'That entry is not in this bracket.'); end if;
  if p_kind = 'arena' then
    update public.arenas a set name = trim(w->>'name'), bio = case when p ? 'bio' then w->>'bio' else a.bio end,
        rules = case when p ? 'houseRules' then w->>'houseRules' else a.rules end, updated_at = now()
      from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'arena' and f.id = p_id and f.is_created and a.id = p_id and a.status = 'stashed';
    return;
  end if;
  update public.combatants c set name = trim(w->>'name'), bio = case when p ? 'bio' then w->>'bio' else c.bio end, updated_at = now()
    from eights_private.bracket_forms f where f.room_id = p_room and f.kind = 'combatant' and f.id = p_id and f.is_created and c.id = p_id and c.status = 'stashed';
  -- Origin stories made in this bracket quote the name.
  for form in select * from eights_private.bracket_forms where room_id = p_room and kind = 'combatant' and parents <> '{}' loop
    born := form.snapshot->'bornFrom';
    if born->>'opponentId' = p_id then born := born || jsonb_build_object('opponentName', trim(w->>'name')); end if;
    if form.parents[1] = p_id then born := born || jsonb_build_object('parentName', trim(w->>'name')); end if;
    if born ? 'parentIds' then
      born := born || jsonb_build_object('parentNames', (select jsonb_agg(case when id = p_id then to_jsonb(trim(w->>'name')) else born->'parentNames'->(n::integer - 1) end order by n)
        from jsonb_array_elements_text(born->'parentIds') with ordinality parent(id, n)));
    end if;
    if born is distinct from form.snapshot->'bornFrom' then
      update eights_private.bracket_forms set snapshot = jsonb_set(snapshot, '{bornFrom}', born) where room_id = p_room and kind = 'combatant' and id = form.id;
      update public.combatants set lineage = jsonb_set(lineage, '{bornFrom}', born), updated_at = now() where id = form.id and status = 'stashed';
    end if;
  end loop;
end;
$$;

-- Change one settled round. Returns true when only words changed.
create function eights_private.apply_change(p_room text, p_actor text, p_round text, change jsonb) returns boolean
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
    if jsonb_typeof(change->'arenaEvolution') = 'object' then perform eights_private.evolve_arena(p_room, p_round, change->'arenaEvolution', p_actor); end if;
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

create function eights_private.change_token(p_room text, p_round text, change jsonb) returns text
language sql stable set search_path = '' as $$
  select md5(structural_revision || ':' || coalesce(p_round, '') || ':' || coalesce(change::text, '')) from eights_private.brackets where room_id = p_room
$$;

-- Show what a correction would do by doing it and rolling it back. The preview can therefore
-- never disagree with the correction itself.
create function public.eights_bracket_preview(p_room_id text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor text := public.eights_current_actor(); result jsonb; target text := p_payload->>'roundId'; change jsonb := p_payload->'change';
  is_spelling boolean; before text[]; room public.rooms%rowtype;
begin
  select * into room from public.rooms where id = p_room_id for update;
  if actor is null or room.data->>'mode' is distinct from 'brackets' or room.data->>'host' is distinct from actor then
    perform eights_private.fail('not_allowed', 'Only the host can do that.');
  end if;
  if not exists (select from eights_private.brackets where room_id = p_room_id and phase in ('play','review')) then
    perform eights_private.fail('stale', 'The bracket has moved on.');
  end if;
  select coalesce(array_agg(round_id), '{}') into before from eights_private.bracket_trace(p_room_id) where state in ('live','resolved') and round_id <> target;
  result := jsonb_build_object('previewToken', eights_private.change_token(p_room_id, target, change));
  begin
    is_spelling := eights_private.apply_change(p_room_id, actor, target, change);
    result := result || (select jsonb_build_object('spelling', is_spelling,
        'affected', coalesce(jsonb_agg(jsonb_build_object('roundId', round_id, 'reason', reason) order by number) filter (where state = 'affected'), '[]'),
        'kept', coalesce(jsonb_agg(round_id order by number) filter (where state <> 'affected' and round_id = any (before)), '[]'))
      from eights_private.bracket_trace(p_room_id));
    result := result || jsonb_build_object('awards', (select coalesce(jsonb_agg(key order by key), '[]') from eights_private.brackets b, jsonb_each(b.awards)
      where b.room_id = p_room_id and value->>'accepted' is distinct from eights_private.ballot_subject(p_room_id, key)));
    raise exception using errcode = 'P0999';
  exception when sqlstate 'P0999' then null;
  end;
  return result;
end;
$$;
revoke all on function public.eights_bracket_preview(text,jsonb) from public;
grant execute on function public.eights_bracket_preview(text,jsonb) to anon, authenticated;

-- Take back the newest result and play that matchup again with a fresh vote.
create function eights_private.bracket_undo(p_room text) returns void
language plpgsql set search_path = '' as $$
declare open_round eights_private.bracket_rounds%rowtype; last_round eights_private.bracket_rounds%rowtype;
begin
  if exists (select from eights_private.bracket_trace(p_room) where state = 'affected') then
    perform eights_private.fail('invalid', 'Finish repairing the affected rounds first.');
  end if;
  select r.* into last_round from eights_private.bracket_rounds r where r.room_id = p_room and r.status = 'resolved' order by r.number desc limit 1;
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

create function eights_private.bracket_correct(p_room text, p_actor text, p_action text, p jsonb) returns void
language plpgsql set search_path = '' as $$
declare t record;
begin
  if p_action = 'undo_last' then perform eights_private.bracket_undo(p_room); return; end if;
  if p_action = 'apply_correction' then
    if p->>'previewToken' is distinct from eights_private.change_token(p_room, p->>'roundId', p->'change') then
      perform eights_private.fail('stale', 'The bracket just changed. Look at the consequences again.');
    end if;
    if coalesce(p->>'path', 'revise') not in ('revise','replay') then perform eights_private.fail('invalid', 'Choose how to repair the affected rounds.'); end if;
    perform eights_private.apply_change(p_room, p_actor, p->>'roundId', p->'change');
    update eights_private.brackets set repair_path = coalesce(p->>'path', 'revise') where room_id = p_room;
    return;
  end if;
  -- The host records an affected round without a new vote. No votes are invented for it.
  select * into t from eights_private.bracket_trace(p_room) where round_id = p->>'roundId';
  if t.state is distinct from 'affected' then perform eights_private.fail('stale_round', 'That round does not need a repair.'); end if;
  if array_position(t.want, null) is not null then perform eights_private.fail('invalid', 'Settle the earlier rounds first.'); end if;
  perform eights_private.archive_round(t.round_id);
  update eights_private.bracket_forms set is_shown = true where room_id = p_room and not is_shown
    and ((kind = 'combatant' and id = any (t.want)) or (kind = 'arena' and id = t.want_arena));
  update eights_private.bracket_rounds set entrants = t.want, arena_id = t.want_arena, arena_evolution = case when arena_id = t.want_arena then arena_evolution end,
    vote_number = vote_number + 1, started_at = eights_private.now_ms() where id = t.round_id;
  perform eights_private.record_result(p_room, t.round_id, p, p_actor, true, true);
end;
$$;
