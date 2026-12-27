# Eights UI refresh — Live rounds and results

**Status** — Implemented for live rounds, results and the history of a game, on mobile and desktop. TV mode is [designed](tv-mode.md) but not built.

## Summary

Adopt the minimalist direction from mockup D in light and dark themes. Let the combatants, their names, player drawings, bios, arenas and shared history give Eights its personality. Keep the interface quiet enough for players to compare the matchup at a glance.

Design primarily for three or four players. Support two through six comfortably and let larger games continue vertically. Use the actual combatants in the round to lay out the cards.

Follow the [design principles](../CLAUDE.md) and [glossary](glossary.md). Keep [future game modes](backlog.md#future-game-modes-and-minigames) in mind while keeping this work focused on the existing game.

## 1. Visual identity

- Retain system typography. Establish a clear hierarchy through weight, size and spacing. Make combatant names the strongest visual element in the matchup.
- Use neutral surfaces, subtle borders, restrained corner radii and generous spacing between groups of related controls.
- Reserve accent colors for interactions, selections, outcomes and important status changes. Keep player colors as small identity markers where identities are visible.
- Use consistent interface icons and retain expressive emoji for reactions.
- Define shared CSS variables for typography, spacing, surfaces, borders, controls and responsive sizing. Extend the existing light and dark themes.
- Support keyboard navigation, visible focus states and reduced motion. Pair meaningful colors with text or icons.
- Avoid ornamental textures, decorative backgrounds, oversized branding and unnecessary animations.

## 2. Live round layout

### Mobile information hierarchy

1. Navigation, round number, round progress and Review.
2. Combatant cards and voting progress.
3. Arena name, description and house rules.
4. Supplemental season, league, series and tone information when available.
5. Host decisions, pending requests and other round actions.
6. Round chat.

Keep urgent connection warnings and required player decisions immediately discoverable. Keep the arena and supplemental context below the combatants and above the round actions throughout deliberation.

### Mobile combatant layout

| Combatants | Layout |
|---|---|
| 2 | Two equal-width cards |
| 3 | Three compact full-width rows with room for longer names |
| 4 | A 2 × 2 grid |
| 5–6 | A two-column grid |
| 7+ | Continue the two-column grid vertically |

Preserve the order of combatants in the round.

### Four-player example

The host has picked Moss. The small ▧ indicator means a portrait is available inside the card.

```text
← Home              Round 4 of 8       Review

                2 of 4 picked

┌──────────────────┐ ┌──────────────────┐
│ Moss           ▧ │ │ Nova             │
│ ❤️ 3   😂 1      │ │ ❤️ 2             │
│  ✓ Your pick     │ │     Vote         │
└──────────────────┘ └──────────────────┘
┌──────────────────┐ ┌──────────────────┐
│ Wet Sock         │ │ Tuesday        ▧ │
│ 😂 4             │ │ 😡 1             │
│     Vote         │ │     Vote         │
└──────────────────┘ └──────────────────┘

┌───────────────────────────────────────┐
│ ARENA                                 │
│ The Laundromat                        │
│ Midnight. Every machine is spinning.  │
│                                       │
│ House rules                           │
│ No touching the floor.                │
│                               👍  👎  │
└───────────────────────────────────────┘

Season 2 · Game 3

          Confirm Moss as winner
             Declare draw

Round chat (3)                        ▾
```

### Card interaction

- Show the name, applicable portrait treatment, and a bottom bar with reactions on the left, the owner's initial (and name, when it fits), and the expand button on the right. A closed card shows the start of the bio: one line, or two beside a picture on larger screens, ending in … when there is more. **Picked by** sits just above the bar and keeps its space while voting is open.
- The expand button opens or closes the card in place, and the bar moves down with it. The picture on an open card is the closed one grown. Allow several cards to stay open for comparison. Grow the row with its expanded content while leaving the neighboring card's content collapsed unless opened separately.
- Tapping anywhere above the bar picks that combatant, and tapping again takes it back. The bar never votes. Without a vote to cast, that area opens the card. Highlight the selection with color and a **✓ Your pick** bubble. Preserve existing rules for changing a pick.
- Give expansion and voting separate keyboard-accessible controls. Expose expanded and selected states to assistive technology. Keep reactions, record access and editing independent of both actions.
- Show the full bio, any submitted portrait, record access and authorized editing controls inside the expanded card.
- Preserve expansion across room updates. Reset expansion when the round changes.
- Respect anonymous combatants, blind voting, pending evolutions and merges. Preserve interactive spectators' ability to react without giving them voting or host controls.

## 3. Portraits and arenas

### Klecks integration

Coordinate with [PR #142 — Draw portraits for combatants](https://github.com/blowing-inc/eights/pull/142). Reuse the portrait store, shared combatant presentation, live updates and historical image handling introduced there. Drawing stays optional and never delays play.

Expect most combatants to have no drawing. Choose one collapsed-card treatment for the whole matchup based on submitted portraits.

| Portrait availability | Collapsed cards |
|---|---|
| None | Lead with names and omit empty image placeholders. |
| Some | Show a small portrait indicator only on illustrated combatants. |
| All | Show equal-sized, modest thumbnails alongside every name. |

- Display submitted artwork clearly in expanded cards, including when only one combatant has a portrait.
- Switch everyone to thumbnails immediately when the final missing portrait becomes available. Keep Vote targets aligned throughout the transition.
- Reevaluate the whole matchup when artwork becomes unavailable. Return to indicators or names alone as appropriate.
- Preserve historical **Then / Now** functionality in completed records.

### Arena presentation

Use a shared arena panel for players, hosts and spectators. Read the snapshot stored in `round.arena` so subsequent edits to an arena cannot change the story of a past round.

- Show the arena prominently immediately below the matchup. Keep its name, description and house rules readable without expansion. Omit absent fields and omit the whole panel when there is no arena.
- Preserve arena reactions for eligible players. House rules remain narrative prompts.
- Remove the duplicate arena name from the context strip. Use the strip for quieter season, league, series and tone information when available. Never block play while metadata loads or require additional game setup.
- Preserve arena evolution information in resolved rounds. Keep the original setting and the change visible together.

Arena artwork is outside this pass.

## 4. Desktop and results

### Desktop gameplay

Replace the fixed 500px gameplay container with a responsive layout up to approximately 1440px wide.

| Viewport width | Layout |
|---|---|
| Below 768px | Mobile layout |
| 768–1099px | Wider centered gameplay area |
| 1100px and above | Main gameplay area with a right sidebar |

```text
┌──────────────────────────────────────────────────────────┐
│ Home              Round 4 of 8                   Account │
├──────────────────────────────────────┬───────────────────┤
│                                      │ The table         │
│  ┌──────────────┐ ┌──────────────┐   │ Player presence   │
│  │ Moss         │ │ Nova         │   │ Voting progress   │
│  │ Vote         │ │ Vote         │   │                   │
│  └──────────────┘ └──────────────┘   │───────────────────│
│  ┌──────────────┐ ┌──────────────┐   │                   │
│  │ Wet Sock     │ │ Tuesday      │   │ Round chat        │
│  │ Vote         │ │ Vote         │   │                   │
│  └──────────────┘ └──────────────┘   │                   │
│                                      │                   │
│  The Laundromat                      │                   │
│  Description and house rules         │                   │
│  Season 2 · Game 3                   │                   │
│                                      │                   │
│  Host decisions                      │ Add a message…    │
└──────────────────────────────────────┴───────────────────┘
```

Use three equal columns for three desktop combatants, two columns for four and three columns for five or six. Keep chat, presence and voting progress alongside the matchup where the viewer has access.

Keep round decisions such as confirming a winner below the arena and supplemental information. Move host management controls such as transferring the game into the desktop sidebar. Preserve existing permissions, assistance and recovery behavior.

### Results

Carry the same card design and responsive structure into resolved rounds.

- Clearly identify the winner or tied combatants and the outcome of a draw.
- Present evolution and merge stories alongside the original combatants. A merger gives its new form a card of its own above the parents, with its name, bio, owners and latest portrait. Preserve links to the resulting forms.
- Keep the arena and any resulting arena evolution visible.
- Surface reactions and round chat.
- Make next-round actions prominent and administrative corrections secondary.
- Preserve MVP voting, game completion and continuation flows.

#### Where a resolved round appears

One presentation serves all of them. They differ in what is open and what is private.

| Surface | Cards open at first | Owners and picks |
|---|---|---|
| Live result, for players, hosts and spectators | Whoever won or tied, or the new form a merger made | Room settings still apply |
| Game review, during a game | None, except the new form a merger made | Room settings still apply |
| The Chronicles and the game summary | All | Shown once a round is resolved |

- Whoever won or tied comes to the front and the rest sink back. A single winner stands before the others, which turn away at its sides like a coverflow. A tap, a swipe or a name below the cards brings any of them forward. The Chronicles keeps every card facing forward.
- **The reveal** moves the cards from where they stood in the vote to those places, in 900 ms. The page is complete and announced from the first frame, so any control works at once and touching a card ends the movement. Reduced fades for 150 ms and Off is immediate. All three end on the same screen.
- For a merger the parents meet at one point and the new form comes up from it, in 1200 ms for any number of parents. This replaces the draw's own movement. Asking for a name, a failed save, a skipped merger and a late portrait never play it.
- It plays only for a result this device saw arrive live on a visible page. Reload, reconnect, Review, history and a corrected result settle without it. `src/resultEvents.js` and `src/catchUp.js` decide.
- The result sits under the name. A new form is named and linked just above the bottom bar, with its story above the matchup.
- **Then / Now** stays inside the open card. A small label marks an old image on a closed one.
- On a tablet, three columns put the thumbnail above the name. Long names keep the full width of the card.

## 5. Architecture and future TV mode

### Shared presentation

Introduce shared presentation components for the round layout, combatant grid, expandable combatant card, arena panel and supplemental context. Build on the portrait PR's shared cards.

Extract pure helpers for combatant layout selection, portrait availability and voting visibility. Share those rules between player and spectator screens. Keep role-specific actions separate from presentation.

This refresh requires no additional backend schema, room fields or game mechanics beyond the portrait work. Leave a general framework for other game modes to a dedicated design pass.

### Future spectator TV mode

Design for a dedicated, explicitly selected TV presentation. A wide browser window should still support ordinary desktop play.

- Use large combatant names, readable bios and landscape layouts optimized for three or four combatants.
- Show the arena and house rules below the matchup, followed by quieter season and league information.
- Display reactions and voting progress read-only. Preserve blind voting and anonymous combatants.
- Follow host-driven round transitions and results automatically. Recover from connection interruptions without requiring someone to operate the display.
- Omit player controls, account menus and administrative actions.
- Fit typical rounds on screen without scrolling.

Reuse the shared round presentation. Implement TV mode in a separate pass. See the [TV mode design](tv-mode.md).

## 6. Delivery and validation

### Implementation sequence

1. Shared design tokens and responsive layout foundations.
2. Combatant cards and Klecks integration.
3. Mobile voting, arena presentation and host actions.
4. Desktop gameplay and interactive spectator layouts.
5. Results and historical round presentation.
6. Visual regression coverage and TV design documentation.

### Acceptance criteria

- [x] Verify light and dark themes at 320, 390, 768, 1280, 1440 and 1920px widths.
- [x] Exercise two through six combatants, emphasizing three and four. Check larger games for overflow.
- [x] Test missing, partial, complete and newly submitted portraits, including the transition to all thumbnails and removal of a portrait.
- [x] Verify long names, multiline bios, lengthy house rules and rounds without arenas. Check that absent supplemental information leaves no empty panels.
- [x] Confirm expanding a card never casts a vote and voting never unintentionally expands a card. Check keyboard operation, visible focus and reduced motion.
- [x] Verify multiple expanded cards, incoming updates and expansion reset on a new round.
- [x] Verify anonymous combatants and blind voting across player, host, assisting host and spectator views.
- [x] Exercise host assistance, draws, merges, combatant and arena evolutions, MVP voting and completed games.
- [x] Verify historical portrait switching and arena snapshots in resolved rounds.
- [x] Add unit tests for shared helpers and smoke tests for conditional rendering paths. Run existing unit, accessibility, browser and visual regression checks.

At the time of that check, the round styles had no motion. Cards have opened and closed with movement since [#181](https://github.com/blowing-inc/eights/issues/181), and the Motion setting can reduce it or turn it off. Checks ran in Chromium. Real phones and screen readers were not tried.

The first pass is complete when typical three- and four-player rounds are easy to understand at a glance, player-created content remains the focal point and desktop gameplay makes productive use of the available space.

Every other page got its own pass afterward. Before and after pictures are in [PR 192](https://github.com/blowing-inc/eights/pull/192), one for each change.
