# Notes: winner reveal

## Decisions

- **Owner:** sleek and reactive rather than gamified, with the coverflow as the example. This replaces the comic impact in the plan. The owner asked for the whole issue to be built as one sprint, so stage 3 follows without waiting. Each stage still has its own draft PR to review.
- **Losers turn back instead of only dimming.** The issue asks for readable cards that can still be opened. On a phone a card at the side is partly covered, so every name is a button below the cards and brings its card forward whole.
- **Refitted to the #195 card (2026-12-23).** A card at the side is one target: a tap anywhere on it, or its button, brings it forward. Its owner, portrait switch and details cannot be reached until then. Each card around a winner is as tall as its own story, so their bars are not level. Bars stay level in every ordinary row, including the tied and losing rows.
- **Results no longer keep round order.** Whoever won or tied is first, for sighted players and screen readers alike. Voting still uses round order.
- **`SpectateScreen` reads the shared room.** It kept a second copy, which could show a result a render before the rest of the app.

- **Every read made while catching up settles**, the presence check's included. If that check happens to deliver a result before the live message does, the reveal is missed rather than risked twice.
- **Each card is as tall as its own story.** A taller one shows below the front card at its side.
- **Every card opens together**, so whichever comes forward is already whole. Only the front card and its neighbors animate it. The rest are mostly covered and open at once, so the cost stays the same however many fought.
- **Swiping is for touch.** A mouse drag selects text, as anywhere else.

## Not checked

A real phone, a slower phone, Safari and a screen reader. These are the owner's checks.
