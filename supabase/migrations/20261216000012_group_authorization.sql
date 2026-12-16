CREATE FUNCTION public.eights_is_super_host()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT EXISTS (SELECT 1 FROM public.users WHERE id = public.eights_current_actor() AND is_super_host) $$;
REVOKE ALL ON FUNCTION public.eights_is_super_host() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_is_super_host() TO anon, authenticated;

DROP POLICY "public insert groups" ON public.groups;
DROP POLICY "public update groups" ON public.groups;
CREATE POLICY "owners insert groups" ON public.groups FOR INSERT TO anon, authenticated
  WITH CHECK (owner_id = public.eights_current_actor());
CREATE POLICY "owners and curators update groups" ON public.groups FOR UPDATE TO anon, authenticated
  USING (owner_id = public.eights_current_actor() OR (status = 'published' AND public.eights_is_super_host()))
  WITH CHECK (owner_id = public.eights_current_actor() OR (status = 'published' AND public.eights_is_super_host()));
CREATE POLICY "owners delete stashed groups" ON public.groups FOR DELETE TO anon, authenticated
  USING (owner_id = public.eights_current_actor() AND status = 'stashed');
GRANT DELETE ON public.groups TO anon, authenticated;

-- Curators may change tags on others' published groups, but not ownership,
-- names, descriptions, or status. Service-role admin operations remain possible.
CREATE FUNCTION public.check_group_update() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
      RAISE EXCEPTION 'Group ownership cannot be changed' USING ERRCODE = '42501';
    END IF;
    IF OLD.owner_id IS DISTINCT FROM public.eights_current_actor() AND
       (to_jsonb(NEW) - ARRAY['tags', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['tags', 'updated_at']) THEN
      RAISE EXCEPTION 'Curators may only change tags' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER groups_check_update BEFORE UPDATE ON public.groups FOR EACH ROW EXECUTE FUNCTION public.check_group_update();

DROP POLICY "public insert combatant_groups" ON public.combatant_groups;
DROP POLICY "public update combatant_groups" ON public.combatant_groups;
DROP POLICY "public delete combatant_groups" ON public.combatant_groups;
CREATE FUNCTION public.eights_can_edit_membership(p_group_id text, p_combatant_id text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT public.eights_current_actor() IS NOT NULL AND (
    public.eights_is_super_host() OR
    EXISTS (SELECT 1 FROM public.groups WHERE id = p_group_id AND owner_id = public.eights_current_actor()) OR
    EXISTS (SELECT 1 FROM public.combatants WHERE id = p_combatant_id AND owner_id = public.eights_current_actor())
  )
$$;
REVOKE ALL ON FUNCTION public.eights_can_edit_membership(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_can_edit_membership(text, text) TO anon, authenticated;
CREATE POLICY "owners insert memberships" ON public.combatant_groups FOR INSERT TO anon, authenticated
  WITH CHECK (added_by = public.eights_current_actor() AND public.eights_can_edit_membership(group_id, combatant_id));
CREATE POLICY "owners update memberships" ON public.combatant_groups FOR UPDATE TO anon, authenticated
  USING (public.eights_can_edit_membership(group_id, combatant_id))
  WITH CHECK (added_by = public.eights_current_actor() AND public.eights_can_edit_membership(group_id, combatant_id));
CREATE POLICY "owners delete memberships" ON public.combatant_groups FOR DELETE TO anon, authenticated
  USING (public.eights_can_edit_membership(group_id, combatant_id));

CREATE FUNCTION eights_private.merge_tags_raw(old_tag text, new_tag text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE changed integer := 0; n integer;
BEGIN
  IF old_tag IS NULL OR new_tag IS NULL OR trim(old_tag) = '' OR trim(new_tag) = '' OR old_tag = new_tag THEN
    RAISE EXCEPTION 'Invalid tags' USING ERRCODE = '22023';
  END IF;
  UPDATE public.combatants SET tags = CASE WHEN new_tag = ANY(tags) THEN array_remove(tags, old_tag) ELSE array_append(array_remove(tags, old_tag), new_tag) END WHERE old_tag = ANY(tags);
  GET DIAGNOSTICS n = ROW_COUNT; changed := changed + n;
  UPDATE public.arenas SET tags = CASE WHEN new_tag = ANY(tags) THEN array_remove(tags, old_tag) ELSE array_append(array_remove(tags, old_tag), new_tag) END WHERE old_tag = ANY(tags);
  GET DIAGNOSTICS n = ROW_COUNT; changed := changed + n;
  UPDATE public.groups SET tags = CASE WHEN new_tag = ANY(tags) THEN array_remove(tags, old_tag) ELSE array_append(array_remove(tags, old_tag), new_tag) END WHERE old_tag = ANY(tags);
  GET DIAGNOSTICS n = ROW_COUNT; changed := changed + n;
  RETURN changed;
END;
$$;
REVOKE ALL ON FUNCTION eights_private.merge_tags_raw(text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.merge_tags(old_tag text, new_tag text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.eights_is_super_host() THEN
    RAISE EXCEPTION 'Super Host access required' USING ERRCODE = '42501';
  END IF;
  RETURN eights_private.merge_tags_raw(old_tag, new_tag);
END;
$$;

CREATE FUNCTION public.eights_admin_merge_tags(p_old text, p_new text)
RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT eights_private.merge_tags_raw(p_old, p_new) $$;
REVOKE ALL ON FUNCTION public.eights_admin_merge_tags(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_admin_merge_tags(text, text) TO service_role;
