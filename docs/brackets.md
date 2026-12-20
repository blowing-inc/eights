# Brackets

Design for a standalone, cooperative game in Eights. Players create the field together and decide what happens. The combatants compete. Everyone at the table can keep voting after their last creation goes out.

## Create a room

The host chooses **Classic** (the default) or **Brackets**. Set options in the lobby before drafting.

| Setting | Brackets |
| --- | --- |
| Field | 4, 8, 16 (default) or 32 combatants. No byes. |
| Arenas | Default to half the field. Choose fewer, down to one evolving arena, or more. Mix new arenas, existing favorites and Arena Playlists. |
| Arena selection | Shuffle each stage by default, exhaust the deck or draw at random. |
| Reveals | Announce the field by default or reveal opponents as they meet. Independently show or hide the arena pool. |
| Classic options | Keep public lobbies, spectators, bots, anonymous combatants, blind voting, required bios, combatant evolution, arena evolution and merges. |

The field size replaces individual roster size. There is no ordinary draw setting. A **stage** is one column of matchups in the bracket. Each matchup is a **round** in the game record. With 16 entries, play eight opening rounds, four quarterfinals, two semifinals and a final.

## Collective draft

The host chooses **Start Draft** to lock the participants and deal assignments. Divide combatant slots evenly and randomly give one extra to each of as many distinct players as needed. Repeat independently for arena slots. Keep both deals across refreshes.

With six players, 16 combatants and ten arenas, everyone gets two combatants and one arena. Four players get another combatant. An independent draw gives four players another arena. A player can get both extras.

Encourage fresh creations. Reuse Classic's combatant autocomplete, including published entries and the player's own Workshop Stash. Offer equivalent arena search and Playlist selection. A Playlist supplies arenas to the pool and the chosen shuffle rule controls their order. Selecting an existing creation keeps its identity and owner. Record the submitter separately.

### The Block

- **Pass off** offers an unfinished assignment to the table. **Take on** claims it. Allow both combatant and arena assignments. Keep the total number of slots fixed.
- Resolve a claim in one server operation. If two people try at once, exactly one gets the assignment. Show the other that it was taken and refresh the list. A retry or refresh must never duplicate a slot.
- When someone leaves the draft, keep submitted work and put unfinished assignments on the Block. The host can take them on. A disconnected phone alone doesn't surrender an assignment.
- Proposed privacy rule: show the type of assignment on the Block and keep unfinished text with its author. A new claimant starts with a blank prompt.

### Host review

Keep submissions secret from other players during drafting. The host can inspect the whole field privately and veto a submission for any reason, including two concepts that feel too similar. Show names, portraits and bios together for comparison. Return a vetoed slot for a replacement, with the Block available if needed. A veto affects this bracket only.

Reject the same saved combatant ID twice anywhere in the field, including simultaneous submissions. Give the second player a chance to replace it without revealing another draft. Distinct variants or similar names are for host judgment. Once every slot is filled and approved, shuffle the field once, completely at random. Two creations from the same person can meet immediately.

## Opening ceremony and play

In the standard opening, announce the combatants, announce the arenas, reveal the pairings, then start the first round and reveal its arena. Build anticipation without requiring animation to play.

- **Reveal opponents as they meet** keeps opening slots concealed until each matchup starts. Show known winners as they advance. Never hide a previously revealed combatant again just because a new stage begins.
- **Hidden arena pool** skips the arena announcements. With either pool setting, reveal the assigned arena only when its matchup starts. Deducing the last arena is fair play.
- **Anonymous combatants** hides creator attribution until elimination, with the champion revealed at the end. This is separate from hiding the combatant itself. Host review is the private exception.

Play top to bottom, finishing each stage before starting the next. Favor two sides converging on a central final where the display permits. Keep the same play order on narrow screens. **View Bracket** is available throughout play without discarding a pick or unfinished writing. Spectators follow the same reveals and can react without voting. A reconnect restores what the table has seen.

## Arena deck and evolution

| Rule | How to draw |
| --- | --- |
| Shuffle each stage | Shuffle the full pool at the start of each stage. Deal without replacement, refilling if the stage needs more arenas than the pool holds. |
| Exhaust the deck | Keep dealing across stages. Shuffle the full pool only when exhausted. With ten arenas and 16 combatants, the quarterfinals use the last two and then two from a fresh deck. |
| Pure random | Draw independently from the full pool every round. |

Let the cards fall where they may. Consecutive appearances are valid, including across stages and refills. Keep slot assignments through refresh, reconnect and corrections.

