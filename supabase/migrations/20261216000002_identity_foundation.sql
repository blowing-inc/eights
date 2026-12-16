-- Opaque sessions and PIN hashes are kept outside the exposed API schema.
-- Client and row-policy integration follows separately; legacy policies remain unsafe.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA IF NOT EXISTS eights_private;
REVOKE ALL ON SCHEMA eights_private FROM PUBLIC, anon, authenticated;

CREATE TABLE eights_private.identities (
  id text PRIMARY KEY,
  username text,
  pin_hash text,
  CHECK ((username IS NULL) = (pin_hash IS NULL))
);
CREATE UNIQUE INDEX identities_username_lower_idx ON eights_private.identities (lower(username));
CREATE TABLE eights_private.sessions (
  token_hash text PRIMARY KEY,
  identity_id text NOT NULL REFERENCES eights_private.identities(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE eights_private.login_attempts (
  username_key text PRIMARY KEY,
  count integer NOT NULL,
  window_started timestamptz NOT NULL
);

CREATE FUNCTION eights_private.session_identity(p_token text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT identity_id FROM eights_private.sessions
  WHERE token_hash = encode(extensions.digest(COALESCE(p_token, ''), 'sha256'), 'hex')
    AND expires_at > now()
$$;

CREATE FUNCTION eights_private.new_session(p_identity_id text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE token text := encode(extensions.gen_random_bytes(32), 'hex');
BEGIN
  INSERT INTO eights_private.sessions (token_hash, identity_id, expires_at)
    VALUES (encode(extensions.digest(token, 'sha256'), 'hex'), p_identity_id, now() + interval '30 days');
  RETURN token;
END;
$$;

CREATE FUNCTION public.eights_guest_session()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE actor_id text := gen_random_uuid()::text;
BEGIN
  INSERT INTO eights_private.identities (id) VALUES (actor_id);
  RETURN jsonb_build_object('id', actor_id, 'token', eights_private.new_session(actor_id));
END;
$$;

CREATE FUNCTION public.eights_register(p_token text, p_username text, p_pin text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE actor_id text := eights_private.session_identity(p_token);
DECLARE clean_name text := trim(p_username);
BEGIN
  IF actor_id IS NULL THEN RETURN jsonb_build_object('error', 'Invalid session'); END IF;
  IF clean_name IS NULL OR length(clean_name) NOT BETWEEN 1 AND 40 OR p_pin !~ '^[0-9]{5}$' OR p_pin IS NULL THEN
    RETURN jsonb_build_object('error', 'Enter a username and a five-digit PIN');
  END IF;
  UPDATE eights_private.identities SET username = clean_name, pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 10))
    WHERE id = actor_id AND username IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Session is already registered'); END IF;
  RETURN jsonb_build_object('id', actor_id, 'username', clean_name);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('error', 'Username already taken');
END;
$$;

CREATE FUNCTION public.eights_login(p_username text, p_pin text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE name_key text := lower(trim(COALESCE(p_username, '')));
DECLARE attempts integer;
DECLARE account eights_private.identities%ROWTYPE;
BEGIN
  IF length(name_key) NOT BETWEEN 1 AND 40 OR p_pin IS NULL OR p_pin !~ '^[0-9]{5}$' THEN
    RETURN jsonb_build_object('error', 'Invalid username or PIN');
  END IF;
  INSERT INTO eights_private.login_attempts AS a (username_key, count, window_started)
    VALUES (name_key, 1, now())
    ON CONFLICT (username_key) DO UPDATE SET
      count = CASE WHEN a.window_started < now() - interval '15 minutes' THEN 1 ELSE a.count + 1 END,
      window_started = CASE WHEN a.window_started < now() - interval '15 minutes' THEN now() ELSE a.window_started END
    RETURNING count INTO attempts;
  IF attempts > 5 THEN RETURN jsonb_build_object('error', 'Too many attempts. Try again later.'); END IF;
  SELECT * INTO account FROM eights_private.identities WHERE lower(username) = name_key;
  IF account.id IS NULL OR account.pin_hash IS DISTINCT FROM extensions.crypt(p_pin, account.pin_hash) THEN
    RETURN jsonb_build_object('error', 'Invalid username or PIN');
  END IF;
  DELETE FROM eights_private.login_attempts WHERE username_key = name_key;
  RETURN jsonb_build_object('id', account.id, 'username', account.username, 'token', eights_private.new_session(account.id));
END;
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA eights_private FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.eights_guest_session(), public.eights_register(text, text, text), public.eights_login(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_guest_session(), public.eights_register(text, text, text), public.eights_login(text, text) TO anon, authenticated;
