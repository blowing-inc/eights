# Eights MVP roadmap

The five automated testing priorities are complete. This is the remaining work before calling the friends-only game ready. Keep the [live checklist](revival-remaining-work.md#live-playthrough) for recording human observations and the [deployment checklist](deployment.md) for bringing it online.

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
- **Next navigation pass.** Check nested dialogs and administrative tabs, focus on return, logout and identity changes, and rapid navigation with slow requests. Review room setup and other remaining text inputs for lost work. Exercise physical Back gestures and backgrounding during the live playthrough.

## Other pre-playthrough work

- [ ] **Interaction review.** Walk host, guest, returning player, helper and spectator flows. Fix dead ends, unclear prompts, silent failures and confusing game terminology.
- [ ] **Accessibility and phones.** Check keyboard order, visible focus, dialog dismissal, touch targets, zoom, small screens and the on-screen keyboard with long names and bios.
- [ ] **Administrative consistency.** Compare the admin statistics preview and repair against stored outcomes for partial draws, all advance, merges, reactions and undo. The recalculation helper currently skips rounds without a single winner. Verify that a second repair proposes no changes.
- [ ] **Performance.** Measure startup, bundle size, repeated requests and slow transitions on a representative phone. Prioritize delays that disrupt the table.

## Release milestones

- [ ] Complete the multi-device playthrough, including a dropped host and guest recovery. Record issues without credentials.
- [ ] Correct playthrough findings and add regression cases. Retest the affected flows.
- [ ] Verify fresh hosting configuration, backups and a restore rehearsal before relying on hosted history.
- [ ] Smoke-test the hosted game after an authorized deployment.

Keep [portraits, motion and shared infrastructure for other modes](backlog.md) deferred until the core game works well at the table.
