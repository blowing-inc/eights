# Eights glossary

Use these terms for the friends-only game. The layer model describes the intended structure. See the [player guide](user-guide.md) for current controls and the [backlog](backlog.md) for proposals.

## Identity and access

- **Guest** — A player with a server-issued session and no username or PIN. A display name or public player ID cannot authenticate a player. The browser keeps the session for up to 30 days.
- **Account** — Register the current guest under a username and five-digit PIN. The identity stays the same. Signing into an existing account from a guest seat links that seat and the guest's creations referenced in the game after verification.
- **Recovery link** — A host-issued, one-use link for a connected guest who has gone offline. It expires after an hour and restores the entire guest identity. The issuing host can revoke pending links and sessions recovered through that game. Registration closes other guest sessions.
- **Spectator** — A viewer who can react during deliberation. Watching gives no draft, vote or host rights. A spectator link does not restore a guest.
- **Admin** — A separate verified administrative session. Admins grant or revoke Super Host status, correct records, set replacement PINs and consolidate guest histories into a registered account.
- **Motion** — A setting in the account menu: Full, Reduced or Off. Each device keeps its own, for guests and accounts alike. It is not a room setting and never affects the game. Until a player chooses, it follows the device's reduced-motion preference.
- **Draft** — Each player's roster in progress. In Classic the UI conceals other drafts and can hide ordinary picks, but room data is readable through the API. In Brackets the server withholds them. Individual award votes have separate database access rules.

---

## Game modes

Mode
  Chosen when the room is created and never changed.

Classic
  The original game. Everyone drafts a roster and each round matches one
  combatant per player. A room without a mode is Classic.

Brackets
  A standalone, cooperative single-elimination game. The table creates one
  field together. See docs/brackets.md. A bracket belongs to no series,
  season or league.

  Field         — the combatants who enter: 4, 8, 16 or 32.
  Stage         — one column of matchups: Opening stage, Last 16,
                  Quarterfinals, Semifinals, Final.
  Round         — one matchup, as in Classic. Numbered in play order.
  Assignment    — a combatant or arena slot someone has to fill.
  The Block     — unfinished assignments the table has offered up. Pass off
                  puts one there. Take on claims it. Only its type shows.
  Submitter     — who filled the slot. Not always the creator.
  Arena pool    — every arena in this bracket. The arena selection rule says
                  how they are dealt.
  Opening       — the announcements before the first round.
  Host review   — the host's private look at the field before the opening.
  Championship review — the finished bracket, still open to correction.
  Publish championship — makes the record, titles and statistics permanent.
  Champion, Co-champion, Runner-up — the only automatic distinctions.
  Part of the champion's lineage — an earlier form on the winning path. It
                  holds no title.
  Revise results, Replay rounds — the two ways to repair rounds after a
                  correction. A revised round is marked Host revision.

---

## Layers

Round
  A single matchup. One combatant per player, one vote, one result. The atomic
  unit of the game.
  End conditions:
    resolved — winner declared, or draw called
    cancelled — no record left; the round did not happen
  Notes:
    There is no "end early" for a round. It either resolves or is cancelled.

Game
  A full session: one draft, one set of rounds played to completion, one room.
  End conditions:
    completed — all rounds played and resolved
    cancelled — no-contest; combatants in this game stay unpublished
  Notes:
    End game early stops an unfinished game and records an early end.
    The host can cancel the room during setup. Deleting a game record
    is an admin correction. Prefer reconnecting or restoring the guest.
    The host can open an optional MVP ballot after the final round.
    Undoing that round also removes the ballot and its credits.

Draw and merge
  Two combatants draw together. With three or more, the host can select
  which combatants tied. Those selected receive draws, or wins when they
  all advance. Other combatants in a partial draw take losses unless the
  result is a merge. A completed merge scores only its parents. A merge
  creates a new form from advancing parents. The chosen primary owner
  controls it. The writer may be the host or the delegated owner.
  Automatic awards count these same wins and losses, so they agree with the
  standings.

