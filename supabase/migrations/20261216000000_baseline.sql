-- DRAFT: Reconstructed schema for local testing only.
-- This reproduces the legacy public-write policies and plaintext PIN storage.
-- Do not deploy until the identity and authorization redesign is complete.
-- Requires Supabase roles and the supabase_realtime publication to exist.
--
-- PostgreSQL database dump
--


-- Dumped from database version 17.12 (Debian 17.12-1.pgdg13+1)
-- Dumped by pg_dump version 17.12 (Debian 17.12-1.pgdg13+1)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA IF NOT EXISTS public;


--
-- Name: get_tag_suggestions(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_tag_suggestions(prefix text, limit_n integer DEFAULT 10) RETURNS SETOF text
    LANGUAGE sql STABLE
    AS $$
  select distinct t
  from combatants, unnest(tags) as t
  where status = 'published'
    and (prefix = '' or t ilike prefix || '%')
  order by t
  limit limit_n;
$$;


--
-- Name: increment_combatant_stats(text, integer, integer, integer, integer, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.increment_combatant_stats(p_id text, p_wins integer, p_losses integer, p_draws integer, p_heart integer, p_angry integer, p_cry integer) RETURNS void
    LANGUAGE sql
    AS $$
  update combatants set
    wins            = greatest(0, wins            + p_wins),
    losses          = greatest(0, losses          + p_losses),
    draws           = greatest(0, draws           + p_draws),
    reactions_heart = greatest(0, reactions_heart + p_heart),
    reactions_angry = greatest(0, reactions_angry + p_angry),
    reactions_cry   = greatest(0, reactions_cry   + p_cry),
    updated_at      = now()
  where id = p_id;
$$;


--
-- Name: merge_tags(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.merge_tags(old_tag text, new_tag text) RETURNS integer
    LANGUAGE sql
    AS $$
  with
    c as (
      update combatants
      set tags = case
        when new_tag = any(tags) then array_remove(tags, old_tag)
        else array_append(array_remove(tags, old_tag), new_tag)
      end
      where old_tag = any(tags)
      returning 1
    ),
    a as (
      update arenas
      set tags = case
        when new_tag = any(tags) then array_remove(tags, old_tag)
        else array_append(array_remove(tags, old_tag), new_tag)
      end
      where old_tag = any(tags)
      returning 1
    ),
    g as (
      update groups
      set tags = case
        when new_tag = any(tags) then array_remove(tags, old_tag)
        else array_append(array_remove(tags, old_tag), new_tag)
      end
      where old_tag = any(tags)
      returning 1
    )
  select (select count(*)::int from c)
       + (select count(*)::int from a)
       + (select count(*)::int from g);
$$;


--
-- Name: sync_arena_reaction_counts(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sync_arena_reaction_counts() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  if TG_OP = 'INSERT' then
    if NEW.reaction = 'like' then
      update arenas set likes    = likes    + 1 where id = NEW.arena_id;
    else
      update arenas set dislikes = dislikes + 1 where id = NEW.arena_id;
    end if;

  elsif TG_OP = 'UPDATE' then
    if OLD.reaction = 'like' then
      update arenas
        set likes    = greatest(0, likes    - 1),
            dislikes = dislikes + 1
        where id = NEW.arena_id;
    else
      update arenas
        set dislikes = greatest(0, dislikes - 1),
            likes    = likes    + 1
        where id = NEW.arena_id;
    end if;

  elsif TG_OP = 'DELETE' then
    if OLD.reaction = 'like' then
      update arenas set likes    = greatest(0, likes    - 1) where id = OLD.arena_id;
    else
      update arenas set dislikes = greatest(0, dislikes - 1) where id = OLD.arena_id;
    end if;

  end if;
  return null;
end;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: arena_playlist_slots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.arena_playlist_slots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    playlist_id uuid NOT NULL,
    arena_id text NOT NULL,
    "position" integer NOT NULL
);


--
-- Name: arena_playlists; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.arena_playlists (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    owner_id text NOT NULL,
    owner_name text NOT NULL,
    status text DEFAULT 'stashed'::text NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT arena_playlists_status_check CHECK ((status = ANY (ARRAY['stashed'::text, 'published'::text])))
);


--
-- Name: arena_reactions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.arena_reactions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    arena_id text NOT NULL,
    user_id text NOT NULL,
    reaction text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT arena_reactions_reaction_check CHECK ((reaction = ANY (ARRAY['like'::text, 'dislike'::text])))
);


--
-- Name: arenas; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.arenas (
    id text NOT NULL,
    name text NOT NULL,
    bio text DEFAULT ''::text NOT NULL,
    rules text DEFAULT ''::text NOT NULL,
    owner_id text NOT NULL,
    owner_name text NOT NULL,
    status text DEFAULT 'stashed'::text NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    root_id text,
    parent_id text,
    generation integer DEFAULT 0 NOT NULL,
    born_from jsonb,
    likes integer DEFAULT 0 NOT NULL,
    dislikes integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_played_at timestamp with time zone,
    pools text[] DEFAULT '{}'::text[] NOT NULL
);


--
-- Name: awards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.awards (
    id text NOT NULL,
    type text NOT NULL,
    layer text NOT NULL,
    scope_id text NOT NULL,
    scope_type text NOT NULL,
    recipient_type text NOT NULL,
    recipient_id text,
    recipient_name text,
    value numeric,
    co_award boolean DEFAULT false NOT NULL,
    awarded_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    ballot_state jsonb,
    CONSTRAINT awards_layer_check CHECK ((layer = ANY (ARRAY['game'::text, 'series'::text, 'season'::text, 'league'::text]))),
    CONSTRAINT awards_recipient_type_check CHECK ((recipient_type = ANY (ARRAY['combatant'::text, 'player'::text]))),
    CONSTRAINT awards_scope_type_check CHECK ((scope_type = ANY (ARRAY['game'::text, 'series'::text, 'season'::text, 'league'::text])))
);


--
-- Name: combatant_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.combatant_groups (
    combatant_id text NOT NULL,
    group_id text NOT NULL,
    added_at timestamp with time zone DEFAULT now() NOT NULL,
    added_by text NOT NULL
);


--
-- Name: combatants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.combatants (
    id text NOT NULL,
    name text NOT NULL,
    bio text DEFAULT ''::text NOT NULL,
    bio_history jsonb DEFAULT '[]'::jsonb NOT NULL,
    owner_id text DEFAULT ''::text NOT NULL,
    owner_name text DEFAULT ''::text NOT NULL,
    wins integer DEFAULT 0 NOT NULL,
    losses integer DEFAULT 0 NOT NULL,
    draws integer DEFAULT 0 NOT NULL,
    reactions_heart integer DEFAULT 0 NOT NULL,
    reactions_angry integer DEFAULT 0 NOT NULL,
    reactions_cry integer DEFAULT 0 NOT NULL,
    source text DEFAULT 'game'::text NOT NULL,
    status text DEFAULT 'stashed'::text NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    mvp_record jsonb DEFAULT '[]'::jsonb NOT NULL,
    lineage jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    hall_of_fame boolean DEFAULT false NOT NULL,
    inducted_at timestamp with time zone,
    inducted_by text,
    induction_note text DEFAULT ''::text NOT NULL,
    removed_at timestamp with time zone,
    removed_by text
);


--
-- Name: groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.groups (
    id text NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    owner_id text NOT NULL,
    owner_name text NOT NULL,
    status text DEFAULT 'stashed'::text NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: leagues; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.leagues (
    id text NOT NULL,
    name text NOT NULL,
    owner_id text NOT NULL,
    owner_name text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    season_count integer NOT NULL,
    seasons_played integer DEFAULT 0 NOT NULL,
    efficient_trapper_min_threshold integer DEFAULT 3 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT leagues_status_check CHECK ((status = ANY (ARRAY['active'::text, 'ended'::text, 'cancelled'::text])))
);


--
-- Name: room_invitations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.room_invitations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    room_id text NOT NULL,
    invitee_id text NOT NULL,
    invitee_name text NOT NULL,
    invited_by text NOT NULL,
    invited_at timestamp with time zone DEFAULT now() NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    CONSTRAINT room_invitations_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'declined'::text])))
);


