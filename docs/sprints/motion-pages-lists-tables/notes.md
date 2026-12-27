# Notes: motion for pages, lists and the table

Built on 2026-12-24, on top of the merger reveal.

## Decisions

- **The page changes first.** The set-aside patch used the browser's View Transitions, which hold the page still while they start. Here the change is on screen at once and Motion draws it from where things were, as the winner and merger reveals do.
- **An undo in Classic moves nothing.** It removes the round and shows the one before it, already decided, so no card has a place to return to. Brackets reopens the same round, and there the cards travel back.
- **A new list page starts at its top.** The old entries now stay until the new ones arrive, so the browser no longer jumps up by itself.
- **A portrait only travels to a record that opens promptly.** After 400 ms the page comes in like any other.

## Tests that changed

- Three tests in `result-reveal.pw.js` and `card-motion.pw.js` counted every card movement. A new round now has its own, so they let that finish first.
- `navigation.pw.js` reloaded before the first visit had saved its session, and failed now and then before this work too. It now waits.

## Not checked

Safari, Firefox, a real phone and a screen reader. The stack suites were not run, because no save, session or server code changed.

## Known limit

Going back to a list that was scrolled far down fades its entries in, since the list loads before the browser returns to that place.
