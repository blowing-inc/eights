# Users Lounge

**Status: proposed. Nothing here is approved or built.** This is the design document [issue 35](https://github.com/blowing-inc/eights/issues/35) asks for before any implementation. [Three choices](#choices-for-the-owner) belong to the owner. The rest are proposals with their reasons.

The Lounge is where friends collect the combatants their games made famous. Each card is the only one of its kind, and it remembers how it got to whoever holds it. Classic and [Brackets](brackets.md) make the story. The Lounge gives people a piece of it to keep, trade and play with.

## What came from the issue

- Combatants are released as collectible one-of-one cards. Players draft, trade and wager them.
- Minigames include Airplane, Football and **8s with your deck**. Airplane and Football keep no history by default.
- Two questions need answers here: what "one of one" means when a combatant appears in many games, and how wagers are settled, disputed and undone.

## Words

These enter the [glossary](glossary.md) when the first stage is built.

| Term | Meaning |
| --- | --- |
| Lounge card | The single collectible of one combatant. Called a card inside the Lounge. Elsewhere "card" still means the combatant's panel on screen. |
| Maker | Whoever owns the combatant. The credit never moves with the card. |
| Holder | Whoever has the card now. Holding gives no right to edit, draw or evolve the combatant. |
| Deck | All the cards one player holds. The "arena deck" in Brackets is unrelated. |
| Drop | The picks a finished game opens. Not called a draft, which is already The Fight Card. |
| Pick | Taking one card from a drop. |

## One of one

**One combatant record, one card, forever.** An evolution or merge already creates its own combatant with its own name, bio and record. So it already has its own identity, and gets its own card.

| Case | What happens |
| --- | --- |
| The combatant plays another game, series or season | Same card. The new game joins its story. No reprints or season editions. |
| It evolves | The new form can be released as a new card. The old card stays with its holder and shows what it became. |
| It merges | The merged form gets one card, however many players own it. Each parent keeps its own. |
| Two players draft the same combatant in one game | One combatant, so one card. |
| Its name, bio or portrait changes | The card shows how it looked when picked, and can switch to now, like **Then** and **Now** on a round. |
| Two people reach for it at once | The database allows one card per combatant. The second person is told it has gone and picks again. |
| Its maker moves it back to the Stash | The card stays. Someone already holds it, and the games it came from still show it. |

Holding an early form gives no claim on later ones. That keeps a rivalry possible: one friend holds Steve, another holds Steve with an Eye Patch.

## Getting cards: the drop

Each finished game opens one drop for the people who played it.

1. A drop opens when a Classic game completes or a championship is published. Games that ended early, were cancelled or ran in dev mode open none. Neither does a Lounge game.
2. It offers every combatant from that game that is in The Cast and has no card yet, including forms the game created.
3. Each human player gets up to **two picks**. Order is drawn once by lot, then runs back the other way for the second pick. Four games make a deck of eight.
4. Picking your own creation is allowed.
5. No one can stall it. The game host can skip a turn. A skipped player keeps the pick and can use it on whatever is left, whenever they return.
6. What nobody picks stays free, and is offered again the next time that combatant plays.

Games already in The Chronicles can open their drop too, so past nights count. Where the same combatant is in several, the first pick wins.

There is no store, currency, pack or timer. Cards come only from playing together, which is what keeps them worth telling stories about.

**Guests** can pick and hold cards, because a guest has a real identity that registering preserves. Trading and wagering need an account. A lost guest session would otherwise strand a card that someone else gave up something for, and a recovery link lets its holder act as that guest. Bots and spectators never pick.

## The card

Story first, stats second, as in The Cast. A stranger should get the joke.

- **Front:** portrait, name, bio and maker as they were when picked.
- **How it got here:** the game it came from, what made it (for a variant, who its parent beat), then every pick, trade and wager with names and dates.
- **Since then:** what it became, and its record in The Cast.

The card adds a link and holder to the combatant's page in The Cast. That page stays the full record.

## Trading

- Offer any number of your cards for any number of theirs, with a note if you like. A gift is an offer that asks for nothing.
- An offer reserves nothing. You can make several. If a card in an offer moves or is staked, the offer lapses and says why.
- Accepting swaps everything together or not at all.
- The person offering can withdraw. The person receiving can decline. Offers don't expire.

**Going back on a trade.** Either side can choose **Trade back**, which offers the reverse. Both must agree. For a mistake neither can settle, or a misused account, an admin can return the cards. Each of these is a new line in the card's history. Nothing is erased.

## Wagers

Cards are the only stake. Never money, points or anything outside the game.

1. Two holders each stake one or more cards on a round or game they name. The stakes needn't match. Both accept before it starts.
2. Staked cards can't be traded or staked again. They stay with their holders, marked as staked.
3. The game's saved result decides who won the wager. The Lounge never judges.
4. The loser gets **Hand it over**. The card moves when they tap it.

| Case | What happens |
| --- | --- |
| Draw, merge, cancelled game or early end | The wager is off. Stakes are released. |
| Either player changes their mind before the start | They can call it off alone. After the start, both must agree. |
| The loser disputes the result | They choose **Contest** and say why. The other player can call it off or leave it standing. The table sorts out the rest. |
| The loser never answers | The card stays put, marked as owed, and can't be traded or staked. Both can still agree to call it off. |
| The host undoes or corrects the result before the handover | The wager follows the corrected result. |
| The result is corrected after the handover | The card stays where it is. Both see the correction, with **Trade back** beside it. |
| The host has a card at stake | Allowed, and shown to the table. The host already decides every result, so the answer is to be open about it. |

A friend who won't pay up is part of the story. The handover tap costs a little certainty and removes the need for referees, timers and automatic reversals.

## Playing with cards

### 8s with your deck

A Classic game where everyone brings cards in place of a draft.

- The host chooses the roster size, from 3 to 12, up to the smallest deck at the table. Everyone picks that many cards.
- It uses Classic rounds, votes, reactions and chat, with draws on and evolutions and merges off. A card is a finished form. New forms come from ordinary games.
- It is saved in The Chronicles as a Lounge game and shows on the cards that played.
- It has **its own record**. Cast wins and losses don't change, so a strong deck can't pad a combatant's career. It opens no drop and belongs to no series or season.

### Airplane and Football

Narrative games that keep no history by default, as the issue says. At the end, any player can choose **Keep this story** to save it. The issue gives only their names, so each needs a short description of play from the owner before it can be designed.

## Where it lives

**The Lounge** becomes a sixth place on the home screen, after The Workshop. Inside: your deck, open drops, offers and wagers waiting on you, and other players' decks. A finished game links to its drop. Every screen has a way back, and leaving never loses a pick or an offer.

Screens get their own design step in each stage, once these rules are settled.

## When records change

- **A final round undone or a championship reopened.** If a carded combatant no longer appears in any finished game, its card is **withdrawn**: kept with its history, but not tradable, stakeable or playable. It returns to the same holder if the combatant appears in a finished game again. The holder also gets that pick back, and keeps both if the card returns.
- **A combatant deleted by an admin.** The card is withdrawn and still shows what it stored when picked.
- **A guest registers or an admin combines two accounts.** Cards, picks, offers and wagers move to the kept account. Offers and wagers between the two are called off.

## Data

Four public tables and their writes. No change to how rooms or combatants are stored.

| Table | Holds |
| --- | --- |
| `lounge_cards` | One row per card, with a unique `combatant_id`, the holder, status, and the name, bio, portrait and maker when picked |
| `lounge_card_events` | Every pick, trade, stake, handover, withdrawal and admin return, with both names as they were. Rows are only added. |
| `lounge_drops` | One row per game: the order, the picks used and skipped |
| `lounge_deals` | Offers and wagers, their cards, state and the result they settled on |

- **The holder is stored as well as the events.** It could be read from the last event. Storing it gives trades one row to lock and makes decks quick to list. Only the function that adds an event may change it.
- **Writes go through database functions** that check the current player, lock the cards in a fixed order and record the event in the same transaction. The tables have no direct write access. Public IDs prove nothing.
- **Picks don't save the room.** Classic writes the whole room at once, so simultaneous saves there can refuse each other. Drops use their own call.
- **Everything in the Lounge is readable by anyone**, like The Cast. Combatants Brackets is still hiding are never offered.
- **A Lounge game** is a Classic room with a saved setting, not a third mode. `apply_round_stats` must skip it, and career pages must label it.
- **Existing jobs to extend:** guest linking and account merging, the admin export (which lists its contents by hand), and undo or reopening.
- Rules go in a pure `lounge.js` with unit tests. No backfill: old games open a drop when someone asks.

## Building it

Each stage works by itself and gets its own sprint and PR.

1. **Collect.** Drops, decks, the card and its history, withdrawal, account moves and export.
2. **Trade.** Offers, gifts, trade back and admin returns.
3. **Play.** 8s with your deck.
4. **Wager.** After trading and Lounge games have been played with for a while.
5. **Airplane and Football.** After the owner describes them.

### Acceptance checks for stage 1

1. Two players picking the same combatant at the same moment produce one card. The other player sees that it has gone and still has their pick.
2. A combatant that has a card is never offered again, in any game or season. Its evolution is.
3. A completed Classic game and a published bracket each open one drop. Early-ended, cancelled and dev games open none.
4. Only human players from that game can pick, twice at most, in the drawn order. Reloading keeps the order.
5. A skipped player can return later and pick from what is left.
6. A guest can pick, then register, and still hold the card.
7. Editing the combatant afterward leaves the picked version readable on the card.
8. Undoing the final round withdraws a card whose combatant appears in no other finished game, keeps its history and returns the pick.
9. No player can create, move or change a card except through a pick, including by calling the API directly.
10. Linking a guest, merging accounts and the admin export all include cards.
11. A stranger opening a card can tell what the combatant is, how it came to be and who has held it.
12. The Lounge works on a phone and by keyboard, and every screen has a way back.

## Choices for the owner

| Choice | Proposed | Instead |
| --- | --- | --- |
| What is one of a kind? | Each form has its own card | One card for the whole lineage, which changes as the character evolves |
| How are cards released? | A drop after each finished game, for its players | A scheduled drop for everyone, or makers release their own |
| What does a wager risk? | The card, handed over by the loser | The card, moved automatically, or a loan that comes back |

Still needed, and holding up only stage 5: how Airplane and Football are played.

## Left out

- Money, currency, packs, rarity levels and rankings of collections
- Copies, reprints and special editions
- Cards as a requirement for anything in Classic or Brackets
- Wagers among three or more players
- Borrowing a friend's cards for a Lounge game. Revisit if small decks keep people out.
