-- A combatant written for a bracket belongs in its maker's Stash from the moment it is submitted,
-- even if the bracket pauses or ends early. Arenas already appear there. The Stash skips
-- source = 'game' so Classic picks and evolved forms stay out, and these were saved that way.
-- 'bracket' records where it was made. Who may read it, and when it is published, do not change.
create function eights_private.stash_bracket_combatant() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.combatants set source = 'bracket' where id = new.id and source = 'game';
  return null;
end;
$$;
revoke all on function eights_private.stash_bracket_combatant() from public, anon, authenticated;
-- Evolutions and merges have parents. They stay part of the bracket's story.
create trigger stash_bracket_combatant after insert on eights_private.bracket_forms
  for each row when (new.kind = 'combatant' and new.is_created and new.parents = '{}')
  execute function eights_private.stash_bracket_combatant();

-- Changed: the Workshop can edit what it now lists. The bracket keeps its own copy of the words.
CREATE OR REPLACE FUNCTION public.eights_save_workshop_combatant(p_id text, p_name text, p_bio text, p_tags text[], p_group_ids text[], p_create boolean, p_status text DEFAULT 'stashed'::text, p_bio_history jsonb DEFAULT '[]'::jsonb) RETURNS void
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
      WHERE id = p_id AND owner_id = actor AND source IN ('created','bracket');
    IF NOT FOUND THEN RAISE EXCEPTION 'Combatant not available' USING ERRCODE = '42501'; END IF;
  END IF;
  DELETE FROM public.combatant_groups WHERE combatant_id = p_id;
  INSERT INTO public.combatant_groups (combatant_id,group_id,added_by)
    SELECT DISTINCT p_id,id,actor FROM unnest(p_group_ids) id;
END;
$$;

-- Bring back what earlier brackets left out, whatever state they are in.
update public.combatants c set source = 'bracket' from eights_private.bracket_forms f
  where f.kind = 'combatant' and f.id = c.id and f.is_created and f.parents = '{}' and c.source = 'game';

-- The fresh install left out this column from 20260428_arenas_bio_history. Without it every list
-- of a player's own arenas fails, in The Workshop and in the draft's Stash, and no edit saves.
alter table public.arenas add column if not exists bio_history jsonb not null default '[]';
