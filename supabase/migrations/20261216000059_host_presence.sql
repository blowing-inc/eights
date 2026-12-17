-- A handoff starts a fresh absence window, even for a player who has not
-- checked in yet. Do not invent a heartbeat (used to authorize guest recovery).
CREATE TABLE eights_private.host_watch (
  room_id text PRIMARY KEY REFERENCES public.rooms(id) ON DELETE CASCADE,
  since timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO eights_private.host_watch(room_id) SELECT id FROM public.rooms;

CREATE FUNCTION eights_private.human_player(game jsonb, actor text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT FROM jsonb_array_elements(game->'players') p
    WHERE p->>'id' = actor AND NOT COALESCE((p->>'isBot')::boolean,false))
$$;

CREATE FUNCTION eights_private.watch_room_host() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.data->>'host' IS DISTINCT FROM OLD.data->>'host'
     OR NEW.data->>'host' = public.eights_current_actor() OR NEW.data->>'phase' = 'ended' THEN
    INSERT INTO eights_private.host_watch(room_id) VALUES (NEW.id)
      ON CONFLICT (room_id) DO UPDATE SET since = clock_timestamp();
    DELETE FROM eights_private.host_assists WHERE room_id = NEW.id;
  ELSIF OLD.data->'players' IS DISTINCT FROM NEW.data->'players' THEN
    DELETE FROM eights_private.host_assists WHERE room_id = NEW.id
      AND NOT eights_private.human_player(NEW.data,identity_id);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER watch_room_host AFTER INSERT OR UPDATE ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION eights_private.watch_room_host();

CREATE FUNCTION eights_private.release_demoted_helper() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM eights_private.host_assists WHERE identity_id = NEW.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER release_demoted_helper AFTER UPDATE OF is_super_host ON public.users
  FOR EACH ROW WHEN (OLD.is_super_host AND NOT NEW.is_super_host)
  EXECUTE FUNCTION eights_private.release_demoted_helper();

CREATE FUNCTION eights_private.host_absent(game_id text, host_id text, checked_at timestamptz)
RETURNS boolean LANGUAGE sql VOLATILE SET search_path = '' AS $$
  SELECT EXISTS (SELECT FROM eights_private.host_watch w
    LEFT JOIN eights_private.room_presence h ON h.room_id = w.room_id AND h.identity_id = host_id
    WHERE w.room_id = game_id AND greatest(w.since,h.last_seen) <= checked_at - interval '60 seconds')
$$;

CREATE OR REPLACE FUNCTION eights_private.current_assistant(p_room_id text, p_actor text, p_host_id text)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT FROM eights_private.host_assists a
    JOIN public.rooms r ON r.id = a.room_id
    JOIN eights_private.room_presence p ON p.room_id = a.room_id AND p.identity_id = a.identity_id
    JOIN public.users u ON u.id = a.identity_id AND u.is_super_host
    WHERE a.room_id = p_room_id AND a.identity_id = p_actor AND p_actor <> p_host_id
      AND r.data->>'host' = p_host_id AND r.data->>'phase' IS DISTINCT FROM 'ended'
      AND eights_private.human_player(r.data,p_actor)
      AND p.last_seen > clock_timestamp() - interval '30 seconds'
      AND eights_private.host_absent(p_room_id,p_host_id,clock_timestamp()))
$$;

-- All callers serialize on the same room row as actions and transfers. Expire
-- a disconnected helper BEFORE updating presence, so returning requires a claim.
CREATE FUNCTION eights_private.host_status(game_id text, claiming boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE game jsonb; actor text; host_id text; helper text; checked_at timestamptz;
DECLARE absent boolean; eligible boolean;
BEGIN
  SELECT data INTO game FROM public.rooms WHERE id = game_id FOR UPDATE;
  actor := public.eights_current_actor();
  checked_at := clock_timestamp();
  host_id := game->>'host';
  IF actor IS NULL THEN RETURN jsonb_build_object('error','Invalid session'); END IF;
  IF host_id IS NULL OR game->>'phase' = 'ended' OR NOT eights_private.human_player(game,actor) THEN
    RETURN jsonb_build_object('error','Not an active player in this game');
  END IF;

  SELECT identity_id INTO helper FROM eights_private.host_assists WHERE room_id = game_id;
  IF helper IS NOT NULL AND (actor = host_id OR NOT eights_private.current_assistant(game_id,helper,host_id)) THEN
    DELETE FROM eights_private.host_assists WHERE room_id = game_id;
    helper := NULL;
  END IF;
  IF NOT claiming THEN
    INSERT INTO eights_private.room_presence(room_id,identity_id,last_seen) VALUES(game_id,actor,checked_at)
      ON CONFLICT(room_id,identity_id) DO UPDATE SET last_seen = EXCLUDED.last_seen;
  END IF;
  absent := eights_private.host_absent(game_id,host_id,checked_at);
  eligible := actor <> host_id AND EXISTS (SELECT FROM public.users WHERE id = actor AND is_super_host);
  IF claiming THEN
    IF NOT eligible OR NOT EXISTS (SELECT FROM eights_private.room_presence WHERE room_id = game_id
      AND identity_id = actor AND last_seen > checked_at - interval '30 seconds') THEN
      RETURN jsonb_build_object('error','Host assistance is not available');
    END IF;
    IF NOT absent THEN RETURN jsonb_build_object('error','The host has not been offline long enough'); END IF;
    IF helper IS NOT NULL AND helper <> actor THEN RETURN jsonb_build_object('error','Another Super Host is already assisting'); END IF;
    INSERT INTO eights_private.host_assists(room_id,identity_id,claimed_at) VALUES(game_id,actor,checked_at)
      ON CONFLICT(room_id) DO NOTHING;
    helper := actor;
  END IF;
  RETURN jsonb_build_object('host_id',host_id,'host_offline',absent,'acting_host_id',helper,
    'can_claim',eligible AND absent AND helper IS NULL,'revision',game->'_revision');
END;
$$;

CREATE OR REPLACE FUNCTION public.eights_room_heartbeat(p_room_id text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT eights_private.host_status(p_room_id,false)
$$;
CREATE OR REPLACE FUNCTION public.eights_claim_host_assistance(p_room_id text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT eights_private.host_status(p_room_id,true)
$$;
