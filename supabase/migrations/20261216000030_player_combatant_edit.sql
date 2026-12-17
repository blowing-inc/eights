-- Allow an owner to edit only one of their combatants' name/bio, and the
-- matching round displays, without granting access to other players' records.
CREATE FUNCTION eights_private.player_combatant_edit_allowed(p_old jsonb, p_new jsonb, p_actor text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE pid text; i integer; j integer; changed integer := 0; fighter_id text; new_name text; new_bio text;
DECLARE before_list jsonb; after_list jsonb; before_item jsonb; after_item jsonb;
DECLARE before_round jsonb; after_round jsonb; before_winner jsonb; after_winner jsonb;
BEGIN
  IF p_actor IS NULL OR p_old->>'phase' = 'ended' OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(p_old->'players','[]'::jsonb)) p WHERE p->>'id' = p_actor AND COALESCE((p->>'isBot')::boolean,false) = false
  ) THEN RETURN false; END IF;
  IF (p_old - ARRAY['_revision','combatants','rounds']) IS DISTINCT FROM (p_new - ARRAY['_revision','combatants','rounds']) OR
     (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(p_old->'combatants') key) IS DISTINCT FROM
     (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(p_new->'combatants') key) THEN RETURN false; END IF;
  FOR pid IN SELECT jsonb_object_keys(p_old->'combatants') LOOP
    before_list := p_old->'combatants'->pid; after_list := p_new->'combatants'->pid;
    IF pid <> p_actor THEN IF before_list IS DISTINCT FROM after_list THEN RETURN false; END IF; CONTINUE; END IF;
    IF jsonb_array_length(before_list) <> jsonb_array_length(after_list) THEN RETURN false; END IF;
    FOR i IN 0..jsonb_array_length(before_list) - 1 LOOP
      before_item := before_list->i; after_item := after_list->i;
      IF before_item IS NOT DISTINCT FROM after_item THEN CONTINUE; END IF;
      changed := changed + 1;
      IF changed > 1 OR before_item->>'ownerId' IS DISTINCT FROM p_actor OR
         (before_item - ARRAY['name','bio']) IS DISTINCT FROM (after_item - ARRAY['name','bio']) OR
         jsonb_typeof(after_item->'name') IS DISTINCT FROM 'string' OR COALESCE(trim(after_item->>'name'),'') = '' OR
         jsonb_typeof(after_item->'bio') IS DISTINCT FROM 'string' THEN RETURN false; END IF;
      fighter_id := before_item->>'id'; new_name := after_item->>'name'; new_bio := after_item->>'bio';
    END LOOP;
  END LOOP;
  IF changed <> 1 OR fighter_id IS NULL OR jsonb_array_length(COALESCE(p_old->'rounds','[]'::jsonb)) <> jsonb_array_length(COALESCE(p_new->'rounds','[]'::jsonb)) THEN RETURN false; END IF;
  FOR i IN 0..jsonb_array_length(COALESCE(p_old->'rounds','[]'::jsonb)) - 1 LOOP
    before_round := p_old->'rounds'->i; after_round := p_new->'rounds'->i;
    IF before_round IS NOT DISTINCT FROM after_round THEN CONTINUE; END IF;
    IF (before_round - ARRAY['combatants','winner']) IS DISTINCT FROM (after_round - ARRAY['combatants','winner']) THEN RETURN false; END IF;
    before_list := COALESCE(before_round->'combatants','[]'::jsonb); after_list := COALESCE(after_round->'combatants','[]'::jsonb);
    IF jsonb_array_length(before_list) <> jsonb_array_length(after_list) THEN RETURN false; END IF;
    FOR j IN 0..jsonb_array_length(before_list) - 1 LOOP
      before_item := before_list->j; after_item := after_list->j;
      IF before_item IS NOT DISTINCT FROM after_item THEN CONTINUE; END IF;
      IF before_item->>'id' IS DISTINCT FROM fighter_id OR before_item->>'ownerId' IS DISTINCT FROM p_actor OR
         after_item IS DISTINCT FROM (before_item || jsonb_build_object('name',new_name,'bio',new_bio)) THEN RETURN false; END IF;
    END LOOP;
    before_winner := before_round->'winner'; after_winner := after_round->'winner';
    IF before_winner IS DISTINCT FROM after_winner AND
       (before_winner->>'id' IS DISTINCT FROM fighter_id OR before_winner->>'ownerId' IS DISTINCT FROM p_actor OR
        after_winner IS DISTINCT FROM (before_winner || jsonb_build_object('name',new_name))) THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value OR datatype_mismatch THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION eights_private.player_combatant_edit_allowed(jsonb,jsonb,text) FROM PUBLIC, anon, authenticated;