--
-- Name: rooms; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rooms (
    id text NOT NULL,
    data jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    tone jsonb
);


--
-- Name: seasons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.seasons (
    id text NOT NULL,
    name text NOT NULL,
    league_id text,
    owner_id text NOT NULL,
    owner_name text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    series_count integer NOT NULL,
    series_played integer DEFAULT 0 NOT NULL,
    latest_evolutions_only boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    players jsonb DEFAULT '[]'::jsonb NOT NULL,
    votes jsonb,
    tone jsonb,
    CONSTRAINT seasons_status_check CHECK ((status = ANY (ARRAY['active'::text, 'ended'::text, 'cancelled'::text])))
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id text NOT NULL,
    username text NOT NULL,
    pin text NOT NULL,
    needs_reset boolean DEFAULT false NOT NULL,
    favorite_combatant_id text,
    favorite_combatant_name text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_super_host boolean DEFAULT false NOT NULL
);


--
-- Name: votes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.votes (
    id text NOT NULL,
    award_id text NOT NULL,
    voter_id text NOT NULL,
    voter_name text NOT NULL,
    nominee_id text NOT NULL,
    nominee_type text NOT NULL,
    nominee_name text NOT NULL,
    phase text NOT NULL,
    cast_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT votes_nominee_type_check CHECK ((nominee_type = ANY (ARRAY['combatant'::text, 'player'::text]))),
    CONSTRAINT votes_phase_check CHECK ((phase = ANY (ARRAY['nomination'::text, 'runoff'::text])))
);


