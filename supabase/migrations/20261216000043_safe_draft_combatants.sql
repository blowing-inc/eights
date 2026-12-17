-- Drafting a published combatant must not transfer or edit its global record.
CREATE FUNCTION public.eights_upsert_own_draft_combatant(p_id text, p_name text, p_bio text, p_owner_id text, p_owner_name text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := public.eights_current_actor(); changed text;
BEGIN
  IF actor IS NULL OR actor IS DISTINCT FROM p_owner_id OR COALESCE(p_id,'') = '' OR COALESCE(trim(p_name),'') = '' THEN
    RAISE EXCEPTION 'Only the owner can save this combatant' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.combatants (id,name,bio,owner_id,owner_name,updated_at)
    VALUES (p_id,p_name,COALESCE(p_bio,''),actor,COALESCE(p_owner_name,''),now())
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, bio = EXCLUDED.bio,
      owner_name = EXCLUDED.owner_name, updated_at = now()
    WHERE public.combatants.owner_id = actor RETURNING id INTO changed;
  RETURN changed IS NOT NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_upsert_own_draft_combatant(text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_upsert_own_draft_combatant(text,text,text,text,text) TO anon, authenticated;
