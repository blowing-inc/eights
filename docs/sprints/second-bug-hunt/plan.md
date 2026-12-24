# Plan: second bug hunt

Level 2 in [the testing policy](../../testing.md). No schema change, dependency or new screen. One commit per fix, so any can be dropped.

1. **Season progress.** Count series from the season's rooms, leaving out canceled ones. The saved `series_played` is corrected when the next series starts and used only when no rooms can be read.
2. **Standings.** Skip canceled rooms.
3. **Tone.** Copy it into the next game.
4. **PIN keypad.** Attach the key listener before the keypad is painted.

Checks: unit tests for 1 to 3, browser tests for 1 and 4, a season played against the local stack, then coverage, lint, build and the navigation tests.
