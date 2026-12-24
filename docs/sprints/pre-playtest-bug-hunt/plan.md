# Plan

Stacked on PR 194. No schema change, dependency or new screen. Level 3 in the testing policy, because it changes saves.

1. **Save again after a clash.** Add one helper in `supabase.js` that reads the room, applies a change, saves, and on a revision clash (`40001`) reads and applies it again, up to five times with a short random wait. The change function returns nothing when it no longer applies, for example because the round ended. The alarm appears only when it gives up or the connection fails.
2. **Use it** for joining, draft autosave, roster lock, chat and reactions, including a spectator's. Results, undo and starting a round keep failing on a clash, because the host must see what changed. The roster lock checks again for duplicate combatants on each attempt.
3. **Merge after a transfer.** Show the form and its skip to the requested writer, host or not.
4. **Votes stay as cast.** Remove the vote written by `confirmWinner`. Check that the database rules accept the result without it.
5. **Names after undo.** Allow a name when its only holder is an unpublished form from this game that no round uses. The old record is kept.
6. **Double taps.** Ignore a second tap on Confirm or Reveal while the first is saving.
7. **Offline vote.** Plain message, cleared on success or reconnection.

Checks: unit tests for the retry and the name rule, a new live test in which four players act together, live tests for 3 to 5, then `test:coverage`, lint, build, `test:browser`, `test:stack` and `test:playthrough` on the final commit.

Order matters: 1 and 2 first, since they affect every Classic game. Tasks 3 to 7 are independent, and each is its own commit so it can be dropped.
