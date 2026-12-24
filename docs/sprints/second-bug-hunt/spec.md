# Second bug hunt

Seasons, Classic arenas, portrait drawing and temporary host assistance, which the first bug hunt ([PR 200](https://github.com/blowing-inc/eights/pull/200)) left out. Scripted players used phone-size browsers against a local Supabase stack. No new features.

## Problems found

| # | Problem | Where |
|---|---|---|
| 1 | A canceled room uses up one of a season's series. In a one-series season, canceling the only room and reopening the season closes it for good, with no games and no ballots. | `handleSeasonRoomCreated` in `App.jsx`, `SeasonScreen` |
| 2 | Standings count canceled rooms as games. Ending a series cancels the draft for its next game, so every series ended that way shows one game too many, on the season page and in The Chronicles. | `computeSeriesStandings` |
| 3 | The tone disappears from the second game of a series onwards. | `prepareNextGame` |
| 4 | A PIN digit typed the moment the keypad appears is lost. | `PinKeypad` |
| 5 | Canceling a Brackets lobby shows "Something went wrong" to everyone in it. The ended screen looks for a bracket that a lobby never had. | `BracketsScreen` |
| 6 | After a playlist arena evolves, the new form replaces every later arena, so the rest of the playlist never plays. | `startRound` in `BattleScreen` |

## Acceptance checks

1. A canceled room leaves the season open, and its series can be started again. The season still closes by itself after its last series has been played.
2. Standings count only games that were not canceled.
3. Every game in a series keeps the tone of the game before it.
4. A digit typed as soon as the keypad is on the page is kept.
5. Canceling a Brackets lobby takes the host and the players home.
6. An evolved playlist arena takes only its own slot, and undoing its round brings the original back.

## What held up

- **Temporary host assistance.** Claiming in the lobby and in battle, starting, beginning rounds, confirming wins, full and partial draws, skipping a delegated evolution, traps, and the host returning.
- **Portraits.** Drawing before naming, a reload in the middle, locking, drawing while a result and the next round arrive, and submitting offline.
- **Arenas.** Playlist delivery, likes, evolving, and undoing three rounds.
- **Seasons.** Wrap-up, automatic closing, ballots and awards.

## Not covered

Real phones, the Archive page of an evolved arena, and random arena pools.