Series
  A chain of connected games where champions from each game are enforced entries
  in the next draft, and evolved forms carry forward as the canonical version of
  that combatant.
  End conditions:
    completed — reaches its natural end when the group decides to stop continuing
    ended early — paused mid-chain; can be resumed
    cancelled — no-contest
  Resume behaviour:
    Creates a new game carrying forward prev winners and evolved forms from the
    last completed game in the chain.
  Notes:
    No hard game cap. Runs as long as the group keeps continuing it.

Season
  A set of series with cumulative standings and end-of-season awards.
  Friends aim for a consistent lineup during a season. The table handles
  exceptions. Each series starts with a fresh draft. Players can bring
  combatants back by choice without automatic carryover between series.
  End conditions:
    completed — series_played reaches the declared series_count, at end of a series
    ended early — paused between series; can be resumed
    cancelled — no-contest
  Resume behaviour:
    Creates a new fresh series under the same season_id. No prev winners or
    heritage carryover. series_played increments.
  Notes:
    The series count is declared at season creation but can be closed early
    between series by the season creator. A season cannot be closed mid-series.

  Deferred: "Latest evolutions only" option
    When enabled, a player cannot draft an earlier form of a combatant that has
    since evolved within this season's history. The lock is scoped to the
    season — not global. The current tip form is the only draftable version of
    that character within the season's continuity.
    Status: store the setting at season creation; enforce in a follow-up once
    complexity is assessed.

League
  A named competition spanning multiple seasons. Players can come and go.
  Each season starts fresh. The league preserves participation, cumulative
  standings and combatant careers across seasons.
  End conditions:
    completed — seasons_played reaches the declared season_count, at end of a season
    ended early — paused between seasons; can be resumed
    cancelled — no-contest
  Resume behaviour:
    Creates a new fresh season under the same league. No carryover.
  Notes:
    A league does not close mid-season.

---

## End condition matrix (layer design)

  Layer    | End Early            | Cancel | Resume
  ---------|----------------------|--------|---------------------------
  Round    | No                   | Yes    | No
  Game     | Yes, incomplete      | Yes    | No
  Series   | Yes (between games)  | Yes    | Yes → new game
  Season   | Yes (between series) | Yes    | Yes → new series
  League   | Yes (between seasons)| Yes    | Yes → new season

---

## Resume behaviour (recursive pattern)

Each layer's resume creates a new instance of the layer below it, carrying
forward only what that layer's mechanics define.

  Series resume  → new game, carries forward prev winners and evolved forms
  Season resume  → new series, fresh draft, no enforced carryover
  League resume  → new season, fresh draft, no enforced carryover

---

## Authority

The current game host can confirm a transfer to another human player in the
game. The handoff is recorded. Ownership of the enclosing series, season and
league stays with the existing owners.

  Layer     | Authority
  ----------|------------------------
  Round     | Game host or acting Super Host for progress and resolution
  Bracket   | Current game host for the review, opening, corrections and publishing
  Game      | Current game host for recovery, transfer and ending the game
  Series    | Series owner (usually host of first game)
  Season    | Season owner
  League    | League owner

---

## Room settings

Classic settings. Brackets adds its own in normalizeBracketSettings, in bracketRules.js.

Settings stored on a room at creation. All are booleans unless noted.
Defaults enforced by normalizeRoomSettings in gameLogic.js.

  rosterSize         integer  default: 8     Combatants each player drafts; determines round count.
  spectatorsAllowed  boolean  default: true  When true, a separate spectate link is available in the lobby.
  anonymousCombatants boolean default: false When true, owner names are hidden during voting.
  blindVoting        boolean  default: false The UI hides picker names until all human players pick.
  biosRequired       boolean  default: false When true, players must write a bio before locking their draft.
  allowEvolutions    boolean  default: true  When false, the Evolve option is hidden after wins; winners confirm as-is.
  allowDraws         boolean  default: true  When false, the host cannot declare a draw — only winner confirmation is available.
  allowMerges        boolean  default: true  When false, draws cannot trigger a merge flow even if allowDraws is on.

---

## Combatants

