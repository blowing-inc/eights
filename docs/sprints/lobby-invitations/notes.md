# Lobby invitations

Brief: an invited player who joins with the room code still shows as "invited". Reproduce it, then try the rest of the invitation flow and fix the clear bugs.

## Found and fixed

Each was reproduced in local games first. The lobby list was wrong in Classic and Brackets alike.

- An invited player who joined another way was listed twice, as a player and as invited. The same could happen for a moment after an ordinary Accept.
- If the host then removed that player, they were listed as invited again and could accept their way back in.
- The host never learned of a declined invitation until somebody else joined or left.
- Accepting an invitation the host had canceled still gave a seat.
- Accepting one for a game that had started made it vanish without a word.
- Two people accepting at once, a second device or a spectator's Accept stopped with an unhandled error.
- A failed send, cancel or decline said nothing, and a failed cancel left the host's list.
- A double tap in Brackets sent two invitations.

## Left alone

- Two people accepting at the same moment: one is asked to tap Accept again, as with a room code on this branch. PR 200's `updateRoom` saves again by itself. Use it in `acceptInvitation` once both are in.
- A spectator cannot become a player. The server refuses it, so changing that is a game rule for the owner. Accept now says so.
- The host's list asks again every ten seconds while somebody is still invited. Live updates would need `room_invitations` in the Realtime publication, which is a schema change.
