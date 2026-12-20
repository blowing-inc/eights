# Brackets

Design draft for the second way to play Eights. The app keeps its name. The host chooses the mode in **Create a room**. Neither mode needs a trip through the Users Lounge.

## Choosing a mode

Proposed room setup copy, with the current mode selected by default:

- **Classic** — Everyone sends one combatant into each round.
- **Brackets** — Build a field together. Fight head-to-head, evolve or merge until one champion remains.

“Classic” is a working name. “Volley” is an alternative if we want the image of everyone firing at once.

## Collective draft

Players fill one shared field and a pool of 8–10 arenas. Divide combatant slots evenly among the players, then give one extra slot each to randomly chosen distinct players until the field is full. Divide arena slots the same way. With six players, 16 combatants and eight arenas, everyone submits two combatants and one arena. Four players get an extra combatant slot and two get an extra arena slot. Keep those assignments across refreshes.

Encourage new creations and offer the same autocomplete as Classic, including published combatants and the player's own Workshop Stash. Selecting an existing combatant uses the same record. The creator keeps ownership across modes, even if someone else submits the entry. Record who submitted it separately.

Once the field is ready, shuffle all combatants into the opening slots completely at random. Two creations by the same person can face each other immediately. No seeding, creator protection or host rearrangement. Everyone stays involved in voting and deliberation even after their last entry loses.

## A game with 16 combatants

For this draft, one room holds one game. A **stage** is a column of the bracket. Each head-to-head matchup is one **round** in the game record. This keeps a single result, arena and history entry together.

| Stage | Combatants | Rounds | Arena assignments with a pool of eight |
| --- | ---: | ---: | --- |
| Opening | 16 | 8 | All eight in random order |
| Quarterfinals | 8 | 4 | Four distinct arenas from the original eight |
| Semifinals | 4 | 2 | Two distinct arenas from the original eight |
| Final | 2 | 1 | Any one of the original eight |

Show the bracket and known opponents as soon as they're set. **Reveal each arena only when its round starts.** Knowing the pool and deducing the last unused arena is fair play. A returning player sees the same reveals as everyone else.

## Advancement and evolution

Every resolved round produces exactly one advancing combatant, or the champion in the final. A tied vote can lead to discussion, but a draw cannot be the result.

- **Win.** The winner can advance unchanged or evolve after the victory. The new form takes the next slot and can evolve again after another win.
- **Merge.** The two opponents can become one new form and advance together as a single entry. Make this available directly, since Classic's draw flow doesn't apply. Preserve both parents, the primary owner and the writer. The merged form can evolve or merge again.
- **Arena evolution.** After the round, the arena can change too. Preserve the arena as played and the form it became. Proposed rule for Brackets: update that arena's slot in the pool. Its evolved form appears the next time the slot is drawn, without displacing unrelated arenas or resetting the shuffle.

For example, if the library floods in the opening round, the quarterfinals might draw the Flooded Library or miss it entirely. The opening round still shows the original library and how it flooded.

## Arena shuffle

- **Shuffle each stage** (proposed default). Start every stage with the full pool, shuffle and deal one arena per matchup. An arena can return in the next stage even if it wasn't in the previous one.
- **Use the whole deck** (optional). Shuffle once and keep dealing across stages. Reshuffle only when the deck runs out. With ten arenas, the opening uses eight. The quarterfinals use the two remaining arenas, then two from a fresh shuffle. Proposal for a mid-stage refill: skip arenas already used in that stage until the next stage so all four stay distinct.

Keep the assignments when someone refreshes, the host reconnects or a result is undone. A replay should show the arena the table actually saw.

## The Cast and The Chronicles

Add **Brackets entered** to the existing combatant record. For each appearance, show the furthest stage reached, distinguish a finalist from the champion and link to the bracket in The Chronicles. Show awards, accolades and superlatives alongside that history. A friend should be able to follow the champion back through every opponent, arena, evolution and merge.

Open scoring question: if two entries merge in a quarterfinal and win the bracket, what appears on each parent's record? Preserve the full path regardless of how championship credit is assigned. Also open are supported field sizes, byes and the first set of superlatives.

## Scope

Classic and Brackets share creations, guest and account identities, and the same Workshop and Cast. The Users Lounge is a separate proposal for collecting one-of-one cards based on existing combatants and playing games with those decks. Neither drafting nor ownership in Brackets depends on cards.

## Next design pass

Write a playable walkthrough and a proposed implementation sequence. Keep open decisions separate from agreed rules. Use six players, 16 combatants and ten arenas to exercise uneven contributions and a deck refill.

1. Follow the host, a guest and a spectator from room creation through the final and back into The Chronicles. Show what each can see and do. Include a player leaving mid-draft and two submissions of the same combatant.
2. Trace an evolution, a merge, an evolved arena returning and a final decided by a merge. Show the resulting Cast records. Recommend how to credit each form without counting a single entry twice.
3. Walk through a lost connection, host assistance and undo. Check that reconnecting never rerolls the field or reveals a future arena. Explain how to keep future assignments hidden given that clients can read room data.
4. Compare the walkthrough with Classic. Identify the places where the current code assumes one combatant per player, a fixed round count or a draw before a merge. Propose the smallest playable slice and regression checks for both modes.

Keep this pass to design and code inspection. Leave implementation, migrations and a general framework for separate work.