Combatant
  Any named character that enters a game. The atomic story unit of the world.
  Every combatant has a name, a bio, a win/loss record, and may carry lineage,
  tags, group memberships, reactions, and an MVP record. Three creation paths:

  source: 'game'
    Entered by a player at draft time, directly into a draft field. The default
    path. Combatant enters the world through play.

  source: 'created'
    Built in The Workshop before any game. Starts in the owner’s Stash.

  source: 'bracket'
    Written for a Brackets draft. In its maker’s Stash from the moment it is
    submitted, even if the bracket never finishes. Evolutions and merges
    keep source 'game'.

Status
  Every combatant is in one of two states:

  stashed
    Shown in the owner’s Workshop and draft autocomplete. The owner can
    edit or delete it. The underlying row remains readable, unless Brackets
    is keeping it secret.

  published
    Part of the permanent record. Visible in The Cast to all players. Deletion
    is not allowed once published. Un-publishing back to stash is allowed, but
    the combatant's game history remains accessible through completed game
    records regardless of stash status.

Publish-on-game-completion
  When a stashed combatant appears in a completed Classic game, it
  auto-publishes when the final round resolves (or at room close). A completed
  game is a permanent record — a combatant that fought is part of the story.
  Keeping it stashed after the fact would create a gap in The Cast. If the game
  is abandoned before completion, the combatant stays stashed. No
  auto-deletion. Stash is the safe holding state. Undoing the final round
  reverses that round's stats, clears any MVP ballot, and returns any evolution
  or merge form it created to its owner's stash until the replayed final round
  resolves.

The Stash
  The owner's working collection. The UI filters stashed items out of
  public listings. The API allows reading them, except creations that are
  in a bracket unseen or left one that way. Editing and deletion
  still require authority over the creation.

Portrait
  An optional drawing of a combatant, made by its owner in the Eights
  Portrait Editor. Lineage does not pass it on. An evolution or merge starts
  without one.

  Save for later — stores the editable drawing privately.
  Submit — also publishes an image. Every submitted image is kept with its
    time, unless an admin removes it.
  Draw portrait / Done — in a Workshop form or draft slot, the drawing is held
    on this device and submitted once its combatant is saved or locked in.
  Then / Now — a resolved round shows the image from that time (Then) and can
    switch to the current one (Now).

Bio History
  Every bio edit appends the previous bio to bio_history with a timestamp and
  the userId/name of who made the change. The bio log is visible as a
  collapsible section on the combatant detail page — reverse-chronological, no
  diffs, no rollback UI. A combatant whose bio has mutated across games is
  itself a story. The log IS the narrative artifact. Stashed combatants can be
  edited freely; published combatants require a one-step confirm on bio save.
  Each save names the version it started from. If the name, bio or log has
  changed since, it is refused and the writer keeps their words.

Lineage / Evolution
  When a combatant wins a round, the owner (or host) may evolve them into a
  variant: a new combatant with a new name and optional new bio. The variant
  carries lineage metadata linking it back to its ancestor chain.

  lineage fields (on the combatants table):
    rootId     — id of the original combatant at the start of the tree
    parentId   — id of the immediate predecessor
    generation — 0 = original, 1 = first variant, 2 = second, etc.
    bornFrom   — permanent narrative record of what caused this evolution:
                   { opponentName, opponentId, roundNumber, gameCode, parentName }

  bornFrom is required at creation — it is the lineage link that powers
  evolution story display. Never omit it.

  Undoing a round keeps the form it made as a stashed record, but the form leaves
  the family tree. It is not part of the story unless a round in its game made it.

  Evolution uniqueness: the proposed variant name must not already exist in the
  combatants table (case-insensitive). Evolution must produce a novel entry.

Heritage Chain
  The series-level carryover mechanism. When a series resumes, champions carry
  forward as enforced draft entries. If a champion has since evolved, their
  current tip form (the latest variant in the lineage) is the canonical version
  that carries forward — not the form that won the previous game. buildActiveFormMap
  handles this substitution at draft time.

Ephemeral Tags (system-derived, not user-applied)
  Computed from recent match history. Not stored. Not permanent. Displayed as
  badges on combatant cards when the condition is active.

    On fire     — won 3+ rounds in a row. Badge shows count if streak extends (4+, 5+, …)
    Cold streak — lost 3+ in a row
    Trapper     — flag for a successful trap combatant record

