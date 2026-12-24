# Plan: second bug hunt

Level 2 in [the testing policy](../../testing.md). No schema change, dependency or new screen. One commit per fix, so any can be dropped.

1. **Season progress.** Count series from the season's rooms, leaving out canceled ones. The saved `series_played` is corrected when the next series starts and used only when no rooms can be read.
2. **Standings.** Skip canceled rooms.
3. **Tone.** Copy it into the next game.
4. **PIN keypad.** Attach the key listener before the keypad is painted.
5. **Canceled Brackets lobby.** Draw nothing while the app goes home.
6. **Playlist slots.** Work out each slot's current form from the rounds already played. The saved override stays, because the database requires it.

Checks: unit tests for 1 to 3 and 6, browser tests for 1, 4 and 5, a season played against the local stack, then coverage, lint, build and the navigation tests.
