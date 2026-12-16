-- Session introspection lets a client verify its saved credential on startup.
CREATE FUNCTION public.eights_session(p_token text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE actor_id text := eights_private.session_identity(p_token);
DECLARE actor eights_private.identities%ROWTYPE;
BEGIN
  IF actor_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO actor FROM eights_private.identities WHERE id = actor_id;
  RETURN jsonb_build_object('id', actor.id, 'username', actor.username);
END;
$$;

CREATE FUNCTION public.eights_revoke_session(p_token text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM eights_private.sessions
  WHERE token_hash = encode(extensions.digest(COALESCE(p_token, ''), 'sha256'), 'hex')
$$;

REVOKE ALL ON FUNCTION public.eights_session(text), public.eights_revoke_session(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_session(text), public.eights_revoke_session(text) TO anon, authenticated;
