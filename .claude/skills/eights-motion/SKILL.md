---
name: eights-motion
description: How animation works in Eights. When an effect may play, how it is cleaned up, timings, reduced motion, and what each reveal should feel like. Use when adding, tuning, reviewing or debugging any motion, or when an effect replays, sticks or blocks a tap.
---

# Eights motion

Ordinary taps should feel responsive. A winner or a merger should feel like something happened. The design is `docs/eights-motion-presentation-plan.txt`, and [issue 181](https://github.com/blowing-inc/eights/issues/181) tracks the first release and wins where they differ.

The issue brings in [Motion](https://motion.dev/docs/react) as the only animation library. Until its first stage merges, `package.json` has no such dependency. Once it does, add the names of the shared presets and hooks here.

## Two rules above the rest

1. **The game reads correctly with no motion at all.** Every effect ends on the normal screen, and that screen is complete without it.
2. **Motion never gets in the way.** State updates at once and the picture catches up. No tap waits for an effect. Motion writes nothing to Supabase and decides nothing.

## When an effect may play

- **Play for a change seen live.** A reload, reconnect, late join, Review or history shows the settled result. Mounting proves nothing, since Classic swaps `VoteScreen` for `BattleScreen` when a round resolves.
- **Watch from something that survives the swap.** It has to see the round go from unresolved to resolved.
- **A catch-up read looks like a live update.** After a phone wakes, the subscription can deliver a result that happened minutes ago. Tell the two apart, or the reveal plays late.
- **Key the effect to the event.** Use the identity of the outcome, never a room revision or a list index. A re-render, a resize or a late portrait must not start it again.
- **Undo cancels it.** Resolving the round again is a new event and may play.
- **When several changes arrive together,** show the newest state. Don't queue old effects.

Detection and preference logic are pure functions with unit tests.

## Ending cleanly

- An effect that starts something returns the cleanup that ends it.
- End it at its final pose. Stopping halfway leaves a card tilted or half faded, and the next effect starts from there.
- Development may run each effect twice. An entrance that only cancels itself, with a "played" flag set, can stay stuck on its first frame. Test it under `StrictMode`.
- Clear a banner or overlay from an effect keyed to that banner. Tied to the event instead, the next room update can cancel the timer and leave it up for good.
- Overlays take no pointer events and never move focus.

## Timing

| Kind | Duration | Examples |
|---|---|---|
| Micro | 80–200 ms | A press, a selection |
| Gameplay | 250–600 ms | A card opening, a roster change |
| Cinematic | 600–1500 ms | A winner, a merger |

- Name shared durations, easings and springs in one place. The same kind of move takes the same time everywhere.
- Animate transform and opacity. A layout animation is for a card that really changes size. Avoid animating large blurs and shadows.
- Total time does not grow with the number of combatants.

## How it should feel

| Principle | In Eights |
|---|---|
| Staging | One effect at a time. A merger replaces the draw effect. |
| Anticipation | Cards pull apart before they collide. A player's own tap gets no wind-up, because there it reads as lag. |
| Squash and stretch | On impact only. |
| Follow through | A small overshoot, then rest. |
| Exaggeration | In proportion to what the round decided. If everything shakes, nothing matters. |
| Appeal | The winner lifts. The others recede and stay readable. Nobody is destroyed. |

Shake the matchup and never the page, its navigation or its controls.

## Full, Reduced and Off

- All three end on the same screen.
- Reduced uses a short fade or simple emphasis. It has no shake, flash, large travel or loop.
- Off is immediate.
- Until a player chooses, follow `prefers-reduced-motion`.
- A library's own reduced-motion switch may not cover CSS or SVG effects. Check each one.
- Screen readers hear the outcome at once, without waiting for the effect.

## Checking it

- Screenshots need a settled page. The visual suite disables CSS animations, but effects driven by JavaScript need their own switch.
- Wait for a state or a completion signal, never a fixed sleep.
- Record the effect at phone size and watch it at normal speed, then step through it. A screenshot cannot show how an impact feels.
- Try a double tap, leaving halfway, undo halfway, and two results in quick succession.
- Audit the finished effect with `12-principles-of-animation`.
- A real phone, including a slower one, is the owner's check. A recording does not replace it.
