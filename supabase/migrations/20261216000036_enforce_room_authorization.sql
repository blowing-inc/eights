-- All browser writes must use a verified, revision-checked game action.
DROP POLICY IF EXISTS "public insert" ON public.rooms;
DROP POLICY IF EXISTS "public update" ON public.rooms;
REVOKE INSERT, UPDATE, DELETE ON public.rooms FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.save_room(text,jsonb,bigint) FROM PUBLIC, anon, authenticated;
