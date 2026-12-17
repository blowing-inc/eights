-- Mirrors the game and standings rules in src/awards.js. The caller supplies
-- only stored games, never a client-calculated recipient, score or name.
CREATE UNIQUE INDEX automatic_recipient ON public.awards(layer,scope_id,type,recipient_id)
  WHERE type IN ('most_wins','most_evolutions','most_reactions','undefeated','shutout');

CREATE FUNCTION eights_private.automatic_awards(target_layer text, scope text, games jsonb)
RETURNS void LANGUAGE sql SET search_path = '' AS $$
  WITH valid AS (
    SELECT g FROM jsonb_array_elements(games) g WHERE g->>'phase' = 'ended'
      AND NOT COALESCE((g->>'devMode')::boolean,false) AND NOT COALESCE((g->>'endedEarly')::boolean,false)
  ), players AS (
    SELECT p->>'id' id, max(p->>'name') name FROM valid,jsonb_array_elements(g->'players') p
    WHERE NOT COALESCE((p->>'isBot')::boolean,false) AND p->>'id' IS NOT NULL GROUP BY 1
  ), rounds AS (
    SELECT rd FROM valid,jsonb_array_elements(g->'rounds') rd
    WHERE rd->>'winner' IS NOT NULL OR rd->>'draw' IS NOT NULL
  ), scores AS (
    SELECT id,name,
      (SELECT count(*) FROM rounds WHERE rd#>>'{winner,ownerId}' = id AND rd->>'draw' IS NULL) wins,
      (SELECT count(*) FROM rounds WHERE rd#>>'{winner,ownerId}' = id AND rd->>'evolution' IS NOT NULL) evolutions,
      EXISTS (SELECT FROM rounds,jsonb_array_elements(rd->'combatants') c
        WHERE c->>'ownerId' = id AND c->>'id' <> rd#>>'{winner,id}') lost
    FROM players
  ), reactions AS (
    SELECT reaction.key id,count(*) n FROM rounds,jsonb_each(rd->'playerReactions') pr,
      jsonb_each_text(pr.value) reaction
    WHERE target_layer = 'game' AND reaction.value IN ('heart','angry','cry') GROUP BY 1
  ), fighters AS (
    SELECT c->>'id' id,max(c->>'name') name FROM valid,jsonb_each(g->'combatants') roster,
      jsonb_array_elements(roster.value) c
    WHERE target_layer = 'game' AND NOT COALESCE((c->>'isBot')::boolean,false) GROUP BY 1
  ), ranked AS (
    SELECT 'most_wins' kind,id,name,wins points FROM scores WHERE wins > 0
    UNION ALL SELECT 'most_evolutions',id,name,evolutions FROM scores WHERE target_layer <> 'game' AND evolutions > 0
    UNION ALL SELECT 'most_reactions',id,name,n FROM reactions JOIN fighters USING(id) WHERE EXISTS (SELECT FROM players)
  ), leaders AS (
    SELECT *,max(points) OVER (PARTITION BY kind) best FROM ranked
  ), results AS (
    SELECT kind,id,name,points,count(*) OVER (PARTITION BY kind) > 1 shared FROM leaders WHERE points = best
    UNION ALL SELECT 'undefeated',id,name,NULL,false FROM scores WHERE target_layer = 'game' AND wins > 0 AND NOT lost
    UNION ALL SELECT 'shutout',id,name,NULL,false FROM scores WHERE target_layer = 'game' AND wins = 0 AND lost
  )
  INSERT INTO public.awards(id,type,layer,scope_id,scope_type,recipient_type,recipient_id,recipient_name,value,co_award,awarded_at)
    SELECT gen_random_uuid()::text,kind,target_layer,scope,target_layer,
      CASE WHEN kind = 'most_reactions' THEN 'combatant' ELSE 'player' END,id,name,points,shared,now()
    FROM results ON CONFLICT DO NOTHING
$$;

CREATE FUNCTION eights_private.completed_room_awards() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE history jsonb; root_id text;
BEGIN
  IF NEW.data->>'phase' IS DISTINCT FROM 'ended' OR OLD.data->>'phase' = 'ended' THEN RETURN NEW; END IF;
  PERFORM eights_private.automatic_awards('game',NEW.id,jsonb_build_array(NEW.data));
  IF NEW.data->>'prevRoomId' IS NOT NULL AND NEW.data->>'nextRoomId' IS NULL THEN
    WITH RECURSIVE chain AS (
      SELECT NEW.id id, NEW.data data
      UNION
      SELECT r.id,r.data FROM chain c JOIN public.rooms r ON r.id = c.data->>'prevRoomId'
        AND r.data->>'nextRoomId' = c.id AND r.data->>'phase' = 'ended'
    )
    SELECT jsonb_agg(data),max(id) FILTER (WHERE data->>'prevRoomId' IS NULL) INTO history,root_id FROM chain;
    IF root_id IS NOT NULL THEN
      -- A completed game may later be continued. Replace only derived standings.
      DELETE FROM public.awards WHERE layer = 'series' AND scope_id = root_id AND type IN ('most_wins','most_evolutions');
      PERFORM eights_private.automatic_awards('series',root_id,history);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER completed_room_awards AFTER UPDATE ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION eights_private.completed_room_awards();

CREATE FUNCTION eights_private.completed_season_awards() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM eights_private.automatic_awards('season',NEW.id,
    (SELECT jsonb_agg(data) FROM public.rooms WHERE data->>'seasonId' = NEW.id));
  RETURN NEW;
END;
$$;
CREATE TRIGGER completed_season_awards AFTER UPDATE ON public.seasons
  FOR EACH ROW WHEN (OLD.status <> 'ended' AND NEW.status = 'ended')
  EXECUTE FUNCTION eights_private.completed_season_awards();
