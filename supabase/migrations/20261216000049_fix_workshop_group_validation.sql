-- Save the personal creation and its group memberships as one operation.
CREATE OR REPLACE FUNCTION public.eights_save_workshop_combatant(
  p_id text, p_name text, p_bio text, p_tags text[], p_group_ids text[],
  p_create boolean, p_status text DEFAULT 'stashed', p_bio_history jsonb DEFAULT '[]'::jsonb
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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
      WHERE id = p_id AND owner_id = actor AND source = 'created';
    IF NOT FOUND THEN RAISE EXCEPTION 'Combatant not available' USING ERRCODE = '42501'; END IF;
  END IF;
  DELETE FROM public.combatant_groups WHERE combatant_id = p_id;
  INSERT INTO public.combatant_groups (combatant_id,group_id,added_by)
    SELECT DISTINCT p_id,id,actor FROM unnest(p_group_ids) id;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_save_workshop_combatant(text,text,text,text[],text[],boolean,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_save_workshop_combatant(text,text,text,text[],text[],boolean,text,jsonb) TO anon, authenticated;
