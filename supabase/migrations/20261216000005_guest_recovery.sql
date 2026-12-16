-- Short-lived, single-use recovery links are bound to one guest and one room.
CREATE TABLE eights_private.guest_recovery (
  token_hash text PRIMARY KEY,
  room_id text NOT NULL,
  identity_id text NOT NULL REFERENCES eights_private.identities(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  UNIQUE (room_id, identity_id)
);

CREATE FUNCTION public.eights_issue_guest_recovery(p_token text, p_room_id text, p_guest_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE actor_id text := eights_private.session_identity(p_token);
DECLARE recovery_token text := encode(extensions.gen_random_bytes(32), 'hex');
BEGIN
  IF actor_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.rooms r WHERE r.id = p_room_id AND r.data->>'host' = actor_id
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(r.data->'players', '[]'::jsonb)) p WHERE p->>'id' = p_guest_id)
  ) OR NOT EXISTS (
    SELECT 1 FROM eights_private.identities WHERE id = p_guest_id AND username IS NULL
  ) THEN
    RETURN jsonb_build_object('error', 'Guest recovery is not available');
  END IF;
  DELETE FROM eights_private.guest_recovery WHERE room_id = p_room_id AND identity_id = p_guest_id;
  INSERT INTO eights_private.guest_recovery (token_hash, room_id, identity_id, expires_at)
    VALUES (encode(extensions.digest(recovery_token, 'sha256'), 'hex'), p_room_id, p_guest_id, now() + interval '1 hour');
  RETURN jsonb_build_object('token', recovery_token);
END;
$$;

CREATE FUNCTION public.eights_redeem_guest_recovery(p_room_id text, p_recovery_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE guest_id text;
BEGIN
  DELETE FROM eights_private.guest_recovery AS recovery
    WHERE recovery.token_hash = encode(extensions.digest(COALESCE(p_recovery_token, ''), 'sha256'), 'hex')
      AND recovery.room_id = p_room_id AND recovery.expires_at > now()
      AND EXISTS (SELECT 1 FROM eights_private.identities i WHERE i.id = recovery.identity_id AND i.username IS NULL)
      AND EXISTS (SELECT 1 FROM public.rooms r WHERE r.id = recovery.room_id AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(r.data->'players', '[]'::jsonb)) p WHERE p->>'id' = recovery.identity_id
      ))
    RETURNING recovery.identity_id INTO guest_id;
  IF guest_id IS NULL THEN RETURN jsonb_build_object('error', 'This rejoin link is invalid or expired'); END IF;
  RETURN jsonb_build_object('id', guest_id, 'token', eights_private.new_session(guest_id));
END;
$$;

CREATE FUNCTION public.eights_revoke_guest_recovery(p_token text, p_room_id text, p_guest_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE actor_id text := eights_private.session_identity(p_token);
BEGIN
  IF actor_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.rooms WHERE id = p_room_id AND data->>'host' = actor_id) THEN
    RETURN false;
  END IF;
  DELETE FROM eights_private.guest_recovery WHERE room_id = p_room_id AND identity_id = p_guest_id;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.eights_issue_guest_recovery(text, text, text), public.eights_redeem_guest_recovery(text, text), public.eights_revoke_guest_recovery(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_issue_guest_recovery(text, text, text), public.eights_redeem_guest_recovery(text, text), public.eights_revoke_guest_recovery(text, text, text) TO anon, authenticated;
