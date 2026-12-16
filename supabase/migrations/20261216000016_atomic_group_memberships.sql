CREATE FUNCTION public.eights_replace_group_combatants(p_group_id text, p_combatant_ids text[])
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE actor_id text := public.eights_current_actor();
BEGIN
  IF actor_id IS NULL OR p_combatant_ids IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.groups WHERE id = p_group_id AND
      (owner_id = actor_id OR (status = 'published' AND public.eights_is_super_host()))
  ) THEN RAISE EXCEPTION 'Group is not available' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_combatant_ids) x WHERE x IS NULL OR NOT EXISTS (SELECT 1 FROM public.combatants WHERE id = x)) THEN
    RAISE EXCEPTION 'Combatant not found' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.groups WHERE id = p_group_id FOR UPDATE;
  DELETE FROM public.combatant_groups WHERE group_id = p_group_id;
  INSERT INTO public.combatant_groups (combatant_id, group_id, added_by)
    SELECT DISTINCT item, p_group_id, actor_id FROM unnest(p_combatant_ids) item;
END;
$$;

CREATE FUNCTION public.eights_replace_combatant_groups(p_combatant_id text, p_group_ids text[])
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE actor_id text := public.eights_current_actor();
BEGIN
  IF actor_id IS NULL OR p_group_ids IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.combatants WHERE id = p_combatant_id AND (owner_id = actor_id OR public.eights_is_super_host())
  ) THEN RAISE EXCEPTION 'Combatant is not available' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_group_ids) x WHERE x IS NULL OR NOT EXISTS (SELECT 1 FROM public.groups WHERE id = x AND (status = 'published' OR owner_id = actor_id OR public.eights_is_super_host()))) THEN
    RAISE EXCEPTION 'Group not found' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.combatants WHERE id = p_combatant_id FOR UPDATE;
  DELETE FROM public.combatant_groups WHERE combatant_id = p_combatant_id;
  INSERT INTO public.combatant_groups (combatant_id, group_id, added_by)
    SELECT DISTINCT p_combatant_id, item, actor_id FROM unnest(p_group_ids) item;
END;
$$;

REVOKE ALL ON FUNCTION public.eights_replace_group_combatants(text, text[]), public.eights_replace_combatant_groups(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_replace_group_combatants(text, text[]), public.eights_replace_combatant_groups(text, text[]) TO anon, authenticated;