Achievement Superlatives
  Narrative distinctions derived from a combatant's all-time match history.
  Examples: "beat X opponents", "survived Y games". Not displayed on the small
  card — visible on the combatant detail page only. Specific superlatives
  defined once the stat system has enough data to draw from.

Story
  A combatant's career in a few lines on its detail page: its debut, its best
  run, how that run ended and any current run. Worked out from round records on
  each visit. Never stored.

    Debut — the first round with a result.
    Run   — two or more round wins in a row, across Classic and Brackets games.
            A shared win counts. A draw or a loss ends it. A run belongs to one
            form and does not carry on through its evolutions.

---

## Tags

Tags
  Free-form labels applied to combatants, arenas, and groups. Lowercase, no
  special characters, spaces allowed. Not required — no friction for quick
  games. Displayed as chips/badges on cards and detail pages. Applied at
  creation or edit time with autocomplete suggestions and free-form fallback,
  keeping tags coherent without blocking creativity.

  Tag spaces are independent per entity type (combatants, arenas, groups) for
  now. Revisit unified cross-entity search if that becomes wanted.

  Super Hosts can merge duplicate tags across all affected records after the
  fact — e.g. "spooky" + "spoooky" reconciled globally.

---

## Arenas

Arena
  An optional context for a fight: name, description (the setting, the vibe,
  the absurdity), and optional house rules in free text. Not enforced by the
  app — narrative flavour and a prompt for the players.

  Arenas attach at the round level. Every round knows its arena. The room
  carries no arena of its own. Delivery mechanisms (single arena for the whole
  game, playlist, random from pool) all write to the same field on the round —
  there are no special cases at read time.

  Arenas follow the same stash/publish lifecycle as combatants and groups.
  Publish-on-game-completion applies: a stashed arena used in a completed
  Classic game auto-publishes when the final round resolves (or at room close).

  Story record: arena data is denormalized into the round at the time it is
  assigned. If the arena is later edited or a variant is created, the round
  record still shows what the arena was when that round was played.

Likes and dislikes
  Players can like or dislike an arena after playing in it. Running count
  visible on the arena detail page. All arenas remain permanently selectable.
  Enough dislikes relative to likes (threshold TBD) soft-removes the arena
  from curated preset pools. The record stays. No arena is deleted.

Preset pools (for random selection)
  standard        — general-purpose arenas
  wacky           — high chaos / absurdist
  league          — arenas suited for a series home venue (a recurring location)
  weighted-liked  — community-driven; arenas with enough dislikes are suppressed
                    from this pool automatically
  Presets are compiled through play and curated by Super Hosts.

Arena delivery modes (set at lobby time)
  single          — host selects one arena; every round in the game plays on it
  playlist        — an ordered set of arenas assigned round-by-round (see Arena
                    Playlist below); cycles if playlist is shorter than round count
  random-pool     — each round draws randomly from a chosen preset pool; previous
                    arenas from the same series can optionally be excluded

Arena Lineage / Evolution
  When arena evolution is enabled (lobby setting, off by default), the host may
  evolve the current arena after any round resolves. Evolution is a post-round
  action available to the host before advancing to the next round, alongside
  combatant evolution and draw/merge.

  The evolved form replaces the arena for all subsequent rounds in the game. In a
  playlist it takes only its own slot, so the other arenas still play. Previous
  rounds keep their snapshot of the form that was active when they were played —
  forward only, never retroactive.

  The original arena and all variants remain independently selectable in The
  Archive at any point. No heritage enforcement — unlike combatants, an evolved
  arena is not required anywhere. It is a creative record, not a mechanical
  constraint.

  Host authority: the host of the game triggers evolution regardless of who
  created the original arena. Original creator ownership does not gate this
  action — the arena's story belongs to the games played in it.

  lineage fields (on the arenas table, mirrors combatants):
    rootId      — id of the original arena at the start of the tree
    parentId    — id of the immediate predecessor
    generation  — 0 = original, 1 = first variant, 2 = second, etc.
    bornFrom    — round pointer: { gameCode, roundNumber, seriesId (nullable) }

  bornFrom is intentionally minimal. The bio and update history tell the story;
  the round pointer is the anchor. No opponent equivalent needed.

  Update history display: arena detail page shows a unified timeline —
  original creator, bio edits (author + timestamp), variant births (round
  pointer). Clicking a variant shows its bio as authored at that moment.

