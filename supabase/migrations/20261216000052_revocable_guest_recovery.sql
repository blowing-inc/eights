-- Recovery restores the full guest. Remember the issuing room for revocation.
ALTER TABLE eights_private.sessions ADD COLUMN recovery_room_id text;
CREATE INDEX recovered_sessions_idx ON eights_private.sessions (recovery_room_id, identity_id)
  WHERE recovery_room_id IS NOT NULL;

-- Serialize issuance, redemption and revocation on the same room row.
CREATE OR REPLACE FUNCTION public.eights_issue_guest_recovery(p_token text, p_room_id text, p_guest_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE room_data jsonb;
DECLARE recovery_token text := encode(extensions.gen_random_bytes(32), 'hex');
BEGIN
  SELECT data INTO room_data FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF room_data->>'host' IS NULL OR room_data->>'host' IS DISTINCT FROM eights_private.session_identity(p_token)
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(room_data->'players') p
                    WHERE p->>'id' = p_guest_id AND NOT COALESCE((p->>'isBot')::boolean, false))
     OR NOT EXISTS (SELECT 1 FROM eights_private.room_presence WHERE room_id = p_room_id AND identity_id = p_guest_id)
  THEN RETURN jsonb_build_object('error', 'Guest must have connected as a player in this game'); END IF;
  PERFORM 1 FROM eights_private.identities WHERE id = p_guest_id AND username IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Guest recovery is not available'); END IF;
  DELETE FROM eights_private.guest_recovery WHERE room_id = p_room_id AND identity_id = p_guest_id;
  INSERT INTO eights_private.guest_recovery (token_hash, room_id, identity_id, expires_at)
    VALUES (encode(extensions.digest(recovery_token, 'sha256'), 'hex'), p_room_id, p_guest_id, now() + interval '1 hour');
  RETURN jsonb_build_object('token', recovery_token);
END;
$$;

CREATE OR REPLACE FUNCTION public.eights_redeem_guest_recovery(p_room_id text, p_recovery_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE guest_id text;
DECLARE session_token text;
DECLARE room_data jsonb;
DECLARE link_hash text := encode(extensions.digest(p_recovery_token, 'sha256'), 'hex');
BEGIN
  SELECT data INTO room_data FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  SELECT i.id INTO guest_id FROM eights_private.guest_recovery r
    JOIN eights_private.identities i ON i.id = r.identity_id
    JOIN eights_private.room_presence h ON h.room_id = r.room_id AND h.identity_id = i.id
    WHERE r.token_hash = link_hash AND r.room_id = p_room_id AND r.expires_at > now()
      AND i.username IS NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(room_data->'players') p
        WHERE p->>'id' = i.id AND NOT COALESCE((p->>'isBot')::boolean, false))
    FOR UPDATE OF i;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'This rejoin link is invalid or expired'); END IF;
  DELETE FROM eights_private.guest_recovery WHERE token_hash = link_hash;
  session_token := eights_private.new_session(guest_id);
  UPDATE eights_private.sessions SET recovery_room_id = p_room_id
    WHERE token_hash = encode(extensions.digest(session_token, 'sha256'), 'hex');
  RETURN jsonb_build_object('id', guest_id, 'token', session_token);
END;
$$;

CREATE OR REPLACE FUNCTION public.eights_revoke_guest_recovery(p_token text, p_room_id text, p_guest_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE host_id text;
DECLARE removed_link boolean;
BEGIN
  SELECT data->>'host' INTO host_id FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF host_id IS NULL OR host_id IS DISTINCT FROM eights_private.session_identity(p_token) THEN RETURN false; END IF;
  PERFORM 1 FROM eights_private.identities WHERE id = p_guest_id AND username IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM eights_private.guest_recovery WHERE room_id = p_room_id AND identity_id = p_guest_id;
  removed_link := FOUND;
  DELETE FROM eights_private.sessions WHERE recovery_room_id = p_room_id AND identity_id = p_guest_id;
  RETURN removed_link OR FOUND;
END;
$$;

-- A guest's other devices must sign in with the new PIN after conversion.
CREATE OR REPLACE FUNCTION public.eights_register(p_token text, p_username text, p_pin text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE actor_id text := eights_private.session_identity(p_token);
DECLARE clean_name text := trim(p_username);
BEGIN
  IF actor_id IS NULL THEN RETURN jsonb_build_object('error', 'Invalid session'); END IF;
  IF clean_name IS NULL OR length(clean_name) NOT BETWEEN 1 AND 40 OR p_pin IS NULL OR p_pin !~ '^[0-9]{5}$' THEN
    RETURN jsonb_build_object('error', 'Enter a username and a five-digit PIN');
  END IF;
  PERFORM 1 FROM eights_private.identities WHERE id = actor_id FOR UPDATE;
  IF eights_private.session_identity(p_token) IS DISTINCT FROM actor_id THEN
    RETURN jsonb_build_object('error', 'Invalid session');
  END IF;
  UPDATE eights_private.identities SET username = clean_name, pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 10))
    WHERE id = actor_id AND username IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Session is already registered'); END IF;
  DELETE FROM eights_private.guest_recovery WHERE identity_id = actor_id;
  DELETE FROM eights_private.sessions WHERE identity_id = actor_id
    AND token_hash <> encode(extensions.digest(p_token, 'sha256'), 'hex');
  UPDATE eights_private.sessions SET recovery_room_id = NULL WHERE identity_id = actor_id;
  INSERT INTO public.users (id, username) VALUES (actor_id, clean_name);
  RETURN jsonb_build_object('id', actor_id, 'username', clean_name, 'is_super_host', false);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('error', 'Username already taken');
END;
$$;
