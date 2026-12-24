# Long names on phones

The [roadmap](../../mvp-roadmap.md#checks-during-play) asks for a check of long names and bios on phones. This sprint does it and fixes what it finds.

## The problem

A name can be 200 characters, and nothing stops it from being one word. The same goes for tags and for links in a bio. One such word made most pages wider than the phone, so the whole page shrank or scrolled sideways. At 320 px:

- The live round was up to 49 px too wide because of a long player name, and 205 px at the end of a game because of a long MVP name.
- The lobby and the draft waiting list pushed the remove button off the screen.
- A combatant's page was 278 px too wide, the Workshop 240 px and the Championship review 280 px.
- The names covered Reset PIN and Grant in Admin, and the wins in the series standings were off the screen.

## What changes

- A word that does not fit breaks, on every page. Names that fit look the same as before.
- A short label beside a name stays in one piece: host, latest, this form, Series, Picked, Locked in and Still drafting.
- Numbers and headings in a table stay whole, and the names give way.

No name is cut, limited or changed. Saved records are untouched.

## Acceptance checks

- [ ] With ordinary names, every existing reference screenshot matches, apart from the "this form" label, which no longer wraps.
- [ ] With names, tags, bios and arenas too long for a line, 16 pages keep their width at 320, 390 and 1280 px.
- [ ] On those pages no word of nine letters or fewer breaks, and no text sits under a control.
