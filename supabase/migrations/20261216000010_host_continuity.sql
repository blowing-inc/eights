-- Server timestamps, not browser clocks, determine temporary host assistance.
CREATE TABLE eights_private.room_presence (
  room_id text NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
  identity_id text NOT NULL REFERENCES eights_private.identities(id) ON DELETE CASCADE,
  last_seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, identity_id)
);
CREATE TABLE eights_private.host_assists (
  room_id text PRIMARY KEY REFERENCES public.rooms(id) ON DELETE CASCADE,
  identity_id text NOT NULL REFERENCES eights_private.identities(id) ON DELETE CASCADE,
  claimed_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION public.eights_room_heartbeat(p_room_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE actor_id text := public.eights_current_actor();
DECLARE room_data jsonb;
DECLARE host_seen timestamptz;
DECLARE assistant_id text;
BEGIN
  IF actor_id IS NULL THEN RETURN jsonb_build_object('error', 'Invalid session'); END IF;
  SELECT data INTO room_data FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF room_data IS NULL OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(room_data->'players', '[]'::jsonb)) p
      WHERE p->>'id' = actor_id AND COALESCE((p->>'isBot')::boolean, false) = false
  ) THEN RETURN jsonb_build_object('error', 'Not a player in this game'); END IF;
  INSERT INTO eights_private.room_presence (room_id, identity_id, last_seen)
    VALUES (p_room_id, actor_id, now())
    ON CONFLICT (room_id, identity_id) DO UPDATE SET last_seen = EXCLUDED.last_seen;
  IF room_data->>'host' = actor_id THEN
    DELETE FROM eights_private.host_assists WHERE room_id = p_room_id;
  END IF;
  SELECT last_seen INTO host_seen FROM eights_private.room_presence
    WHERE room_id = p_room_id AND identity_id = room_data->>'host';
  DELETE FROM eights_private.host_assists h WHERE h.room_id = p_room_id AND NOT EXISTS (
    SELECT 1 FROM eights_private.room_presence p WHERE p.room_id = h.room_id AND p.identity_id = h.identity_id AND p.last_seen > now() - interval '30 seconds'
  );
  SELECT identity_id INTO assistant_id FROM eights_private.host_assists WHERE room_id = p_room_id;
  RETURN jsonb_build_object('host_id', room_data->>'host', 'host_offline', host_seen IS NOT NULL AND host_seen <= now() - interval '60 seconds', 'acting_host_id', assistant_id);
END;
$$;

CREATE FUNCTION public.eights_claim_host_assistance(p_room_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE actor_id text := public.eights_current_actor();
DECLARE room_data jsonb;
DECLARE host_seen timestamptz;
DECLARE claimed text;
BEGIN
  SELECT data INTO room_data FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF actor_id IS NULL OR room_data IS NULL OR room_data->>'host' = actor_id OR
     NOT EXISTS (SELECT 1 FROM public.users WHERE id = actor_id AND is_super_host) OR
     NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(room_data->'players', '[]'::jsonb)) p
       WHERE p->>'id' = actor_id AND COALESCE((p->>'isBot')::boolean, false) = false) OR
     NOT EXISTS (SELECT 1 FROM eights_private.room_presence WHERE room_id = p_room_id AND identity_id = actor_id AND last_seen > now() - interval '30 seconds')
  THEN RETURN jsonb_build_object('error', 'Host assistance is not available'); END IF;
  SELECT last_seen INTO host_seen FROM eights_private.room_presence WHERE room_id = p_room_id AND identity_id = room_data->>'host';
  IF host_seen IS NULL OR host_seen > now() - interval '60 seconds' THEN
    RETURN jsonb_build_object('error', 'The host has not been offline long enough');
  END IF;
  DELETE FROM eights_private.host_assists h WHERE h.room_id = p_room_id AND NOT EXISTS (
    SELECT 1 FROM eights_private.room_presence p WHERE p.room_id = h.room_id AND p.identity_id = h.identity_id AND p.last_seen > now() - interval '30 seconds'
  );
  INSERT INTO eights_private.host_assists (room_id, identity_id) VALUES (p_room_id, actor_id)
    ON CONFLICT (room_id) DO NOTHING;
  SELECT identity_id INTO claimed FROM eights_private.host_assists WHERE room_id = p_room_id;
  IF claimed IS DISTINCT FROM actor_id THEN RETURN jsonb_build_object('error', 'Another Super Host is already assisting'); END IF;
  RETURN jsonb_build_object('acting_host_id', claimed);
END;
$$;

CREATE FUNCTION public.eights_transfer_game_host(p_room_id text, p_new_host text, p_expected_revision bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE actor_id text := public.eights_current_actor();
DECLARE current_room public.rooms%ROWTYPE;
DECLARE transition jsonb;
BEGIN
  SELECT * INTO current_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF actor_id IS NULL OR current_room.id IS NULL OR current_room.data->>'host' IS DISTINCT FROM actor_id OR
     p_new_host IS NULL OR p_new_host = actor_id OR current_room.data->>'phase' = 'ended' OR
     NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(current_room.data->'players', '[]'::jsonb)) p
       WHERE p->>'id' = p_new_host AND COALESCE((p->>'isBot')::boolean, false) = false)
  THEN RETURN jsonb_build_object('error', 'Host transfer is not available'); END IF;
  IF current_room.revision IS DISTINCT FROM p_expected_revision THEN
    RETURN jsonb_build_object('error', 'The game changed. Refresh and try again.');
  END IF;
  transition := jsonb_build_object('from', actor_id, 'to', p_new_host, 'at', now());
  UPDATE public.rooms SET data = jsonb_set(
    jsonb_set(current_room.data, '{host}', to_jsonb(p_new_host), true),
    '{hostTransitions}', COALESCE(current_room.data->'hostTransitions', '[]'::jsonb) || jsonb_build_array(transition), true
  ), updated_at = now() WHERE id = p_room_id;
  DELETE FROM eights_private.host_assists WHERE room_id = p_room_id;
  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.eights_room_heartbeat(text), public.eights_claim_host_assistance(text), public.eights_transfer_game_host(text, text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_room_heartbeat(text), public.eights_claim_host_assistance(text), public.eights_transfer_game_host(text, text, bigint) TO anon, authenticated;
