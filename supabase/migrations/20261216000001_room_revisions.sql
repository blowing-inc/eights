-- Prevent concurrent clients from silently overwriting newer room state.
-- This is a concurrency boundary, not an authorization boundary.
ALTER TABLE public.rooms ADD COLUMN revision bigint NOT NULL DEFAULT 0;
UPDATE public.rooms SET data = jsonb_set(data, '{_revision}', '0'::jsonb, true);

CREATE FUNCTION public.bump_room_revision()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.revision := OLD.revision + 1;
  NEW.data := jsonb_set(NEW.data, '{_revision}', to_jsonb(NEW.revision), true);
  RETURN NEW;
END;
$$;

CREATE TRIGGER rooms_bump_revision BEFORE UPDATE ON public.rooms
FOR EACH ROW EXECUTE FUNCTION public.bump_room_revision();

CREATE OR REPLACE FUNCTION public.save_room(p_id text, p_data jsonb, p_expected_revision bigint DEFAULT NULL)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  next_revision bigint;
BEGIN
  IF p_id IS NULL OR p_id = '' OR p_data IS NULL OR p_data->>'id' IS DISTINCT FROM p_id THEN
    RAISE EXCEPTION 'Invalid room data' USING ERRCODE = '22023';
  END IF;

  IF p_expected_revision IS NULL THEN
    INSERT INTO public.rooms (id, data, revision, updated_at)
    VALUES (p_id, jsonb_set(p_data, '{_revision}', '0'::jsonb, true), 0, now())
    ON CONFLICT (id) DO NOTHING
    RETURNING revision INTO next_revision;
  ELSE
    UPDATE public.rooms
    SET revision = revision + 1,
        data = jsonb_set(p_data, '{_revision}', to_jsonb(revision + 1), true),
        updated_at = now()
    WHERE id = p_id AND revision = p_expected_revision
    RETURNING revision INTO next_revision;
  END IF;

  IF next_revision IS NULL THEN
    RAISE EXCEPTION 'Room changed since it was loaded' USING ERRCODE = '40001';
  END IF;
  RETURN next_revision;
END;
$$;

REVOKE ALL ON FUNCTION public.save_room(text, jsonb, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_room(text, jsonb, bigint) TO anon, authenticated;
