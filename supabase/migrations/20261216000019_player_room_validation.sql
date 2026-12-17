-- Pure validation for ordinary player and spectator room changes. This is not
-- wired into save_room yet: join, delegated evolution, and host actions need
-- their own server-side paths before the legacy write endpoint can be closed.
CREATE FUNCTION eights_private.player_room_change_allowed(p_old jsonb, p_new jsonb, p_actor text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE is_player boolean;
DECLARE is_spectator boolean;
DECLARE old_round jsonb;
DECLARE new_round jsonb;
DECLARE old_chat jsonb;
DECLARE new_chat jsonb;
DECLARE round_index integer;
DECLARE i integer;
DECLARE roster_size integer;
BEGIN
  IF p_actor IS NULL OR p_old IS NULL OR p_new IS NULL OR p_old->>'phase' = 'ended' THEN RETURN false; END IF;
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_old->'players','[]'::jsonb)) p
    WHERE p->>'id' = p_actor AND COALESCE((p->>'isBot')::boolean,false) = false) INTO is_player;
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_old->'spectators','[]'::jsonb)) p
    WHERE p->>'id' = p_actor) INTO is_spectator;
  IF NOT is_player AND NOT is_spectator THEN RETURN false; END IF;
  IF (p_old - ARRAY['_revision','drafts','combatants','rounds','phase']) IS DISTINCT FROM
     (p_new - ARRAY['_revision','drafts','combatants','rounds','phase']) THEN RETURN false; END IF;

  IF (COALESCE(p_old->'drafts','{}'::jsonb) - p_actor) IS DISTINCT FROM (COALESCE(p_new->'drafts','{}'::jsonb) - p_actor)
     OR (COALESCE(p_old->'combatants','{}'::jsonb) - p_actor) IS DISTINCT FROM (COALESCE(p_new->'combatants','{}'::jsonb) - p_actor)
  THEN RETURN false; END IF;
  IF NOT is_player AND (p_old->'drafts' IS DISTINCT FROM p_new->'drafts' OR p_old->'combatants' IS DISTINCT FROM p_new->'combatants') THEN RETURN false; END IF;
  IF p_old->'drafts' IS DISTINCT FROM p_new->'drafts' AND p_old->>'phase' <> 'draft' THEN RETURN false; END IF;
  IF p_old->'combatants' IS DISTINCT FROM p_new->'combatants' THEN
    roster_size := COALESCE((p_old->'settings'->>'rosterSize')::integer, 8);
    IF p_old->>'phase' <> 'draft' OR
       jsonb_array_length(COALESCE(p_old->'combatants'->p_actor,'[]'::jsonb)) <> 0 OR
       jsonb_array_length(COALESCE(p_new->'combatants'->p_actor,'[]'::jsonb)) <> roster_size THEN RETURN false; END IF;
  END IF;
  IF is_player AND p_new->'combatants' ? p_actor AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_new->'combatants'->p_actor) c WHERE c->>'ownerId' IS DISTINCT FROM p_actor
  ) THEN RETURN false; END IF;

  IF p_old->>'phase' IS DISTINCT FROM p_new->>'phase' THEN
    IF is_player AND p_old->>'phase' = 'draft' AND p_new->>'phase' = 'battle' THEN
      roster_size := COALESCE((p_old->'settings'->>'rosterSize')::integer, 8);
      IF p_old->'combatants'->p_actor IS NOT DISTINCT FROM p_new->'combatants'->p_actor OR
         jsonb_array_length(COALESCE(p_old->'combatants'->p_actor,'[]'::jsonb)) >= roster_size THEN RETURN false; END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_old->'players','[]'::jsonb)) p
        WHERE COALESCE((p->>'isBot')::boolean,false) = false
          AND jsonb_array_length(COALESCE(p_new->'combatants'->(p->>'id'),'[]'::jsonb)) <> roster_size)
      THEN RETURN false; END IF;
    ELSIF is_player AND p_old->>'phase' IN ('vote','voting') AND p_new->>'phase' = 'battle'
      AND (COALESCE((p_old->'rounds'->((p_old->>'currentRound')::integer - 1))->'winner', 'null'::jsonb) <> 'null'::jsonb
        OR COALESCE((p_old->'rounds'->((p_old->>'currentRound')::integer - 1))->'draw', 'false'::jsonb) NOT IN ('null'::jsonb, 'false'::jsonb)) THEN
      NULL;
    ELSE RETURN false;
    END IF;
  END IF;

  IF jsonb_array_length(COALESCE(p_old->'rounds','[]'::jsonb)) <> jsonb_array_length(COALESCE(p_new->'rounds','[]'::jsonb)) THEN RETURN false; END IF;
  round_index := COALESCE((p_old->>'currentRound')::integer, 0) - 1;
  FOR i IN 0..jsonb_array_length(COALESCE(p_old->'rounds','[]'::jsonb)) - 1 LOOP
    old_round := p_old->'rounds'->i; new_round := p_new->'rounds'->i;
    IF i <> round_index THEN
      IF old_round IS DISTINCT FROM new_round THEN RETURN false; END IF;
      CONTINUE;
    END IF;
    IF old_round IS DISTINCT FROM new_round AND p_old->>'phase' NOT IN ('vote','voting') THEN RETURN false; END IF;
    IF (old_round - ARRAY['picks','playerReactions','chat']) IS DISTINCT FROM (new_round - ARRAY['picks','playerReactions','chat']) THEN RETURN false; END IF;
    IF (COALESCE(old_round->'picks','{}'::jsonb) - p_actor) IS DISTINCT FROM (COALESCE(new_round->'picks','{}'::jsonb) - p_actor)
       OR (COALESCE(old_round->'playerReactions','{}'::jsonb) - p_actor) IS DISTINCT FROM (COALESCE(new_round->'playerReactions','{}'::jsonb) - p_actor)
    THEN RETURN false; END IF;
    IF NOT is_player AND old_round->'picks' IS DISTINCT FROM new_round->'picks' THEN RETURN false; END IF;
    old_chat := COALESCE(old_round->'chat','[]'::jsonb); new_chat := COALESCE(new_round->'chat','[]'::jsonb);
    IF old_chat IS DISTINCT FROM new_chat AND (NOT is_player OR jsonb_array_length(new_chat) <> jsonb_array_length(old_chat) + 1
      OR new_chat - (jsonb_array_length(new_chat) - 1) IS DISTINCT FROM old_chat
      OR new_chat->(jsonb_array_length(new_chat) - 1)->>'playerId' IS DISTINCT FROM p_actor) THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value OR datatype_mismatch THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION eights_private.player_room_change_allowed(jsonb, jsonb, text) FROM PUBLIC, anon, authenticated;
