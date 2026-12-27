---
name: eights-ui
description: The look of Eights and how to build within it. Design direction, CSS variables, shared round components, phone and desktop layout, and how to check a screen. Use before building, restyling or reviewing any Eights screen or component.
---

# Eights UI

Combatants, their names, drawings and bios are the personality. The interface around them stays quiet. `docs/ui-refresh.md` is the design for live rounds and results, `CLAUDE.md` holds the principles and `docs/glossary.md` the words. This skill says how to work within them.

## Before you write anything

1. Read the part of `docs/ui-refresh.md` that covers the screen. Home, The Archive and The Workshop have no written design yet.
2. Look at the screen as it is. The reference images in `browser/baselines/` cover most states at four widths in both themes.
3. Find the component that already does the job. Search `src/components/` before adding one.
4. If the look itself would change, show the owner first. Mock it up or describe it with a screenshot of today's screen beside it.

## Values

Use the variables in `src/index.css`. They follow light and dark by themselves, which a literal color cannot.

| For | Use |
|---|---|
| Text | `--color-text-primary`, `-secondary`, `-tertiary`, and `-info`, `-danger`, `-warning`, `-success` for meaning |
| Surfaces | `--surface-card`, `--surface-control`, `--surface-picked`, `--surface-won`, `--color-background-*` |
| Selection and actions | `--color-accent` with `--color-on-accent` |
| Spacing | `--space-1` to `--space-6`, 4px steps |
| Type | `--text-xs` to `--text-xl`, `--text-name` for a combatant's name |
| Corners | `--border-radius-md`, `-lg`, `-xl` |
| Controls | `--control-height` (44px), `--control-compact` (36px) |

- Accent marks an interaction, a selection or an outcome. It is never decoration.
- Pair every meaningful color with text or an icon.
- A new variable needs a light and a dark value and a reason no existing one fits.
- Older screens use inline styles and the helpers in `src/styles.js`. New shared pieces use a CSS file beside the component, like `src/components/Round.css`. Don't convert a screen in passing.

## Shared pieces

| Piece | What it is |
|---|---|
| `src/components/RoundLayout.jsx` | The page for a round: main column and sidebar |
| `src/components/MatchupGrid.jsx` | Combatant cards that take a vote and expand, live and resolved. Key it by round. |
| `src/components/RoundRecord.jsx` | A resolved round, shared by live results, spectators, Review, history and Brackets |
| `src/components/ArenaPanel.jsx` | The arena, read from the round's snapshot |
| `src/components/CombatantCard.jsx` | A simpler card that must keep working without an editor, a database or animation |
| `src/components/Portrait.jsx` | A drawing or its placeholder |
| `src/components/Modal.jsx`, `ConfirmPrompt.jsx` | Sheets and confirmations |

Display rules such as column counts and who may see a vote are pure functions in `src/matchup.js`. Put new ones there with a test.

## What a screen has to get right

- **Phone first.** Most games are played on a phone at the table. Start at 390px, then 320px, then wide. The round's sidebar appears at 1100px.
- **Compare at a glance.** Two to six combatants fit together. An arriving vote, reaction or drawing moves nothing.
- **No accidental votes.** Tapping a card above its bottom bar picks it, and tapping again takes the pick back. The bar holds the reactions and the expand button, and never votes.
- **Long and missing content.** Try a long name, a bio with line breaks, no bio, no arena, and none, some and all portraits.
- **A way out.** Every screen and step has a back or cancel.
- **Every state.** Loading, empty, failed, waiting on someone, disconnected.
- **Hidden stays hidden.** Blind votes, anonymous owners and unfinished drafts never appear, including in labels for screen readers.
- **Reach.** Keyboard operation, a visible focus ring, 44px for main controls and nothing below 36px on touch. Fields use at least 16px text or iOS zooms.

## Checking it

`docs/testing.md` chooses the checks. For a visual change, that usually means lint, `npm run test:visual` and `npm run test:a11y` with a `-g` filter, then opening `visual-gallery/index.html`. These need Docker or Podman. Without either, run `npm run dev`, take screenshots at 390px and 1440px in both themes, and record the suites as not run.

Look at the pictures. A passing comparison only says nothing moved. For an intended change, inspect every difference before updating a baseline, and put before and after images in the PR.
