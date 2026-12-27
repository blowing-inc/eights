# Notes: motion setup and expanding cards

## Decisions

**Owner**

- Signs off each stage before the next starts.
- Each stage's PR shows a demo recording. Real-phone recordings are the owner's to make.
- Everything under "Decisions already made" in the issue.

**Product design**

- **Detection is explained, not shipped.** The issue asks stage 1 for an explanation. A function nothing calls would be reviewed twice. Its unit tests come with stage 2.
- **The setting goes in the account menu.** There is no settings screen, and this menu is on every screen for guests and accounts.
- **No fourth "follow my device" option.** The issue names three. The menu says when it is following the device.
- **The Home ticker follows the setting.** Otherwise Off would leave the app's only loop running, and a chosen Full would disagree with it. The owner can drop this at the PR.
- **Review and history cards animate when tapped.** The rule against replaying old rounds is about results, and a tap is new.

- **Rebuilt on the #195 card (2026-12-23).** The closed picture and bio are now the open ones, so they grow in place. The first version faded in a second copy. Text scales evenly and only while moving.

## Questions for the owner

None block this stage. Placement and the feel of the card are reviewed in the PR.

## Detecting a new result (stages 2 and 3)

For review before stage 2. Checked against the code on this branch. None of it is built.

**The rule.** Play a reveal only when this device held a round as unresolved, then received that same round resolved through a live change while the page was visible. Anything uncertain settles without playing. A missed reveal costs little, and a late or repeated one misleads.

**Where it watches.** Beside the room state in `App.jsx`. That survives Classic replacing `VoteScreen` with `BattleScreen`, and covers `SpectateScreen` and Brackets, since all of them pass room changes through it. The comparison is a pure function: previous room, next room and how it arrived, in; an event or nothing, out.

**Live or catch-up.** `subscribeToRoom` hands over a live change and its read after connecting in the same way, so a phone waking up looks like a new result. Stage 2 would have it label each delivery:

| Arrival | May play |
|---|---|
| A Realtime change while the page is visible | Yes |
| This device's own successful save | Yes |
| The read after connecting or reconnecting | No |
| First load, restore, Review, history | No |
| Anything delivered while the page is hidden | No |

Brackets Realtime only says that something changed, then each device reads its own view. The label has to travel from that signal to the read it causes. A read can be shared by several signals, so one that also serves a catch-up counts as catch-up.

*Known gap:* a phone may hold a live message while asleep and deliver it on waking. Stage 2 should ignore results for a moment after the page becomes visible, and test that on a real phone. Clock comparison is not an option, because Classic's `resolvedAt` comes from a player's device.

**What identifies a result**

| | Key | Why |
|---|---|---|
| Classic | `round.id` + `resolvedAt` | Undo deletes the round, and playing it again creates a new `round.id` |
| Brackets | `round.id` + `voteNumber` + `resolvedAt` | Undo keeps `round.id` and raises `voteNumber`. A revote also raises it. `resolvedAt` is server time |
| Merger, either mode | The same key, with `merge.toId` present | Chooses the merger reveal in place of the draw |

`resolvedAt` is compared for equality only. Remembering the last key played stops a repeated delivery, re-render, bio edit or late portrait from replaying it.

**Undo.** The key disappears, which cancels a running effect. In Classic the previous round's result returns to the screen. It was never seen unresolved in that step, so it settles.

**Brackets cases**

- *Correcting a result* goes from resolved to resolved and keeps the original `resolvedAt`. It does not play.
- *An affected round* still carries its old result, so read `status`, not `winner`, to tell whether it is resolved.
- *Recording a repair without replaying it* sets `isRevision` and a new `resolvedAt`. Recommended: do not play, since nobody just watched that round. A replayed round is a normal live result and plays.
- *The final* moves straight to the championship review, which does not use `RoundResult`. Stage 2 must decide what its reveal looks like.

**Several changes at once.** If a result and the next round arrive together, show the newest state and play nothing.

## Download sizes

Gzip bytes from `test:perf`, highest of three samples.

| | Startup (cap 185,000) | Session |
|---|---:|---:|
| Before the branch | 167,570 | 199,494 |
| With the setting and Motion loading | 168,162 (+592) | 203,457 (+3,963) |
| With the card movement | 168,148 (+578) | 204,096 (+4,602) |

Motion's own file is about 3,200 of the session increase and none of the startup. The rest is this stage's code.

## Bugs

Found checking task 1 at `5407c5b`. Both are fixed, with assertions in `navigation.pw.js`.

1. **Fixed. Minor: Space does not save the followed choice.** With no choice saved, open the account menu, Tab to the selected option and press Space. Expected `Your choice on this device`, as a tap gives. It stays `Following your device` and nothing is saved, because Chromium sends no click for Space on a checked radio. Moving to another option and back does save it.
2. **Fixed. Minor: the selected option is invisible in forced colors** (Windows high contrast). Only the background marks it, and forced colors removes that, leaving a slightly heavier label. Screen readers still get the right state. Expected a visible mark on the selected segment.

Checking tasks 2 to 4 at `d47a176` found no new bugs. `card-motion.pw.js` covers the table around a moving card.

Review of `7691571` approved with two small gaps, both closed: a scrollbar appearing while a card opens is now measured (it could briefly clip a bio), and a test proves Off never downloads Motion.
