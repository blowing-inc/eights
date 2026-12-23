# Merger reveal

Stage 3 of [issue 181](https://github.com/blowing-inc/eights/issues/181), which wins where anything here differs. It follows the [winner reveal](../181-winner-reveal/spec.md) and its rules for when a result may play.

## The merged card

A merger leaves a card for who it made, above its parents: name, bio, owners and portrait if there is one. It is read from `round.merge`, so nothing new is stored. It appears live, after a reload, in Review, in history and in Brackets, whatever the Motion setting.

- **Order:** the new form, then its parents, then anyone left out of the draw.
- **Open at first:** the new form everywhere, so its bio and portrait are always there to see. History opens the rest too.
- **Owners** follow the room's anonymity setting, like every other card. Someone who made more than one parent is named once.
- **Portrait:** the latest one. It is drawn after the round, so there is no "Then" to compare. Without one the card is name and bio.
- **Early records** that never stored who the merger made keep their old layout.

## The reveal

1200 ms on Full, for two parents or many:

1. The parents draw apart a little.
2. They meet at one point, where the new form will stand.
3. The new form comes up from that point. Its parents slide out from under it to their places below.
4. Anyone left out of the draw gives way as they meet, then settles behind.

**Difference from the plan.** The plan describes a comic impact with a burst, shake and hit stop. The owner has since asked for the page to feel sleek and reactive, so the force is in how the cards travel and in the rest making room.

**Reduced** fades for 150 ms. **Off** is immediate.

It plays only for a confirmed `merge.toId`, and in place of the draw effect. Asking for a name, a failed save and a skipped merger never play it. A skipped one is everyone advancing. A late or edited portrait changes the picture and moves nothing.

When a merger decides a bracket's final, the co-owned champion fades in on the championship review, because its parents are not on that screen.
