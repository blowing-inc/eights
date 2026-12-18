-- Short, renewable holds contain no draft text. Serialize editor registration
-- with the reveal so a stale host screen cannot jump past an active writer.
create table eights_private.round_writers (
  room_id text references public.rooms(id) on delete cascade,
  round_id text not null,
  actor text not null,
  editor uuid not null,
  expires_at timestamptz not null,
  primary key (room_id, round_id, actor, editor)
);

create function public.eights_round_writers(p_room text, p_round text, p_editor uuid default null, p_fighter text default null)
returns text[] language plpgsql security definer set search_path = '' as $$
declare
  game jsonb;
  rd jsonb;
  me text := public.eights_current_actor();
begin
  if p_editor is null then
    select data into game from public.rooms where id = p_room;
  else
    select data into game from public.rooms where id = p_room for update;
  end if;
  if not eights_private.human_player(game, me) then raise exception 'Player required'; end if;
  rd := game->'rounds'->-1;
  if p_editor is not null then
    delete from eights_private.round_writers where room_id = p_room and
      (expires_at <= now() or (actor = me and editor = p_editor));
    if p_fighter is not null then
      if game->>'phase' not in ('vote','voting','battle') or rd->>'id' is distinct from p_round or
        not exists (select from jsonb_array_elements(rd->'combatants') c where c->>'id' = p_fighter
          and (me = game->>'host' or me = c->>'ownerId')) then
        raise exception 'This fighter is no longer editable';
      end if;
      insert into eights_private.round_writers values (p_room,p_round,me,p_editor,now()+interval '30 seconds');
    end if;
  end if;
  return array(select distinct actor from eights_private.round_writers
    where room_id = p_room and round_id = p_round and expires_at > now() order by actor);
end;
$$;

create function eights_private.guard_reveal() returns trigger
language plpgsql security definer set search_path = '' as $$
declare rd jsonb := old.data->'rounds'->-1;
begin
  if old.data->>'phase' = 'battle' and new.data->>'phase' in ('vote','voting')
     and jsonb_array_length(new.data->'rounds') > jsonb_array_length(old.data->'rounds') then
    if rd->>'mergePending' is not null or rd->>'evolutionPending' is not null then
      raise exception 'Finish or skip the pending result first';
    end if;
    if exists (select from eights_private.round_writers where room_id = old.id
      and round_id = rd->>'id' and expires_at > now()) then
      raise exception 'A player is still editing';
    end if;
    delete from eights_private.round_writers where room_id = old.id;
  end if;
  return new;
end;
$$;
create trigger guard_round_reveal before update of data on public.rooms
for each row execute function eights_private.guard_reveal();

-- Only the host may explicitly override the wait. Any failed save rolls back
-- the release, including a concurrent transfer or a stale room revision.
create function public.eights_override_reveal(p_id text, p_data jsonb, p_expected_revision bigint)
returns bigint language plpgsql security definer set search_path = '' as $$
declare game jsonb;
begin
  select data into game from public.rooms where id = p_id for update;
  if public.eights_current_actor() is null or game->>'host' is distinct from public.eights_current_actor()
     or game->>'phase' is distinct from 'battle' or p_data->>'phase' is distinct from 'voting'
     or (p_data->>'currentRound')::int is distinct from (game->>'currentRound')::int + 1 then
    raise exception 'Game host required to override a reveal';
  end if;
  delete from eights_private.round_writers where room_id = p_id;
  return public.eights_save_room_authorized(p_id,p_data,p_expected_revision);
end;
$$;
revoke all on function eights_private.guard_reveal() from public;
revoke all on function public.eights_round_writers(text,text,uuid,text), public.eights_override_reveal(text,jsonb,bigint) from public;
grant execute on function public.eights_round_writers(text,text,uuid,text), public.eights_override_reveal(text,jsonb,bigint) to anon, authenticated;