--
-- Name: arena_playlist_slots arena_playlist_slots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.arena_playlist_slots
    ADD CONSTRAINT arena_playlist_slots_pkey PRIMARY KEY (id);


--
-- Name: arena_playlist_slots arena_playlist_slots_playlist_id_position_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.arena_playlist_slots
    ADD CONSTRAINT arena_playlist_slots_playlist_id_position_key UNIQUE (playlist_id, "position");


--
-- Name: arena_playlists arena_playlists_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.arena_playlists
    ADD CONSTRAINT arena_playlists_pkey PRIMARY KEY (id);


--
-- Name: arena_reactions arena_reactions_arena_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.arena_reactions
    ADD CONSTRAINT arena_reactions_arena_id_user_id_key UNIQUE (arena_id, user_id);


--
-- Name: arena_reactions arena_reactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.arena_reactions
    ADD CONSTRAINT arena_reactions_pkey PRIMARY KEY (id);


--
-- Name: arenas arenas_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.arenas
    ADD CONSTRAINT arenas_pkey PRIMARY KEY (id);


--
-- Name: awards awards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.awards
    ADD CONSTRAINT awards_pkey PRIMARY KEY (id);


--
-- Name: combatant_groups combatant_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.combatant_groups
    ADD CONSTRAINT combatant_groups_pkey PRIMARY KEY (combatant_id, group_id);


--
-- Name: combatants combatants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.combatants
    ADD CONSTRAINT combatants_pkey PRIMARY KEY (id);


--
-- Name: groups groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.groups
    ADD CONSTRAINT groups_pkey PRIMARY KEY (id);


--
-- Name: leagues leagues_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leagues
    ADD CONSTRAINT leagues_pkey PRIMARY KEY (id);


--
-- Name: room_invitations room_invitations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.room_invitations
    ADD CONSTRAINT room_invitations_pkey PRIMARY KEY (id);


--
-- Name: rooms rooms_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rooms
    ADD CONSTRAINT rooms_pkey PRIMARY KEY (id);


--
-- Name: seasons seasons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seasons
    ADD CONSTRAINT seasons_pkey PRIMARY KEY (id);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: votes votes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.votes
    ADD CONSTRAINT votes_pkey PRIMARY KEY (id);


--
-- Name: arena_playlist_slots_playlist_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX arena_playlist_slots_playlist_idx ON public.arena_playlist_slots USING btree (playlist_id);


--
-- Name: arena_playlists_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX arena_playlists_owner_idx ON public.arena_playlists USING btree (owner_id);


--
-- Name: arena_playlists_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX arena_playlists_status_idx ON public.arena_playlists USING btree (status) WHERE (status = 'published'::text);


--
-- Name: arena_reactions_arena_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX arena_reactions_arena_idx ON public.arena_reactions USING btree (arena_id);


--
-- Name: arenas_last_played_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX arenas_last_played_at_idx ON public.arenas USING btree (last_played_at DESC NULLS LAST) WHERE (status = 'published'::text);


--
-- Name: arenas_lineage_root_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX arenas_lineage_root_idx ON public.arenas USING btree (root_id) WHERE (root_id IS NOT NULL);


--
-- Name: arenas_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX arenas_owner_idx ON public.arenas USING btree (owner_id);


--
-- Name: arenas_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX arenas_status_idx ON public.arenas USING btree (status) WHERE (status = 'published'::text);


