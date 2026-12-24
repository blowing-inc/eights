# Winner reveal

Stage 2 of [issue 181](https://github.com/blowing-inc/eights/issues/181), which wins where anything here differs. Background: [motion presentation plan](../../eights-motion-presentation-plan.txt) and stage 1's [result detection](../181-motion-setup-and-cards/notes.md#detecting-a-new-result-stages-2-and-3).

**Direction from the owner:** sleek before showy. The page itself should move and react to the game, as a [coverflow](https://motion.dev/examples/react-carousel-coverflow) does. The winning card comes to the front and the rest sink back. So there are no bursts, shake, flashes or overshoot.

## What changes for players

**The settled result**, live, in Review, after a reload and with motion off:

| Outcome | Layout |
|---|---|
| One winner | It stands in front. The others are turned back at its sides, smaller and quieter. |
| Some tied, some lost | Those who tied share the front row equally. The others sit in a quieter row behind. |
| Everyone tied | One row, all equal |
| The history of a game | The same rows, all facing forward, because a whole round is read at once |

Nothing leaves the screen. Tapping a card at the side, its name below the cards, or swiping brings it to the front to read. Tapping the front card still opens and closes it.

**The reveal**, 900 ms on Full whatever the number of combatants:

1. The cards start exactly where they stood during the vote. The winner lifts first.
2. Everyone travels to their place, turning in depth. The cards open on the way.
3. The outcome is on screen and announced from the first frame.

A draw and an advance read differently in movement as well as words. Advancing cards lift like a winner. In a draw nobody comes forward, so the tied cards ease back together.

**Reduced** shows the settled result with a 150 ms fade. **Off** shows it at once.

## When it plays

Only when this device held the round on the table as unresolved and then saw it resolve, live, with the page visible. `newResult` in `src/resultEvents.js` decides that for Classic, spectating and Brackets. These settle without playing:

- A first load, reload, Review or history.
- The read after connecting or reconnecting, including a Brackets read shared with one.
- A page that is hidden, or was until a second ago. A waking phone delivers old messages.
- A Brackets correction, or a repair written down later.
- A result that arrives together with the next round.
- An open sheet such as Review, or Motion that has not downloaded.

Undo removes the cards and the effect with them. Dealing or voting again is a new result and plays.

The final of a bracket goes straight to the championship review. There the winning card travels from the matchup to the champion's place.

## Out of scope

The merged combatant's card and its reveal (stage 3). Schema, room fields, host steps and other libraries.
