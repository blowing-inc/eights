# Notes

## Decision

- **Playlist arenas.** An evolved arena takes only its own slot, as the owner chose on 2026-12-24. Before, it replaced every later arena in the game. The other delivery modes still use the new form for the rest of the game.

## Found and left alone

These need a schema change:

- Season ballots take nominees and voters from canceled rooms too. Someone who only joined a canceled lobby is awaited as a voter.
- An evolved arena stays published after its round is undone.

These are small:

- The season list shows the saved count, so it stays one too high after a cancellation until the next series starts.
- An arena evolved after the final round stays stashed.
- Single and playlist delivery with nothing chosen, or a failed arena read, start a round without an arena and without saying so.

## Traps

- `assistant_result_allowed` accepts a result from a temporary host only when their own pick matches the winner. Removing the pick that `confirmWinner` writes would stop them from skipping an evolution.