Arena Playlist
  A named, ordered collection of arenas used to deliver one arena per round
  across a game. Distinct from Groups — a playlist is a delivery mechanism for
  arenas, not a narrative collective. Created and managed in The Workshop.

  Playlists follow the same stash/publish lifecycle as all other Workshop
  objects. A host can select a playlist at lobby time instead of a single arena
  or random pool.

  Arenas and combatants can be linked through shared tags. A playlist of
  "underwater" arenas pairs naturally with combatants tagged "underwater" — the
  connection is surfaced narratively, not enforced mechanically.

  If a playlist is shorter than the number of rounds, it cycles. If an arena in
  a playlist evolves mid-game, the evolved form takes that slot going forward.

Deferred: "Tim's house but it's Christmas" case
  Editing an arena's description or rules for a one-off session without
  permanently altering the original requires a decision: fork, one-session
  override, or a separate "this session only" field. Don't build until resolved.
  Arena evolution (above) partially addresses this — evolving in-session creates
  a permanent variant rather than a temporary override. Whether that is
  sufficient or whether a true ephemeral override is needed remains open.

---

## Groups

Group
  A named collective that combatants can belong to. Zero or multiple groups per
  combatant. Examples: "Clown School", "Local Cryptids", "Cursed Object Hall of
  Fame". Groups accumulate history across games, not just within one.

  Groups follow the same stash/publish lifecycle as combatants and arenas.
  A group's record is derived from the aggregate wins/losses of all its members
  — not stored separately.

Why groups matter for the story
  When two members of the same group face off, that's a narrative event — a
  civil war, a betrayal, a family feud. The app surfaces it in the round view
  and ticker.

Group lifecycle rules
  Either the combatant owner or the group owner can create the membership link.
  When a combatant evolves, the variant inherits group memberships — the variant
  is the same character continued.
  The UI filters out stashed memberships for other players. A combatant's
  group list only shows published groups to others.
  When a stashed combatant is deleted, all combatant_groups rows for that
  combatant are removed.

Display
  Group badges on combatant cards and detail pages.
  Round view: "civil war" or "group rivalry" flag when both combatants share a group.
  The Cast group view: members, combined record, most decorated member.

---

## Super Hosts

Super Host
  An admin designates a trusted account as a Super Host. To assist in a
  game, that person must be playing in it. After 60 seconds without a host
  heartbeat, the first eligible player to claim assistance can run rounds
  and resolve votes. Players and spectators can see who is acting.

  The current game host retains the game. Assistance ends on host return,
  loss of eligibility or 30 seconds without a helper heartbeat. Assistance
  grants no power to kick players, force an incomplete draft, end or cancel
  a game, transfer hosting, or close or transfer a series, season or league.
  Admin corrections require separate admin access.

  Separate curation rights include merging duplicate tags, editing
  published combatant tags and Hall of Fame status, managing eligible
  group memberships and updating arena tags and pools. These do not
  authorize arbitrary owner edits or administrative corrections.

---

## Awards

Awards
  Recognitions granted at the conclusion of a game, series, or season. Two
  types: automatic (computed from existing data) and voted (nominated and
  balloted by players). Awards are permanent record — they accumulate on
  combatants and players across their lifetime. Awards do not affect gameplay
  mechanics — they are narrative and historical distinctions only.

Automatic Awards
  Computed from existing data at the close of a game, series, or season. No
  nomination or ballot required. Calculated and assigned immediately on close.
  Corrections require admin access. Full list
  defined per layer in the awards spec in 1.x.x_design.txt.

Voted Awards
  Use a nomination phase and protect individual picks until resolution. Eligible
  voters are the players who participated in the game, series, or season being
  awarded. All voted awards share a single voting engine with configurable scope
  — the nomination pool, voter pool, and trigger vary by award but the mechanics
  are identical. See Voting Engine.

