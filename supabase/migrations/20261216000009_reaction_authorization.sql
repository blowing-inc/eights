DROP POLICY "public insert arena_reactions" ON public.arena_reactions;
DROP POLICY "public update arena_reactions" ON public.arena_reactions;
DROP POLICY "public delete arena_reactions" ON public.arena_reactions;
CREATE POLICY "players insert their reactions" ON public.arena_reactions FOR INSERT TO anon, authenticated
  WITH CHECK (user_id = public.eights_current_actor());
CREATE POLICY "players update their reactions" ON public.arena_reactions FOR UPDATE TO anon, authenticated
  USING (user_id = public.eights_current_actor()) WITH CHECK (user_id = public.eights_current_actor());
CREATE POLICY "players delete their reactions" ON public.arena_reactions FOR DELETE TO anon, authenticated
  USING (user_id = public.eights_current_actor());

-- Maintain counters even when an actor may not update the arena itself.
-- Repeated upserts of the same reaction must not change the counts.
CREATE OR REPLACE FUNCTION public.sync_arena_reaction_counts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.arena_id = NEW.arena_id AND OLD.reaction = NEW.reaction THEN
    RETURN NULL;
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    UPDATE public.arenas SET
      likes = greatest(0, likes - CASE WHEN OLD.reaction = 'like' THEN 1 ELSE 0 END),
      dislikes = greatest(0, dislikes - CASE WHEN OLD.reaction = 'dislike' THEN 1 ELSE 0 END)
    WHERE id = OLD.arena_id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE public.arenas SET
      likes = likes + CASE WHEN NEW.reaction = 'like' THEN 1 ELSE 0 END,
      dislikes = dislikes + CASE WHEN NEW.reaction = 'dislike' THEN 1 ELSE 0 END
    WHERE id = NEW.arena_id;
  END IF;
  RETURN NULL;
END;
$$;