--
-- Name: awards_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX awards_pending_idx ON public.awards USING btree (scope_id) WHERE (recipient_id IS NULL);


--
-- Name: awards_recipient_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX awards_recipient_idx ON public.awards USING btree (recipient_id, recipient_type) WHERE (recipient_id IS NOT NULL);


--
-- Name: awards_scope_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX awards_scope_idx ON public.awards USING btree (scope_id, scope_type);


--
-- Name: combatant_groups_group_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX combatant_groups_group_idx ON public.combatant_groups USING btree (group_id);


--
-- Name: combatants_hof_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX combatants_hof_idx ON public.combatants USING btree (hall_of_fame) WHERE (hall_of_fame = true);


--
-- Name: combatants_lineage_root_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX combatants_lineage_root_idx ON public.combatants USING btree (((lineage ->> 'rootId'::text))) WHERE (lineage IS NOT NULL);


--
-- Name: combatants_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX combatants_name_idx ON public.combatants USING btree (name);


--
-- Name: combatants_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX combatants_owner_idx ON public.combatants USING btree (owner_id);


--
-- Name: combatants_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX combatants_status_idx ON public.combatants USING btree (status) WHERE (status = 'published'::text);


--
-- Name: combatants_wins_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX combatants_wins_idx ON public.combatants USING btree (wins DESC);


--
-- Name: groups_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX groups_owner_idx ON public.groups USING btree (owner_id);


--
-- Name: groups_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX groups_status_idx ON public.groups USING btree (status) WHERE (status = 'published'::text);


--
-- Name: leagues_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leagues_owner_idx ON public.leagues USING btree (owner_id);


--
-- Name: leagues_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leagues_status_idx ON public.leagues USING btree (status) WHERE (status = 'active'::text);


--
-- Name: room_invitations_invitee_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX room_invitations_invitee_idx ON public.room_invitations USING btree (invitee_id) WHERE (status = 'pending'::text);


--
-- Name: room_invitations_room_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX room_invitations_room_idx ON public.room_invitations USING btree (room_id);


--
-- Name: rooms_updated_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rooms_updated_at_idx ON public.rooms USING btree (updated_at DESC);


--
-- Name: seasons_league_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX seasons_league_idx ON public.seasons USING btree (league_id) WHERE (league_id IS NOT NULL);


--
-- Name: seasons_owner_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX seasons_owner_idx ON public.seasons USING btree (owner_id);


--
-- Name: seasons_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX seasons_status_idx ON public.seasons USING btree (status) WHERE (status = 'active'::text);


--
-- Name: users_username_lower_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX users_username_lower_idx ON public.users USING btree (lower(username));


--
-- Name: votes_award_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX votes_award_idx ON public.votes USING btree (award_id);


--
-- Name: votes_voter_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX votes_voter_idx ON public.votes USING btree (voter_id);


--
-- Name: arena_reactions arena_reaction_count_sync; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER arena_reaction_count_sync AFTER INSERT OR DELETE OR UPDATE ON public.arena_reactions FOR EACH ROW EXECUTE FUNCTION public.sync_arena_reaction_counts();


--
-- Name: arena_playlist_slots arena_playlist_slots_playlist_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.arena_playlist_slots
    ADD CONSTRAINT arena_playlist_slots_playlist_id_fkey FOREIGN KEY (playlist_id) REFERENCES public.arena_playlists(id);


--
-- Name: votes votes_award_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.votes
    ADD CONSTRAINT votes_award_id_fkey FOREIGN KEY (award_id) REFERENCES public.awards(id);


--
-- Name: arena_playlist_slots; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.arena_playlist_slots ENABLE ROW LEVEL SECURITY;

--
-- Name: arena_playlists; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.arena_playlists ENABLE ROW LEVEL SECURITY;

--
-- Name: arena_reactions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.arena_reactions ENABLE ROW LEVEL SECURITY;

--
-- Name: arenas; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.arenas ENABLE ROW LEVEL SECURITY;

--
-- Name: awards; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.awards ENABLE ROW LEVEL SECURITY;

--
-- Name: combatant_groups; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.combatant_groups ENABLE ROW LEVEL SECURITY;

--
-- Name: combatants; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.combatants ENABLE ROW LEVEL SECURITY;

--
-- Name: groups; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY;

--
-- Name: leagues; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.leagues ENABLE ROW LEVEL SECURITY;

