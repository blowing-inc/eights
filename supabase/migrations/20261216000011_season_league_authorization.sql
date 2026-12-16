-- Game host transfers do not transfer ownership of a season or league.
DROP POLICY "public insert seasons" ON public.seasons;
DROP POLICY "public update seasons" ON public.seasons;
CREATE POLICY "creator inserts seasons" ON public.seasons FOR INSERT TO anon, authenticated
  WITH CHECK (owner_id = public.eights_current_actor());
CREATE POLICY "creator updates seasons" ON public.seasons FOR UPDATE TO anon, authenticated
  USING (owner_id = public.eights_current_actor()) WITH CHECK (owner_id = public.eights_current_actor());

DROP POLICY "public insert leagues" ON public.leagues;
DROP POLICY "public update leagues" ON public.leagues;
CREATE POLICY "creator inserts leagues" ON public.leagues FOR INSERT TO anon, authenticated
  WITH CHECK (owner_id = public.eights_current_actor());
CREATE POLICY "creator updates leagues" ON public.leagues FOR UPDATE TO anon, authenticated
  USING (owner_id = public.eights_current_actor()) WITH CHECK (owner_id = public.eights_current_actor());
