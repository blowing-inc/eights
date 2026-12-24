# Notes

- The owner approved all six fixes on 2026-12-24.
- Apply the migration before the site is updated. With the new page and the old rule, a player who voted for someone else cannot decline or write an evolution.
- Found while testing and not fixed: when nobody has been online for a while, the local Realtime server drops changes for about two seconds after it reports a channel as ready. A page opened in that window can miss a join or the start of the game until the next change. Later connections were ready in about 10 ms. Not checked on the hosted project.
- Still stops with the alarm when someone else saves first: results, undo, starting a round, ending a game, removing a player and editing a combatant.
- Fixes stack on the open PRs, as the owner asked.
- The Edge Functions import from esm.sh. Where that is blocked, bundle supabase-js into a throwaway copy of the functions.
