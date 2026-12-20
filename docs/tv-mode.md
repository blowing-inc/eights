# TV mode

**Status** — Design only. Nothing here is playable yet. It expands the [UI refresh](ui-refresh.md#future-spectator-tv-mode) target and builds on the round presentation that refresh put in place.

A shared screen for the room where the game is being played. Phones stay the place to vote, react and write. The TV shows the matchup, the arena and what just happened, large enough to read from the couch. Nobody should need to touch it once it is running.

## Choosing it

- TV mode is an explicit choice on one device. A wide browser window, a large monitor or a high pixel count never switches it on.
- It watches through the existing spectator link, so **Allow spectators** governs it. It takes a spectator seat and gains no draft, vote, chat or host rights.
- Leaving is always possible. A pointer movement or key press brings up **Leave TV mode**, which returns to the ordinary spectator view of the same game. Hide it again after a few seconds.

Open question: how the device opts in. The simplest start is a choice in the spectator view, remembered for that tab. A dedicated link in the lobby saves typing a code with a TV remote. Prototype both before choosing.

## What each moment shows

| Moment | On screen |
|---|---|
| Lobby | Room code at a size readable across the room, and who has joined |
| Draft | Who is still drafting. Never a name, a picture or a count of filled slots |
| Deliberation | Matchup, reactions, voting progress, then the arena and house rules |
| Result | The outcome and its story, the result on each card, any new form, the arena and its change |
| Final round | The last result with **Game complete!** |
| MVP vote | Which players have locked in, then the result. Never a nomination while the vote is open |
| Game ended | The last result, until someone leaves or the next game in the series begins |

Every transition follows the saved room, driven by the host. The TV keeps no timers of its own for rounds and never moves ahead of the table. A refresh or a late start opens on the current state without replaying anything.

## Layout

Design at 1920 × 1080 and check 1280 × 720 and 3840 × 2160. Size type and spacing from the viewport so the three look the same. Keep a 5% margin for screens that crop their edges.

```text
┌────────────────────────────────────────────────────────────────┐
│ Round 4 of 8                                    ●●○○  2 of 4   │
│                                                                │
│ ┌────────────────────┐ ┌────────────────────┐ ┌──────────────┐ │
│ │                    │ │                    │ │              │ │
│ │      drawing       │ │      drawing       │ │   drawing    │ │
│ │                    │ │                    │ │              │ │
│ │ Moss               │ │ Nova               │ │ Wet Sock     │ │
│ │ Soft, patient and  │ │ A star with a      │ │ Arrived      │ │
│ │ everywhere.        │ │ grudge.            │ │ alone.       │ │
│ │ ❤️ 3   😂 1        │ │ ❤️ 2               │ │ 😂 4         │ │
│ └────────────────────┘ └────────────────────┘ └──────────────┘ │
│                                                                │
│ The Laundromat            House rules                          │
│ Every machine is          No touching the floor.               │
│ spinning.                                                      │
│                                              Season 2 · Game 3 │
└────────────────────────────────────────────────────────────────┘
```

| Combatants | Arrangement |
|---|---|
| 2 | Two wide cards, with each drawing beside its text |
| 3 | Three columns |
| 4 | Four columns, or 2 × 2 when bios are long |
| 5–6 | Three columns, two rows, with shorter bios |
| 7+ | Names, results and reactions only. Drop bios before dropping a combatant |

- Names lead. Aim for at least 40px at 1080p, 24px for bios and house rules and 20px for anything else. Treat these as starting points and read them from three meters away.
- A typical three or four player round fits without scrolling. When it does not, shorten in this order: supplemental context, bios, arena description. Never shorten a name, a house rule or the outcome. End shortened text with an ellipsis so the table knows to look at a phone.
- Cards are always open, and there is nothing to press. Keep the matchup rule for drawings: large when everyone has one, only where they exist otherwise, and no empty frames.
- Follow the light or dark theme of the device. A dark theme suits a dim room. Leave it as the viewer's choice.
- Nothing essential depends on color alone or on sound.

## Privacy

Everyone in the room can see this screen, so treat it as the least trusted viewer.

- Use the live rules throughout. Anonymous combatants stay anonymous and blind votes stay a count until every human player has picked. The wider access that history gives to a resolved round does not apply here.
- Never show a draft in progress, an open edit, a request waiting for a writer or a rejoin link.
- Show names only where the ordinary spectator view does. No account names, menus or admin actions.

## Staying up

A TV runs for hours with nobody watching the connection.

- Reuse the room subscription. It reads the saved room on every reconnect and ignores older revisions, so a missed update corrects itself.
- Keep the last known round on screen while disconnected, with a quiet **Reconnecting…** in a corner. Never replace the matchup with an error.
- Ask the browser to keep the screen awake where it supports that, and ask again when the page becomes visible. Carry on without it where it doesn't.
- Following a series needs a decision. Finishing a game records the next room on the current one, but a spectator seat belongs to one room. Either the TV joins the next room through the normal spectator join, or it asks. Prefer joining when the next game allows spectators, and otherwise stay on the final result.
- Restore the same game after a reload, as the spectator view does now.

## Building on the current code

| Piece | Reuse | Change |
|---|---|---|
| `matchup.js` | Voting visibility, portrait treatment, traps, civil wars, tied combatants and each result | Add a tested TV column rule beside `matchupColumns` |
| `roundOutcome` in `narrative.js` | The title, story and quotes for every outcome | None |
| `usePortraits` in `portraitStore.js` | Live drawings and the version shown in a resolved round | None |
| `ArenaPanel` | Content and the arena's change | Omit `onReact`; restyle |
| `MatchupGrid` | The rules above | Needs a display-only card. A TV has no disclosure, so write one card component instead of adding a mode to this one |
| `RoundLayout` | Nothing. It is built around a sidebar | A separate frame |
| `SpectateScreen` | Room subscription and spectator seat | Choose the TV frame when the device opted in |

Load the TV screen separately so phones never download it. It needs no schema, room field or dependency. Keep [presentation effects](eights-motion-presentation-plan.txt) out of the first version. The TV is the natural place to try them later, with reduced motion respected.

## Checks when it is built

- Two through six combatants, with no, some and all drawings, at the three sizes above in both themes. Nothing scrolls for a typical round of three or four.
- The longest allowed names, bios and house rules. Names and rules stay whole.
- Anonymous combatants and blind votes through deliberation, the result and the MVP vote.
- A win, an evolution, a partial draw, a merge, an arena change and an undo, all arriving without input.
- A dropped connection during a vote that returns after the result, and a reload at each phase.
- A complete evening's series left running on a real television, read from where people sit.
