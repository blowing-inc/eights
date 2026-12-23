# Motion setup and expanding cards

Stage 1 of [issue 181](https://github.com/blowing-inc/eights/issues/181), which wins where anything here differs. Background: [motion presentation plan](../../eights-motion-presentation-plan.txt).

## What changes for players

- A combatant card in a round opens and closes smoothly instead of snapping.
- The account menu gains a **Motion** choice: Full, Reduced or Off.

Everything else about a round stays the same: rules, votes, saves and the settled look of every card.

## Out of scope

- Winner and merger reveals, the merged card, and any effect on a result. A result still appears at once.
- Code that detects new results. This stage only [explains the approach](notes.md#detecting-a-new-result-stages-2-and-3).
- Portrait thumbnails, `CombatantCard.jsx`, and other lists or sheets that expand.
- Schema, room fields, new host steps, another animation library, or a higher bundle cap.

## The card

It applies wherever `MatchupGrid` appears: Classic voting, results, spectating, Review, history and Brackets. Everyone at the table gets it, guests and accounts alike. Opening a card is the viewer's own action, so it may animate on old rounds too.

- **Opening:** the row grows and the details appear within it. The name, marks and Vote button stay where they are, and neighboring Vote buttons stay level. Content below moves down with the row.
- **Closing:** the reverse. Details stop being reachable by keyboard and screen reader as soon as the card is told to close.
- **State is immediate.** `aria-expanded` changes on the tap. Voting, reacting and opening a record work during the movement.
- **A second tap reverses** from where the card is. Several cards can move at once, each on its own.
- **No movement on arrival.** Cards that start open on a result appear open. A new round, or a new Brackets vote, starts closed with no closing effect.
- **Updates don't replay it.** A reaction, vote, chat message or late portrait never restarts the opening. A portrait arriving in an open card appears as it does today.
- **At rest it is today's card.** No leftover height, clipping, transform or fade, so long bios, the owner's popover and focus rings are never cut off.
- **Timing:** within the plan's 250–600 ms gameplay range, toward the short end. It is the same for every card.

## The setting

| Choice | Opening a card |
|---|---|
| **Full** | The row grows and the details appear |
| **Reduced** | The size changes at once and the details fade in briefly, up to 200 ms |
| **Off** | Immediate |

- **Placement:** in the account menu, above Log in / Log out, labelled **Motion**. It is the one control present on every screen, for guests, accounts and spectators, including mid-round.
- **Default:** follow the device's reduced-motion preference. On means Reduced, otherwise Full. The menu shows that choice as selected and says it follows the device. It keeps following, including when the device setting changes, until the player chooses.
- **Choosing** takes effect at once, keeps the menu open and overrides the device in either direction.
- **Saved per device**, never sent to the server. It survives a reload, logging in, logging out and switching accounts.
- **Failure:** an unknown saved value counts as no choice. If the browser refuses storage, the choice lasts until reload and nothing breaks.
- **The Home ticker follows it.** It is the app's one existing loop and already stops for the device preference. It scrolls only on Full, so Off means off.

## If Motion doesn't load

The table must not wait for Motion or fail because of it. Until it is ready, cards open immediately.

## Acceptance checks

**Build and bundle**

1. The lockfile adds `motion` as the only new direct dependency. A clean install, lint, unit coverage, build and the high-level `npm audit` pass with the current React and Vite.
2. `test:perf` passes with the 185,000-byte cap unchanged. No Motion code is in a script loaded before joining a table.
3. The PR reports startup and session gzip sizes before and after, the loading approach chosen, and the `LazyMotion` options compared.
4. With Motion's code unavailable, a player can still join, open cards and vote. If it ships inside the table's own download, the existing Try again notice covers this.
5. `CombatantCard.jsx` and its imports do not reach Motion.

**Cards**

6. On Full, a card shows at least one state between closed and open, then rests at the same size and content as today. Closing does the same in reverse.
7. Touch, mouse and keyboard (Enter and Space) all open and close it. Focus stays on the card's button throughout.
8. It works with no portraits, some and all, with a missing bio, a very long name and bio, and with two to six combatants.
9. Several cards can be open. Opening one leaves the others open, and Vote buttons in a row stay level before, during and after.
10. The tapped card's top edge and the page's scroll position do not move when it opens. No frame scrolls sideways or overlaps other controls. Closing may shorten the page and let the browser clamp the scroll.
11. Opening or closing sends no vote, at any speed of tapping. A vote or reaction tapped while a card is moving registers once.
12. Tapping again halfway reverses it. Ten quick taps end in the state `aria-expanded` reports, with nothing stuck.
13. Controls in a closing card cannot be focused or read out from the moment of the tap.
14. A room update or late portrait during or after opening keeps the card open and does not restart it.
15. A live result, reload, Review and history show their starting cards already settled. A new round starts closed with no movement.
16. Leaving the screen or changing round while a card moves produces no error and leaves nothing behind. Development `StrictMode` settles the same way.

**Setting**

17. Full, Reduced and Off end on the same screen. Reduced has no travel, growth, shake, flash or loop. Off has no intermediate state.
18. With no choice saved, the setting follows the device preference and changes with it. A saved choice wins in both directions.
19. A choice survives reload, login and logout, for a guest and for an account. It makes no network request.
20. Resolving the preference is a pure function with unit tests for no value, each valid value, an unknown value and both device preferences. A test covers storage that throws.
21. The choice works by keyboard and touch, exposes its label and selected option, and keeps 36px touch targets. Escape closes the menu and returns focus. The menu fits at 320px.
22. The Home ticker scrolls on Full only. On Reduced and Off its text stays readable.

**Every stage**

23. With blind voting and anonymous combatants on, no name, owner or vote appears in any frame, attribute or label that the current rules hide.
24. Results are announced as they are today, with no wait.
25. Browser, visual and accessibility suites can run with motion settled through one shared switch. Existing baselines are unchanged. A baseline is added for the open menu.
26. At least one browser test runs on Full and waits for a state, never a fixed delay.
27. The diff changes nothing in `supabase/`, room data or requests.

**The PR**

28. It includes the [detection write-up](notes.md#detecting-a-new-result-stages-2-and-3) and the setting's placement for review, and says `Refs #181`.
29. It shows a recording at phone size, made with fixtures: opening, closing and reversing a card, several open, with and without a portrait, on Full, Reduced and Off, and changing the setting.
30. **Owner:** smooth on a real phone, including a slower one, with a short recording. The owner signs off this stage before stage 2 starts.

This is Level 3 under the [testing policy](../../testing.md) because it adds a dependency. Update the [player guide](../../user-guide.md) and [glossary](../../glossary.md) for the Motion setting.
