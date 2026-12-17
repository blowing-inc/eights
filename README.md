# ⚔️ Eights

> The game of improbable battles.

Each player secretly drafts a roster of combatants — fictional characters, inside jokes, real people, abstract concepts. Reveal them one round at a time, vote, and the host picks the winner. Everything that happens is saved permanently: combatants, winners, reactions, chat, evolutions. The goal isn't just to win — it's to end up with a record of something that happened between real people that you can read back years later and still laugh.

---

## Stack

- **Vite + React** — frontend
- **Supabase** — persistent storage (Postgres, free tier is plenty)
- **Cloudflare Workers** — static assets and single-page app routing

---

## Local setup

Use Node 24.22.0 or later in the 24.x line and Docker Desktop. The tested version is in `.nvmrc`. See [Supabase setup](supabase/README.md) for the fresh installation and isolated service checks. Existing development databases with the previous migration history need a separate empty project to use this baseline.

### 1. Install from the lockfile

From the repository root run `npm ci`.

### 2. Start local Supabase

Set a local `ADMIN_PIN` in the ignored `supabase/functions/.env` file before starting if you need admin actions. Run `npm run supabase:start`. Get the local API URL and anon key from `npx supabase status`. Keep admin and service keys out of the frontend.

### 3. Set up environment variables

```bash
cp .env.example .env.local
```

Edit `.env.local` and fill in your values:

```
VITE_SUPABASE_URL=http://127.0.0.1:54321
VITE_SUPABASE_ANON_KEY=your-anon-key-here
```

### 4. Run locally

```bash
npm run dev
```

Open [http://localhost:5173](http://localhost:5173).

---

## Cloudflare Workers

The Cloudflare Vite plugin builds Eights as a single-page app with static assets. `cloudflare.config.ts` defines the Worker name, compatibility settings and fallback routing. Build output and local state live in the ignored `.cloudflare/` directory.

- Run `npm run preview` to build and serve locally. Open a room link and refresh it to check routing.
- Run `npm run deploy:check` to build and validate the deployment without uploading. CI runs the same check with `--prebuilt` after building.
- For a future release, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in the build environment. Both values ship to browsers. The CI build reads the matching GitHub Actions secrets.
- Before publishing, verify the Cloudflare account, the `eights` Worker name and the intended domain. Check the shared `blowing-inc/team-play-city-infra` configuration for any existing Pages or DNS mapping for `eights.team-play.city`. The local build does not configure the domain.
- Only when ready to publish, authenticate the Cloudflare CLI and run `npm run deploy`. This runs `cf deploy`, including the Vite build. This repository's CI does not publish.

---

## How to play

### Accounts vs. guests

You can play as a guest by just entering a name. Guests work fine for a single session on one device. Create an account (tap the user icon) to keep your history, open lobbies, and combatants tied to your identity across devices. The host especially should be logged in — if the host loses their session, no one can advance the game.

### Creating a room

Tap **Create a room** and configure your settings:

| Setting | What it does |
|---|---|
| Roster size (3–12) | How many combatants each player drafts; determines the number of rounds |
| Allow spectators | Lets people join via a separate link to watch without playing |
| Anonymous combatants | Hides owner names during voting — useful for unbiased picks |
| Blind voting | Individual votes are hidden until everyone has submitted |
| Bios required | Every combatant must have a bio before the draft locks |

Share the 4-character room code or copy-link buttons to invite players and spectators.

### The draft

Each player fills in their roster privately. Drafts are auto-saved — close the tab and come back, your progress is still there. Lock in when done. No one sees anyone else's combatants until the first round begins.

The host sees a readiness tracker and can **force-start** if most players are ready and someone has gone quiet.

### Battle rounds

The host starts each round. All players vote on the matchup, then the host:
- **Confirms a winner** — locks the result, advances to the next round
- **Declares a draw** — both combatants recorded as draws, no winner
- **Evolves the winner** — see Evolution below
- **Undoes the last round** — available as long as the next round hasn't started

### Evolution

When a combatant wins, the host can evolve them instead of just confirming. The host (or the combatant's owner, if the host delegates) writes a new name and optionally rewrites the bio. The original combatant is preserved exactly as-is. The evolution is recorded permanently: who evolved from whom, who they beat, which game it happened in.

In a series, the evolved form becomes the owner's required pick in the next draft.

### Series play

After a completed tournament, the host can **Continue series** — a new draft with the same players, with evolved champions carried forward as required picks. Series games are grouped together in history with combined standings.

### The Bestiary

Once a tournament completes, all its combatants are published to the global Bestiary — a permanent record of every combatant across all games, searchable by name, bio, or player. Evolved variants show their full lineage: what they evolved from, who they beat, and when.

### Dev mode

Tap **🧪 Dev mode** on the home screen to run a solo game with two bot players. Bot votes don't count — you confirm winners yourself. Good for testing.

---

## Project structure

```
eights/
├── src/
│   ├── App.jsx           # Router, session management, top-level state
│   ├── gameLogic.js      # Core game logic: rounds, draft, bots, series standings
│   ├── lineage.js        # Combatant ancestry, active-form resolution, evolution story
│   ├── awards.js         # Superlatives and computed achievements (read-only)
│   ├── narrative.js      # Ticker messages and player-facing flavor copy
│   ├── adminLogic.js     # Admin operations (unit-tested)
│   ├── supabase.js       # Supabase client + storage helpers
│   ├── export.js         # Data export utilities
│   ├── main.jsx          # React entry point
│   ├── index.css         # Global styles + CSS variables (light/dark)
│   ├── screens/          # Full-screen React components
│   └── components/       # Shared UI components
├── supabase/
│   └── migrations/       # Fresh Supabase installation
├── public/
│   └── sword.svg         # Favicon
├── .env.example          # Copy to .env.local and fill in your Supabase keys
├── index.html
├── cloudflare.config.ts  # Worker and SPA configuration
├── vite.config.js
└── package.json
```

Game logic is split across pure modules with no Supabase imports, no React, no side effects — all unit-testable in isolation. `gameLogic.js` owns core state transitions; `lineage.js` owns evolution and ancestry; `awards.js` computes achievements without mutating; `narrative.js` generates all player-facing copy. React components in `screens/` handle display and interaction only.

---

## Running tests

```bash
npm test
```
