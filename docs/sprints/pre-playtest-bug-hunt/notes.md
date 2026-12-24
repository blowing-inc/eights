# Notes

- The owner approved all six fixes on 2026-12-24.
- Apply the migration before the site is updated. With the new page and the old rule, a player who voted for someone else cannot decline or write an evolution.
- Found while testing and fixed separately: Realtime reports a channel as subscribed before it is connected to the database. After an idle spell that took one to two seconds locally, and changes saved in between were never sent. `src/listen.js` reads again when the server says changes are flowing. The hosted delay has not been measured.
- Still stops with the alarm when someone else saves first: results, undo, starting a round, ending a game, removing a player and editing a combatant.
- Fixes stack on the open PRs, as the owner asked.
- The Edge Functions import from esm.sh. Where that is blocked, bundle supabase-js into a throwaway copy of the functions.
