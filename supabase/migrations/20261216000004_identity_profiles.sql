-- A registered identity and its public profile are created in one transaction.
-- The legacy pin column is a non-secret placeholder until legacy auth is removed.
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
  UPDATE eights_private.identities SET username = clean_name, pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 10))
    WHERE id = actor_id AND username IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Session is already registered'); END IF;
  INSERT INTO public.users (id, username, pin) VALUES (actor_id, clean_name, '!');
  RETURN jsonb_build_object('id', actor_id, 'username', clean_name, 'is_super_host', false);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('error', 'Username already taken');
END;
$$;

CREATE OR REPLACE FUNCTION public.eights_session(p_token text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE actor_id text := eights_private.session_identity(p_token);
DECLARE actor eights_private.identities%ROWTYPE;
DECLARE super_host boolean;
BEGIN
  IF actor_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO actor FROM eights_private.identities WHERE id = actor_id;
  SELECT is_super_host INTO super_host FROM public.users WHERE id = actor_id;
  RETURN jsonb_build_object('id', actor.id, 'username', actor.username, 'is_super_host', COALESCE(super_host, false));
END;
$$;