--
-- Name: arena_playlist_slots public delete arena_playlist_slots; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public delete arena_playlist_slots" ON public.arena_playlist_slots FOR DELETE USING (true);


--
-- Name: arena_reactions public delete arena_reactions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public delete arena_reactions" ON public.arena_reactions FOR DELETE USING (true);


--
-- Name: combatant_groups public delete combatant_groups; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public delete combatant_groups" ON public.combatant_groups FOR DELETE USING (true);


--
-- Name: room_invitations public delete room_invitations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public delete room_invitations" ON public.room_invitations FOR DELETE USING (true);


--
-- Name: rooms public insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public insert" ON public.rooms FOR INSERT WITH CHECK (true);


--
-- Name: arena_playlist_slots public insert arena_playlist_slots; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public insert arena_playlist_slots" ON public.arena_playlist_slots FOR INSERT WITH CHECK (true);


--
-- Name: arena_playlists public insert arena_playlists; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public insert arena_playlists" ON public.arena_playlists FOR INSERT WITH CHECK (true);


--
-- Name: arena_reactions public insert arena_reactions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public insert arena_reactions" ON public.arena_reactions FOR INSERT WITH CHECK (true);


--
-- Name: arenas public insert arenas; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public insert arenas" ON public.arenas FOR INSERT WITH CHECK (true);


--
-- Name: awards public insert awards; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public insert awards" ON public.awards FOR INSERT WITH CHECK (true);


--
-- Name: combatant_groups public insert combatant_groups; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public insert combatant_groups" ON public.combatant_groups FOR INSERT WITH CHECK (true);


--
-- Name: combatants public insert combatants; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public insert combatants" ON public.combatants FOR INSERT WITH CHECK (true);


--
-- Name: groups public insert groups; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public insert groups" ON public.groups FOR INSERT WITH CHECK (true);


--
-- Name: leagues public insert leagues; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public insert leagues" ON public.leagues FOR INSERT WITH CHECK (true);


--
-- Name: room_invitations public insert room_invitations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public insert room_invitations" ON public.room_invitations FOR INSERT WITH CHECK (true);


--
-- Name: seasons public insert seasons; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public insert seasons" ON public.seasons FOR INSERT WITH CHECK (true);


--
-- Name: users public insert users; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public insert users" ON public.users FOR INSERT WITH CHECK (true);


--
-- Name: votes public insert votes; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public insert votes" ON public.votes FOR INSERT WITH CHECK (true);


--
-- Name: rooms public read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read" ON public.rooms FOR SELECT USING (true);


--
-- Name: arena_playlist_slots public read arena_playlist_slots; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read arena_playlist_slots" ON public.arena_playlist_slots FOR SELECT USING (true);


--
-- Name: arena_playlists public read arena_playlists; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read arena_playlists" ON public.arena_playlists FOR SELECT USING (true);


--
-- Name: arena_reactions public read arena_reactions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read arena_reactions" ON public.arena_reactions FOR SELECT USING (true);


--
-- Name: arenas public read arenas; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read arenas" ON public.arenas FOR SELECT USING (true);


--
-- Name: awards public read awards; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read awards" ON public.awards FOR SELECT USING (true);


--
-- Name: combatant_groups public read combatant_groups; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read combatant_groups" ON public.combatant_groups FOR SELECT USING (true);


--
-- Name: combatants public read combatants; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read combatants" ON public.combatants FOR SELECT USING (true);


--
-- Name: groups public read groups; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read groups" ON public.groups FOR SELECT USING (true);


--
-- Name: leagues public read leagues; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read leagues" ON public.leagues FOR SELECT USING (true);


--
-- Name: room_invitations public read room_invitations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read room_invitations" ON public.room_invitations FOR SELECT USING (true);


--
-- Name: seasons public read seasons; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read seasons" ON public.seasons FOR SELECT USING (true);


--
-- Name: users public read users; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read users" ON public.users FOR SELECT USING (true);


--
-- Name: votes public read votes; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read votes" ON public.votes FOR SELECT USING (true);


--
-- Name: rooms public update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public update" ON public.rooms FOR UPDATE USING (true);


--
-- Name: arena_playlist_slots public update arena_playlist_slots; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public update arena_playlist_slots" ON public.arena_playlist_slots FOR UPDATE USING (true);


--
-- Name: arena_playlists public update arena_playlists; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public update arena_playlists" ON public.arena_playlists FOR UPDATE USING (true);


