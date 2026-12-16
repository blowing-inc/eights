-- This function is callable only by the trusted admin Edge Function's service role.
CREATE FUNCTION public.eights_admin_reset_pin(p_username text, p_pin text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE actor_id text;
BEGIN
  IF p_username IS NULL OR p_pin IS NULL OR p_pin !~ '^[0-9]{5}$' THEN RETURN false; END IF;
  UPDATE eights_private.identities SET pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 10))
    WHERE lower(username) = lower(trim(p_username))
    RETURNING id INTO actor_id;
  IF actor_id IS NULL THEN RETURN false; END IF;
  DELETE FROM eights_private.sessions WHERE identity_id = actor_id;
  DELETE FROM eights_private.login_attempts WHERE username_key = lower(trim(p_username));
  UPDATE public.users SET needs_reset = false, updated_at = now() WHERE id = actor_id;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.eights_admin_reset_pin(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.eights_admin_reset_pin(text, text) TO service_role;
