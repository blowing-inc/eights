# Spec: motion for pages, lists and the table

Follows the three stages of [issue 181](https://github.com/blowing-inc/eights/issues/181) and starts from the last of them. The owner asked for the leftovers to be finished. The aim is a site that feels in motion and reacts, not one that is gamified.

## What moves

| Moment | Full |
|---|---|
| **Open a page** | The new page slides in a short way from the right as it fades in. |
| **Go back** | The same, from the left. |
| **Open a combatant from The Cast** | Its portrait travels from the list to its place on the record. |
| **Sort, filter, search or turn a page in a list** | Entries on both lists slide to their new places. New ones fade in. |
| **Someone joins or leaves before play** | The other seats make room or close up. The new seat fades in. |
| **Someone locks in a draft** | Their mark fades in. |
| **The table moves to another round or phase** | The new matchup's cards rise into place together. |
| **A result is undone** | In Brackets the same round reopens, so the cards travel back to where they stood for the vote. In Classic the round is gone and the screen shows what came before, settled. |

Reduced replaces every row with a short fade. Off changes nothing on screen but the state.

## Rules

- The page changes first and is complete at once. Motion then draws it from where things were. No tap, save or update waits.
- Page moves take 250 ms, and lists, seats and rounds 350 ms, however many things move. Only what is on screen moves.
- The header, the room code and the line that says who hosts stay still. A page that arrives brings its own buttons along.
- A result still plays the winner or merger reveal, and nothing else.
- Only a change seen live moves the table. A reload, a reconnect, a waking phone, Review and history appear settled.
- Chat, picks, reactions and edits never move the page.
- A new change replaces a move still running, and ends it where it was going.
- Nothing moves under an open dialog.
- Focus, scroll position and what a screen reader hears stay as they are today.
- Hidden picks and anonymous owners stay hidden. Order and movement must not hint at who locked in what.
- A list keeps its old entries until the new ones arrive, marked busy, instead of blinking to "Loading…". A slow reply to an older sort or search is dropped.

## Where

- **Lists:** The Cast, Players, a player's combatants and the open lobbies on the join page.
- **Seats:** the Classic lobby and submitted draft, and the Brackets lobby and draft.
- **Table:** Classic, Brackets and spectators.

## Out of scope

Sheets and dialogs, the admin pages, the bracket tree, vote totals, sound, arena themes, On fire effects, and any new library, schema change or step for the host.

## Acceptance checks

1. Opening and going back move in opposite directions. A reload and a direct link do not move.
2. Back restores the scroll position and focus exactly as before.
3. A canceled "Discard unsaved changes" moves nothing.
4. The tapped portrait lands on the record. With no portrait, a slow record or a missing one, the page opens normally.
5. Sorting The Cast moves the entries on both lists and never shows an older reply.
6. A join, a leave and a lock-in move the seats once for everyone at the table.
7. A next round, a phase change and an undo in Brackets each move once. An undo in Classic moves nothing. A result plays only its reveal.
8. A reconnect and a woken phone show the current table without movement.
9. Two quick changes end on the newest state with no style left behind.
10. A tap during any move works.
11. Full, Reduced and Off end on the same screen.
12. `test:perf` passes with its limits unchanged.
