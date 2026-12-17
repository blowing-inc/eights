-- Pure checks for adding exactly the requesting identity to a lobby or as a
-- spectator. Activation waits for the remaining privileged action paths.
CREATE FUNCTION eights_private.room_join_allowed(p_old jsonb, p_new jsonb, p_actor text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE old_players jsonb := COALESCE(p_old->'players','[]'::jsonb);
DECLARE new_players jsonb := COALESCE(p_new->'players','[]'::jsonb);
DECLARE old_spectators jsonb := COALESCE(p_old->'spectators','[]'::jsonb);
DECLARE new_spectators jsonb := COALESCE(p_new->'spectators','[]'::jsonb);
DECLARE new_entry jsonb;
BEGIN
  IF p_actor IS NULL OR p_old IS NULL OR p_new IS NULL OR p_old->>'phase' = 'ended' OR
     EXISTS (SELECT 1 FROM jsonb_array_elements(old_players) p WHERE p->>'id' = p_actor) OR
     EXISTS (SELECT 1 FROM jsonb_array_elements(old_spectators) p WHERE p->>'id' = p_actor)
  THEN RETURN false; END IF;
  IF (p_old - ARRAY['_revision','players','spectators']) IS DISTINCT FROM (p_new - ARRAY['_revision','players','spectators']) THEN RETURN false; END IF;

  IF p_old->>'phase' = 'lobby' AND old_spectators = new_spectators AND jsonb_array_length(new_players) = jsonb_array_length(old_players) + 1 THEN
    new_entry := new_players->(jsonb_array_length(new_players) - 1);
    RETURN new_entry->>'id' = p_actor AND COALESCE((new_entry->>'isBot')::boolean,false) = false
      AND new_players - (jsonb_array_length(new_players) - 1) = old_players;
  END IF;
  IF COALESCE((p_old->'settings'->>'spectatorsAllowed')::boolean,true) AND old_players = new_players
     AND jsonb_array_length(new_spectators) = jsonb_array_length(old_spectators) + 1 THEN
    new_entry := new_spectators->(jsonb_array_length(new_spectators) - 1);
    RETURN new_entry->>'id' = p_actor AND new_spectators - (jsonb_array_length(new_spectators) - 1) = old_spectators;
  END IF;
  RETURN false;
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value OR datatype_mismatch THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION eights_private.room_join_allowed(jsonb, jsonb, text) FROM PUBLIC, anon, authenticated;
