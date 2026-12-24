# Eights MVP roadmap

Eights is in development. Friends are playing with no guarantee of uptime or data retention. Keep the [live checklist](revival-remaining-work.md#live-playthrough) for observations. The five automated testing priorities are complete.

## Current priorities

- **Priority −1 — ongoing play with friends.** Playtesting is underway. Keep collecting feedback, fixing problems and retesting alongside every project. The release checks below cover a particular build. Completing them doesn't end playtesting.
- **Readiness is on hold.** Wait for an explicit MVP+ readiness request before starting a hosting, backup or release review. In the meantime, flag catastrophic risks such as imminent widespread data loss or a service compromise. Continue to preserve existing records in feature work.
- **Doc & UX pass and automated pre-check.** Completed on the `mvp-precheck` branch (user guide, Help modal, `CLAUDE.md`, deployment checklist, and full automated suites). Manual playthrough checks remain open below, and Cloudflare hosting/publish steps stay deferred (Supabase + Vercel are used for current testing).
- **Second mode — [Brackets](brackets.md).** Built as its own choice at room creation, apart from the Users Lounge and leagues. Playtest it with friends next.
- **Alongside the MVP — [motion and presentation](eights-motion-presentation-plan.txt).** A separate contributor is taking this on in [#181](https://github.com/blowing-inc/eights/issues/181), one reviewed stage at a time. MVP work doesn't wait for it. Later sequences and arena themes stay on hold until after the MVP.
- **On hold — [TV mode](tv-mode.md), [portrait additions](eights-klecks-portrait-plan.txt), leagues and league awards.** Revisit leagues after weeks or months of playing seasons, once the group can say what it misses across seasons.

## Navigation first

Build refresh recovery and protection for unsaved work into each slice. Use browser history for deliberate movement between screens. A room changing phase, a saved result arriving twice or a host returning should never add a Back step. Back must never undo a round, submit a form or surrender a seat.

1. **History and browsing.** Match browser Back, Forward, mouse buttons, phone gestures and on-screen Back. Cover Workshop and sign-in, The Archive, fighter and arena details, players and profiles. Return to the originating list with its search, filters, page and scroll position. Preserve the path across reload.
2. **Refresh and session continuity.** Cover create/join, invites, My open lobbies, active players, spectators and links. Restore by ID against the current verified identity. Fetch the current room phase and authority, handle expired seats or missing rooms, and keep a clear route home. Never put PINs, recovery secrets, session tokens or snapshots of private forms in URLs or browser history.
3. **Unsaved work.** Cover roster edits before autosave, failed writes, Workshop creations, bios, evolution and merge text. Keep edits on canceled navigation, offer a deliberate discard and clear warnings only after a confirmed save or discard. Test reload and tab close separately. A phone can terminate a tab without warning. Separate any recoverable drafts by player, room, round and action, and never submit recovered text automatically.
4. **Remaining paths.** Walk The Chronicles, seasons, game summaries, help, administrative views and nested dialogs. Close the innermost view first. Check focus restoration, logout, stale Forward entries and rapid navigation during loads. Avoid reviving past authority or replaying a one-time link.

Use desktop and phone Playwright tests for each slice. Include direct entry, refresh, browser and in-app navigation, canceled exits, failed saves and stale destinations. Keep the existing visual references and real Supabase rehearsals as regression checks. Verify physical phone gestures and backgrounding at the table.

### Navigation progress

- Browser history covers Workshop, The Archive, player profiles, rooms, The Chronicles, seasons, game summaries and help. Reload restores a destination in the same tab. Sharing still uses explicit invite, spectator and summary links.
- Reopening a seat checks the current player and room phase. A removed player gets a way home. To rehearse host loss, leave the app or close the tab. Reloading reconnects the host.
- Workshop, fighter bios, draft entries, evolution and merge writing, and season edits have exit warnings. Canceling keeps the editor open. Only confirmed saves, including draft autosaves, can be relied on after a reload. Browser warnings cannot prevent data loss when a phone kills a tab.
- Admin tabs follow Back and Forward and recheck the admin session on return. Help and combatant records support Escape. A record has its own Back steps, including heritage links. Closing one keeps the underlying ballot mounted. Room setup warns before discarding edits.
- **Table checks.** Exercise physical Back gestures, phone backgrounding, a slow rejoin and switching accounts on a shared browser. Confirm the keyboard returns to a useful control after closing a record or leaving a long list.

## Checks during play

- [ ] **Interaction review.** Join distinguishes a failed lobby check from an empty list and retains the code through retries. Revoking guest recovery requires confirmation. Guest hosting prompts now describe temporary assistance. Failed username checks stay on sign-in. Failed chat sends retain the message for retry in the open round. Check the wording and recovery paths with the group, especially when a host or delegate leaves.
- [ ] **Accessibility and phones.** Axe scans, touch target checks, keyboard account and switch controls, PIN entry, picks, focus return, dialog dismissal, and names too long for a line on a 320 px phone have automated coverage. Check zoom, touch targets, screen reader announcements and on-screen keyboard behavior on real phones.
- [x] **Administrative consistency.** Tested [stats repairs](../supabase/README.md#checking-combatant-stats) against partial draws, all advance, merges, reactions and undo. The scan rejects incomplete reads and changed previews. Stale writes fail visibly. A verified repair leaves nothing to fix.
- [ ] **Performance.** [Automated phone checks](../README.md#phone-performance) cover startup, response sizes, repeated requests and late-game transitions. Verify invitation, background recovery, voting, Stats and reveal on physical phones during the group playthrough.

## Deferred MVP+ readiness review

- [ ] Complete the multi-device playthrough, including a dropped host and guest recovery. Record issues without credentials.
- [ ] Correct playthrough findings and add regression cases. Retest the affected flows.
- [ ] Use the [deployment checklist](deployment.md) to verify hosting configuration, backups and a restore rehearsal before relying on hosted history.
- [ ] Smoke-test the hosted game after an authorized deployment.

Check drawing on real phones during the playthrough. Keep general framework work for a [dedicated design pass](backlog.md#future-game-modes-and-minigames).
