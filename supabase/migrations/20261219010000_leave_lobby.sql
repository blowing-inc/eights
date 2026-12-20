-- Lock the same row as Start game so leaving cannot change a draft roster.
create function public.eights_leave_lobby(p_room_id text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  actor text := public.eights_current_actor();
  game jsonb;
  remaining jsonb;
begin
  select data into game from public.rooms where id = p_room_id for update;
  if game->>'phase' is distinct from 'lobby' then
    raise exception 'This room is no longer in the lobby.' using errcode = '40001';
  end if;
  if actor is null or game->>'host' = actor or not exists (
    select from jsonb_array_elements(game->'players') p
    where p->>'id' = actor and not coalesce((p->>'isBot')::boolean, false)
  ) then
    raise exception 'Only a non-host player can leave this lobby.' using errcode = '42501';
  end if;

  select jsonb_agg(p order by n) into remaining
  from jsonb_array_elements(game->'players') with ordinality as seats(p, n)
  where p->>'id' is distinct from actor;
  update public.rooms
  set data = jsonb_set(game, '{players}', remaining)
             #- array['combatants', actor] #- array['drafts', actor],
      updated_at = now()
  where id = p_room_id;

  delete from eights_private.host_assists where room_id = p_room_id and identity_id = actor;
  update public.room_invitations set status = 'declined'
  where room_id = p_room_id and invitee_id = actor and status = 'pending';
end;
$$;

revoke all on function public.eights_leave_lobby(text) from public;
grant execute on function public.eights_leave_lobby(text) to anon, authenticated;
