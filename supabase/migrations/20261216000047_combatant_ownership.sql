DROP POLICY "public insert combatants" ON public.combatants;
DROP POLICY "public update combatants" ON public.combatants;
CREATE POLICY "owners insert combatants" ON public.combatants FOR INSERT TO anon, authenticated
  WITH CHECK (owner_id = public.eights_current_actor());
CREATE POLICY "owners update combatants" ON public.combatants FOR UPDATE TO anon, authenticated
  USING (owner_id = public.eights_current_actor()) WITH CHECK (owner_id = public.eights_current_actor());

-- Personal edits cannot change ownership, game statistics, or curator fields.
REVOKE INSERT, UPDATE, DELETE ON public.combatants FROM PUBLIC, anon, authenticated;
GRANT INSERT (id,name,bio,tags,owner_id,owner_name,source,status,updated_at) ON public.combatants TO anon, authenticated;
GRANT UPDATE (name,bio,bio_history,tags,source,status,updated_at) ON public.combatants TO anon, authenticated;

-- This function already verifies the owner or Super Host and each group; it
-- needs to lock the combatant even when the caller is a trusted curator.
ALTER FUNCTION public.eights_replace_combatant_groups(text,text[]) SECURITY DEFINER;

CREATE FUNCTION public.eights_delete_stashed_combatant(p_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor();
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION 'Invalid session' USING ERRCODE = '42501'; END IF;
  PERFORM 1 FROM public.combatants WHERE id = p_id AND owner_id = actor AND status = 'stashed' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM public.combatant_groups WHERE combatant_id = p_id;
  DELETE FROM public.combatants WHERE id = p_id AND owner_id = actor AND status = 'stashed';
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_delete_stashed_combatant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_delete_stashed_combatant(text) TO anon, authenticated;