The host can evolve the current arena or delegate the writing to any participating player. Allow one evolution per use, during that round only. Past rounds keep the arena as played and the story of its change. Replace just that slot in the pool for future draws. Evolution neither resets the deck nor grants an extra draw.

If the library floods in the opening round, the next draw of that slot brings back the Flooded Library. It can evolve again during that appearance. The original library remains in the opening round.

## Decisions and advancement

All participating players can vote, including for their own creations. The table deliberates and the host decides. A tied vote doesn't force a particular result. The host can call another vote, choose a winner or resolve a draw through a merge.

- **Win.** Advance unchanged or evolve, including after the final. An evolution stays with the original owner even when someone else writes it.
- **Draw and merge.** When enabled, resolve a draw directly as a merge. No tied vote is required. The host picks the primary owner. Preserve both parents and the writer. Allow repeated evolution and nesting, even a champion descended from the whole field.
- **Keep play moving.** Preserve host writing, delegation and the option to take back stalled requests. If merges are off or a merge falls through, the host must choose one winner before advancing.

Every pre-final round produces exactly one next entry. In the final, a merge or evolution can itself produce the champion. A **standalone draw in the final** remains an open exception. Decide whether it names co-champions or leaves the title vacant before adding it.

**Absorption** is a story the table can tell now. A winner can evolve with a defeated opponent's powers, or a merge can emphasize the dominant parent through its name, bio and chosen owner. Classic credits both merge parents with a round win. Primary ownership doesn't mark a winning parent. Keep the two actions simple for now. Revisit a distinct result only if players need both recorded ancestry and a single victorious parent.

## Play by post and corrections

A bracket can last several evenings. Return to the current round, assignments, pending writing and votes without rerolling anything. Let the host move past stalled work deliberately. An early end preserves the partial record without a championship, runner-up credit or closing awards. The host or an admin can reopen it later. Ordinary pauses need no early end.

Until the host publishes the championship, the host can correct **any** earlier round. Publication closes ordinary editing. Preserve the existing admin correction path for published history.

### Proposed correction flow

1. Preview the consequences before confirming. A spelling correction can leave the matchup intact. A changed winner can change later entrants, lineage, picks, results and awards.
2. Trace dependencies through both bracket slots and evolved arena slots. Preserve unaffected results and the original deal. Retain superseded history separately and remove its effects from active records and statistics.
3. Reopen only invalidated matchups in play order. Retain discussion and reactions with the matchup they described. Never apply old votes to a different pair. Reject stale submissions from devices still showing the old matchup.

For example, during quarterfinal two the host discovers the wrong winner advanced from opening round one. If that winner already played quarterfinal one, reopen that quarterfinal with the correct entrant. Keep quarterfinal two intact unless it depends on a changed arena or another affected result. Resume it after the repair. Do not use correction to add retroactive arena evolutions.

## Championship and history

Show the final form's portrait, name, bio, creator and contributors, the completed bracket, opponents, arenas, reactions, evolution and merge history. Link the path in The Chronicles from each appearance in The Cast.

- **Automatic distinctions** are Champion and Runner-up only. In an ordinary final the defeated finalist is runner-up. Proposed rule for a merged final: the merged form is champion and neither parent is runner-up.
- **Optional votes** are Most memorable combatant, Most memorable round and Favorite arena. No additional superlatives. Keep creator recognition modest.
- **Career** shows overall statistics and separate Classic and Brackets breakdowns. Include brackets entered, round wins, finals reached, championships, best finish and each appearance's actual stage. Count each form only as far as it went.
- **Part of the champion's lineage** links ancestors to the winning path without granting them titles. If Steve wins and evolves into Steve with an Eye Patch, only Steve with an Eye Patch is champion. If two quarterfinalists merge, their records stop at the quarterfinal even if the merged form wins the final. Credit creators and contributors on their profiles without turning their participation into a competition.

**Next Game** starts a fresh standalone bracket. No automatic carryover, rematch roster, series, season or league. Old favorites are always available through the usual pickers. The Users Lounge is a separate idea for collecting one-of-one cards based on existing creations.

## Next design pass

- Walk a host, a guest and a spectator through both reveal styles. Specify what remains private on the server given that Classic room data is readable through the API.
- Resolve Playlist contributions to quotas, championship draws and the consequences of edits that change later arena history. Test the proposed correction flow against a bracket with a nested merge and a pending delegated evolution.
- Map Classic assumptions in the current code, including one combatant per player, the host-only arena editor, round count and draws before merges. Propose a small playable slice and regression checks for both modes. Keep implementation, migrations and a general framework for separate work.
