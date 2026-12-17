-- Super Hosts can curate published combatants without general owner access.
CREATE FUNCTION public.eights_superhost_combatant_action(p_id text, p_action text, p_tags text[] DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor(); actor_name text;
BEGIN
  IF NOT public.eights_is_super_host() OR actor IS NULL THEN
    RAISE EXCEPTION 'Super Host required' USING ERRCODE = '42501';
  END IF;
  SELECT username INTO actor_name FROM public.users WHERE id = actor;
  IF p_action = 'tags' AND p_tags IS NOT NULL THEN
    UPDATE public.combatants SET tags = p_tags, updated_at = now() WHERE id = p_id AND status = 'published';
  ELSIF p_action = 'induct' THEN
    UPDATE public.combatants SET hall_of_fame = true, inducted_at = now(), inducted_by = actor_name,
      induction_note = COALESCE(p_note,''), removed_at = NULL, removed_by = NULL, updated_at = now()
      WHERE id = p_id AND status = 'published';
  ELSIF p_action = 'remove' THEN
    UPDATE public.combatants SET hall_of_fame = false, removed_at = now(), removed_by = actor_name, updated_at = now()
      WHERE id = p_id AND status = 'published';
  ELSIF p_action = 'note' THEN
    UPDATE public.combatants SET induction_note = COALESCE(p_note,''), updated_at = now()
      WHERE id = p_id AND status = 'published';
  ELSE RAISE EXCEPTION 'Invalid curation action' USING ERRCODE = '22023';
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Published combatant not found' USING ERRCODE = '22023'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_superhost_combatant_action(text,text,text[],text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_superhost_combatant_action(text,text,text[],text) TO anon, authenticated;
