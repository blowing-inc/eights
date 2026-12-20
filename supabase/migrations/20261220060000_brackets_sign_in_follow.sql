-- A creation a bracket sent back unseen belongs to its maker, not to one room. The guest's
-- session proves who made it, so signing in through any room, Classic or bracket, brings all
-- of them along. Admin link-guest and account merge already move every row the old identity owns.
create function eights_private.move_withheld(p_guest text, p_actor text) returns void
language sql security definer set search_path = '' as $$
  update public.combatants c set owner_id = p_actor, owner_name = i.username, updated_at = now()
    from eights_private.withheld_creations w, eights_private.identities i
    where i.id = p_actor and w.kind = 'combatant' and w.id = c.id and c.owner_id = p_guest and p_guest <> p_actor;
  update public.arenas a set owner_id = p_actor, owner_name = i.username, updated_at = now()
    from eights_private.withheld_creations w, eights_private.identities i
    where i.id = p_actor and w.kind = 'arena' and w.id = a.id and a.owner_id = p_guest and p_guest <> p_actor;
$$;
revoke all on function eights_private.move_withheld(text, text) from public, anon, authenticated;

create or replace function public.eights_link_room_identity(p_room_id text, p_guest_token text, p_expected_revision bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor text := public.eights_current_actor(); guest text := eights_private.session_identity(p_guest_token); room public.rooms%rowtype; account text; result jsonb;
begin
  select * into room from public.rooms where id = p_room_id for update;
  if not exists (select from eights_private.brackets where room_id = p_room_id) then
    -- The Classic link checks both sessions first; only then do the withheld creations move.
    result := eights_private.classic_link_room_identity(p_room_id, p_guest_token, p_expected_revision);
    perform eights_private.move_withheld(guest, actor);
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
  return eights_private.bracket_view(p_room_id, actor);
end;
$$;