Voting Engine
  The single shared system powering all voted awards across every layer.
  Configurable parameters: nomination pool, voter pool, trigger event, and
  resolution behavior. Used for MVP (game level), series awards, season awards,
  and eventually league awards. Built once in 1.3.x, reused at every layer.
  Core mechanics:
    Any eligible voter may nominate one entry from the nomination pool, or abstain.
    The database fixes the voter list when the ballot opens. A verified guest
    link moves the existing seat and its lock to the registered account.
    Individual award picks are private until the ballot resolves. Ordinary
    matchup picks use the room's blind voting display setting.
    Live status visible to all: count of players who have locked in, names
      shown, picks hidden. Mirrors ConnectionStatus pattern.
    Resolution paths:
      Clear winner → auto-awarded, no prompt
      Tie after all players lock in → tiebreak runoff between tied nominees
      Runoff deadlocks or authorized closer ends runoff → co-award, auto-resolved
      Authorized closer ends nominations early → resolve with current votes, ties auto co-award
    Co-awards are valid at every layer — no special distinction, each recipient
      gets full credit.
    The game host or acting Super Host can close an MVP ballot early. The
    series or season owner can close that layer's ballots early. If everyone
    abstains, the ballot closes without naming a recipient.

MVP
  A voted award at the game level. Recognizes the most valuable or memorable
  combatant of a single game. The host can open the ballot after the final round. Nomination pool: round winners by default, full game roster
  available as secondary for memorable losers. Recorded on the combatant's
  mvp_record with game code, vote share percentage, and co-MVP flag. Displayed
  on combatant detail page in The Cast. Undoing the last round also removes
  that game's MVP ballot and credit.

Bracket awards
  Optional ballots after the final, before publication: Most Memorable
  Combatant, Most Memorable Round and Favorite Arena. Champion and Runner-up
  are automatic. All of them stay provisional until the championship is
  published.

Hall of Fame
  A permanent distinction available to any published combatant, independent of
  awards cycles. First pass: granted by Super Host induction with an optional
  induction note. Future pass: granted by league-level voted award. Inducted
  combatants receive a permanent badge on their Cast entry. Induction is
  recorded with date, Super Host name, and optional note. Removal is possible
  via Super Host as an escape hatch — the induction record is preserved even
  after removal, consistent with the Data Conservative principle.

---

## Canonical destination names

The Chronicles
  The sequential record of everything that happened. Contains games, series,
  seasons, and leagues in the order they occurred. Used to relive a specific
  game, continue a series, review standings, or reconstruct the story of a
  season. The name implies ordered narrative — sequences of events, exactly
  what you find. Replaces "Battle History." Home screen nav destination.

The Archive
  The world-browsing destination. Contains The Cast, Groups, Arenas, and Tags
  under one roof with unified search across all entity types. Used to explore
  the accumulated world the games have built — who fought, where they fought,
  what groups they belonged to, what tags connect them. Replaces the unnamed
  "Compendium" placeholder. Home screen nav destination.

The Cast
  The permanent record of every combatant who has ever performed in a game.
  Lives inside The Archive as its primary tab. Every combatant has an entry —
  bio, stats, lineage, group memberships, reactions, MVP record, evolution
  history. Searchable and filterable by tag, group, and player within The
  Archive. Replaces "Bestiary."

The Workshop
  The creation space for logged-in users. Combatants, groups, and
  arenas are made here before they enter the world. Items live in the Stash
  until published or until a completed game auto-publishes them. Replaces "The
  Forge." Home screen nav destination.

The Fight Card
  Flavor name for the draft screen — the game-flow moment when players assemble
  their roster before a game begins. Not a home screen nav destination. Appears
  as atmospheric naming on the draft screen itself. A fight card is the official
  pre-event document listing every participant — which is exactly what the draft
  produces. Cosmetic copy only. Draft screen component names and internal
  references unchanged.

Home screen nav (canonical):
  Create a room
  Join a room
  The Chronicles
  The Archive
  The Workshop

---

## Retired terms

  "battle"       → use "round" (single match) or "game" (full session)
  "tournament"   → use "game" or "series"
  "Bestiary"     → UI destination retired. Replaced by The Cast (primary tab inside The Archive)
  "Battle History" → UI destination retired. Replaced by The Chronicles
  "The Forge"    → UI destination retired. Replaced by The Workshop

---

## Canonical progression

  round → game → series → season → league
