# Pre-playtest bug hunt

Classic and Brackets were played by scripted players at phone size (390 × 844) against a local Supabase stack. No new features. The aim is a Classic table where several people can act at once without alarms.

## Problems found

Problems 1 to 4 were reproduced on `main` (a2591b3) and on the open work (`181-merger-reveal`, PR 194). None of the open PRs fixes them.

| # | Problem | Where |
|---|---|---|
| 1 | When players act at the same moment, only one save is kept. The others see a red "Could not confirm the save" alarm. It affects joining, draft autosave, locking a roster, chat and reactions. With four players, one of four chat messages was saved. In a 55-second draft with five players typing at a human pace and 60 ms of added delay, 4 of 40 autosaves failed. | Read, change and save in `DraftScreen`, `VoteScreen`, `JoinRoom` and `SpectateScreen` |
| 2 | If the host asks a player to name a merge and then transfers the game to that player, nobody gets a form, a skip or a result button. The only way on is to transfer the game back. | `mergeOwnerPrompt && !isHost` in `VoteScreen` |
| 3 | A player who declines to write an evolution has their vote changed to the winner. The permanent record then shows a vote they never cast. | `confirmWinner` writes the actor's pick |
| 4 | After undoing an evolution, the host cannot use the same name again. The undone form still holds it. | `checkCombatantNameExists` |
| 5 | Double-tapping Confirm or Reveal saves once, then shows the red alarm. | `confirmWinner`, `startRound` |
| 6 | Voting while offline shows "TypeError: Failed to fetch", and it stays after the connection returns. | `castPick` |

Brackets had no problem in two full games, including simultaneous chat, a delegated merge, a transfer while writing, an undone final and publishing.

## Acceptance checks

1. Four players join, lock, chat and react at the same moment. Everything is saved once and nobody sees an alarm. A real connection failure still shows one.
2. A retry never overwrites another player's work, never acts on a different round and never repeats a chat message.
3. After a transfer to the requested writer, that player can write the merge or skip it.
4. Declining or skipping an evolution or merge leaves every vote as it was cast.
5. An undone evolution or merge name can be used again in that game. Names used elsewhere are still refused.
6. A double tap on Confirm or Reveal produces one result and no alarm.
7. A failed vote says what happened in plain words, and the message clears on the next successful vote or when the connection returns.

## Not covered

Real phones and their keyboards, portrait drawing, arenas in Classic, seasons, and temporary host assistance.
