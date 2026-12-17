-- An ordinary game save cannot rewrite the handoff log or move the game to
-- another season. Continuations inherit their parent's membership.
CREATE FUNCTION eights_private.guard_game_handoff() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE season text; actor text := public.eights_current_actor();
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.data ? 'hostTransitions' THEN RAISE EXCEPTION 'A new game cannot contain handoffs' USING ERRCODE = '42501'; END IF;
    IF NEW.data->>'prevRoomId' IS NOT NULL THEN
      SELECT data->>'seasonId' INTO season FROM public.rooms WHERE id = NEW.data->>'prevRoomId';
      IF NEW.data->>'seasonId' IS NOT NULL AND NEW.data->>'seasonId' IS DISTINCT FROM season THEN
        RAISE EXCEPTION 'A continuation must stay in its season' USING ERRCODE = '42501';
      END IF;
      IF season IS NOT NULL THEN NEW.data := jsonb_set(NEW.data,'{seasonId}',to_jsonb(season)); END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.data->>'seasonId' IS DISTINCT FROM NEW.data->>'seasonId' THEN
    RAISE EXCEPTION 'Game saves cannot change season membership' USING ERRCODE = '42501';
  END IF;
  IF OLD.data->'hostTransitions' IS DISTINCT FROM NEW.data->'hostTransitions' THEN
    IF actor IS NULL OR actor IS DISTINCT FROM OLD.data->>'host' OR NEW.data->>'host' = actor
       OR NOT eights_private.human_player(OLD.data,NEW.data->>'host')
       OR NEW.data->'hostTransitions' IS DISTINCT FROM (COALESCE(OLD.data->'hostTransitions','[]'::jsonb)
         || jsonb_build_array(jsonb_build_object('from',actor,'to',NEW.data->>'host','at',now()))) THEN
      RAISE EXCEPTION 'Use transfer game host to record a handoff' USING ERRCODE = '42501';
    END IF;
    -- Older games without an explicit owner use their original host.
    IF OLD.data->>'seriesOwnerId' IS NULL THEN
      NEW.data := jsonb_set(NEW.data,'{seriesOwnerId}',to_jsonb(actor));
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_game_handoff BEFORE INSERT OR UPDATE ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION eights_private.guard_game_handoff();

-- Spectators can see assistance without joining the player heartbeat.
CREATE FUNCTION public.eights_spectator_host_status(p_room_id text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('acting_host_id',
    CASE WHEN eights_private.current_assistant(r.id,a.identity_id,r.data->>'host') THEN a.identity_id END)
  FROM public.rooms r LEFT JOIN eights_private.host_assists a ON a.room_id = r.id
  WHERE r.id = p_room_id AND EXISTS (
    SELECT FROM jsonb_array_elements(r.data->'spectators') s WHERE s->>'id' = public.eights_current_actor())
$$;
REVOKE ALL ON FUNCTION public.eights_spectator_host_status(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.eights_spectator_host_status(text) TO anon,authenticated;