--
-- Name: arena_reactions public update arena_reactions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public update arena_reactions" ON public.arena_reactions FOR UPDATE USING (true);


--
-- Name: arenas public update arenas; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public update arenas" ON public.arenas FOR UPDATE USING (true);


--
-- Name: awards public update awards; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public update awards" ON public.awards FOR UPDATE USING (true);


--
-- Name: combatant_groups public update combatant_groups; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public update combatant_groups" ON public.combatant_groups FOR UPDATE USING (true);


--
-- Name: combatants public update combatants; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public update combatants" ON public.combatants FOR UPDATE USING (true);


--
-- Name: groups public update groups; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public update groups" ON public.groups FOR UPDATE USING (true);


--
-- Name: leagues public update leagues; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public update leagues" ON public.leagues FOR UPDATE USING (true);


--
-- Name: room_invitations public update room_invitations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public update room_invitations" ON public.room_invitations FOR UPDATE USING (true);


--
-- Name: seasons public update seasons; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public update seasons" ON public.seasons FOR UPDATE USING (true);


--
-- Name: users public update users; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public update users" ON public.users FOR UPDATE USING (true);


--
-- Name: room_invitations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.room_invitations ENABLE ROW LEVEL SECURITY;

--
-- Name: rooms; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;

--
-- Name: seasons; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.seasons ENABLE ROW LEVEL SECURITY;

--
-- Name: users; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

--
-- Name: votes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.votes ENABLE ROW LEVEL SECURITY;

--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA public TO anon;
GRANT USAGE ON SCHEMA public TO authenticated;


--
-- Name: FUNCTION increment_combatant_stats(p_id text, p_wins integer, p_losses integer, p_draws integer, p_heart integer, p_angry integer, p_cry integer); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.increment_combatant_stats(p_id text, p_wins integer, p_losses integer, p_draws integer, p_heart integer, p_angry integer, p_cry integer) TO anon;
GRANT ALL ON FUNCTION public.increment_combatant_stats(p_id text, p_wins integer, p_losses integer, p_draws integer, p_heart integer, p_angry integer, p_cry integer) TO authenticated;


--
-- Name: TABLE arena_playlist_slots; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.arena_playlist_slots TO anon;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.arena_playlist_slots TO authenticated;


--
-- Name: TABLE arena_playlists; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.arena_playlists TO anon;
GRANT SELECT,INSERT,UPDATE ON TABLE public.arena_playlists TO authenticated;


--
-- Name: TABLE arena_reactions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.arena_reactions TO anon;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.arena_reactions TO authenticated;


--
-- Name: TABLE arenas; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.arenas TO anon;
GRANT SELECT,INSERT,UPDATE ON TABLE public.arenas TO authenticated;


--
-- Name: TABLE awards; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.awards TO anon;
GRANT SELECT,INSERT,UPDATE ON TABLE public.awards TO authenticated;


--
-- Name: TABLE combatant_groups; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.combatant_groups TO anon;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.combatant_groups TO authenticated;


--
-- Name: TABLE combatants; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.combatants TO anon;
GRANT SELECT,INSERT,UPDATE ON TABLE public.combatants TO authenticated;


--
-- Name: TABLE groups; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.groups TO anon;
GRANT SELECT,INSERT,UPDATE ON TABLE public.groups TO authenticated;


--
-- Name: TABLE leagues; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.leagues TO anon;
GRANT SELECT,INSERT,UPDATE ON TABLE public.leagues TO authenticated;


--
-- Name: TABLE room_invitations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.room_invitations TO anon;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.room_invitations TO authenticated;


--
-- Name: TABLE rooms; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.rooms TO anon;
GRANT SELECT,INSERT,UPDATE ON TABLE public.rooms TO authenticated;


--
-- Name: TABLE seasons; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.seasons TO anon;
GRANT SELECT,INSERT,UPDATE ON TABLE public.seasons TO authenticated;


--
-- Name: TABLE users; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.users TO anon;
GRANT SELECT,INSERT,UPDATE ON TABLE public.users TO authenticated;


--
-- Name: TABLE votes; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.votes TO anon;
GRANT SELECT,INSERT ON TABLE public.votes TO authenticated;


--
-- PostgreSQL database dump complete
--



-- Supabase provides this publication.
ALTER PUBLICATION supabase_realtime ADD TABLE public.rooms, public.awards, public.votes;
