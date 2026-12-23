# Notes: winner reveal

## Decisions

- **Owner:** sleek and reactive rather than gamified, with the coverflow as the example. This replaces the comic impact in the plan. The owner asked for the whole issue to be built as one sprint, so stage 3 follows without waiting. Each stage still has its own draft PR to review.
- **Losers turn back instead of only dimming.** The issue asks for readable cards that can still be opened. On a phone a card at the side is partly covered, so every name is a button below the cards and brings its card forward whole.
- **Results no longer keep round order.** Whoever won or tied is first, for sighted players and screen readers alike. Voting still uses round order.
- **`SpectateScreen` reads the shared room.** It kept a second copy, which could show a result a render before the rest of the app.

- **Every read made while catching up settles**, the presence check's included. If that check happens to deliver a result before the live message does, the reveal is missed rather than risked twice.
- **Cards at the sides are as tall as the front one.** They share one height so they read as one hand of cards. A short winner can have empty space below it while a longer bio stands beside it.
- **Every card opens together**, so whichever comes forward is already whole. With six combatants and the processor slowed four times, one long frame starts each movement and the rest mostly keep to 60 a second. That was a desktop browser, so a slow phone still needs a look.
- **Swiping is for touch.** A mouse drag selects text, as anywhere else.

## Not checked

A real phone, a slower phone, Safari and a screen reader. These are the owner's checks.
