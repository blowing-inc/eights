# Combatant career story

Spec for [#198](https://github.com/blowing-inc/eights/issues/198). The issue holds the scope and decisions. This adds the rules, the design and the checks.

## Today

- `GlobalCombatantDetail` shows totals, superlatives, head-to-head and bracket finishes. It shows no debut and no streak. The On fire badge covers one game.
- `getCombatantRoundHistory` already reads every room for head-to-head. It returns an empty list when the read fails, so the page can't tell a failure from no history.

## Rules

**What counts**
- Results come from `roundResultFor`. A null result, such as being left out of a merge, neither extends nor ends a run.
- Skip dev games and unpublished brackets, exactly as `computeCombatantRivalries` does. Share that rule instead of copying it.
- A run belongs to one form, like the totals on the page. The owner chose this.

**Order**
- Rounds in one game stay in round order. A bracket round repaired after a correction gets a new resolve time, which must not move it after the rounds that followed.
- Across games, order by when rounds were resolved, so two games played side by side interleave. A round with no resolve time uses its start time, then the game's. A round with no time at all stays in its place within its game and moves no other round.
- The date shown is the round's own, or its game's. The order uses a separate key, so a round never shows another round's date. A round with no date shows none.
- Use the server's time. Older rounds without one use the time from the player's device.

**How a run ended**
| Round | Line |
|---|---|
| Lost to a winner | Beaten by that winner |
| Lost while others shared the win | Beaten by all of them |
| Lost while others drew and nobody won | Lost a round nobody won |
| Drew | Ended in a draw with the others who drew |
| Nothing yet | Still going, with no round to open |

**Names** come from the round's snapshot, so a later rename doesn't rewrite the record.

## Design

- A new `CombatantStory` component. It reuses the `.career` card and list rows, so it follows light, dark and any later restyle without new CSS.
- Heading **Story**. Each row has a small label (Debut, Best run, How it ended, Current run), one bold line, then the date, game code and round.
- Rows are buttons in a list, in the order above, at least 44px tall. Best run and Current run open the round where the run began. "Still going" is plain text.
- Long names wrap. Nothing animates.
- Nothing shows while the record loads. No spinner for a section that may never appear.

Sample copy: "Fought Kevin and Moss, and lost". A debut that ended in a merge says "Merged with Moss into The Damp Garden", and a shared win says "Shared a win with Moss". "Won 5 in a row". "Beaten by Gravy Boat Captain".

## States

| State | Shows |
|---|---|
| No resolved rounds | No section |
| Rounds, but no run of two | Debut only |
| Loading or a failed read | No section |

Hosts, spectators, guests and accounts all see the same page. The quick record sheet opened during a game is unchanged.

## Acceptance checks

1. Wins in two games, then a loss in a third, show one run across the games and name the winner.
2. A draw ends a run and credits nobody.
3. A shared win extends a run. So does winning as a merge parent.
4. In a round of three or more, a loss names the winner and not another loser. Joint winners are all named.
5. Two runs of equal length show the earlier one.
6. Undoing the last win shortens the run on the next visit.
7. A repaired bracket round keeps its place before later rounds.
8. Unpublished brackets and dev games change nothing.
9. Each row opens its own round, in Classic and in Brackets. Back returns to the combatant at the same scroll position.
10. A guest sees the same story as an account.
11. The page makes no more room reads than before.
12. A failed read shows no Story section.
13. At 320px a long name wraps. A screen reader reads the rows in order with their labels.

## Out of scope

Leagues, Captain, tenure, traps survived, records across a whole lineage, new badges, and the in-game record sheet.
