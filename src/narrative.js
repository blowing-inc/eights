// Narrative copy: ticker messages and future flavor text (match intros, evolution
// announcements, series recaps). Pure module — no Supabase, no React.
// Owns: buildTickerMessages, roundOutcome and all player-facing copy generation.
// Does not resolve game state — reads completed round and room data and formats
//   it as text strings.

import { bracketHeadline, isBracket, isPublished } from './bracketRules.js'
import { tiedCombatants } from './matchup.js'

// ─── Round outcomes ───────────────────────────────────────────────────────────

const list = names => names.length < 3 ? names.join(' and ') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1)

/**
 * What happened in one round, readable by someone who was not there.
 * Returns { title, story, quotes }. The story names the opponents, since they
 * are the reason a form changed. quotes holds what the table wrote about it.
 * hasEnded says the game is over, so an open round will never get a result.
 */
export function roundOutcome(round, hasEnded = false) {
  const { winner, evolution, merge } = round
  if (winner) {
    const beaten = round.combatants.filter(c => c.id !== winner.id).map(c => c.name)
    const cause = beaten.length ? 'beat ' + list(beaten) : 'stood alone'
    return evolution
      ? { title: winner.name + ' wins and becomes ' + evolution.toName, story: winner.name + ' ' + cause + ' and became ' + evolution.toName + '.', quotes: [evolution.toBio].filter(Boolean) }
      : { title: winner.name + ' wins', story: winner.name + ' ' + cause + '.', quotes: [] }
  }
  const tied = tiedCombatants(round).map(c => c.name)
  if (merge) {
    const parents = list(merge.fromNames || tied)
    return { title: parents + ' merge into ' + merge.toName, story: parents + ' drew with each other and became ' + merge.toName + '.', quotes: [merge.mergeNote, merge.toBio].filter(Boolean) }
  }
  if (!round.draw) return { title: hasEnded ? 'No result recorded' : 'No result yet', story: '', quotes: [] }
  const advance = round.drawOutcome === 'all_advance'
  return { title: list(tied) + ' draw', story: !advance ? 'No one advances.' : tied.length === 2 ? 'Both advance.' : 'They all advance.', quotes: [] }
}

// ─── Ticker messages ──────────────────────────────────────────────────────────

/**
 * Accepts the raw rooms array directly so it can be unit tested without a
 * network call.
 */
export function buildTickerMessages(rooms) {
  // A bracket in progress can still be corrected, so only published ones make the news.
  const valid = (rooms || []).filter(r => r && !r.devMode && (!isBracket(r) || isPublished(r)))
  const winRounds  = valid.flatMap(r => (r.rounds || []).filter(rd => rd.winner))
  const drawRounds = valid.flatMap(r => (r.rounds || []).filter(rd => rd.draw && !rd.winner && !(rd.merge && isBracket(r))))
  const players = [...new Set(valid.flatMap(r => (r.players || []).filter(p => !p.isBot).map(p => p.name)))]

  const stats = {}
  valid.forEach(r => {
    Object.values(r.combatants || {}).flat().filter(c => !c.isBot).forEach(c => {
      if (!stats[c.name]) stats[c.name] = { wins: 0, losses: 0, draws: 0 }
      stats[c.name].wins   += c.wins   || 0
      stats[c.name].losses += c.losses || 0
      stats[c.name].draws  += c.draws  || 0
    })
  })

  const msgs = []
  const pick = arr => arr[Math.floor(Math.random() * arr.length)]

  ;[...winRounds].sort(() => Math.random() - 0.5).slice(0, 10).forEach(rd => {
    const w = rd.winner.name
    const losers = (rd.combatants || []).filter(c => c.id !== rd.winner.id).map(c => c.name)
    if (!losers.length) return
    const l1 = losers[0], l2 = losers[1]
    msgs.push(pick([
      `Can you believe ${w} took down ${losers.join(' and ')} in single combat?`,
      `JUST IN: ${w} has defeated ${l1}. ${l1} could not be reached for comment.`,
      `In a bout for the ages, ${w} demolished ${l1} into fine powder.`,
      `${w} wins again. ${l1} is reportedly reconsidering their life choices.`,
      l2 ? `${w} somehow beat both ${l1} AND ${l2}. The physics community is disturbed.`
         : `The council has ruled that ${l1}'s loss to ${w} was, quote, "totally deserved."`,
      `Eyewitnesses describe the scene: ${w} victorious, ${l1} inconsolable. Details at 11.`,
      `${l1} entered the arena confident. ${w} had other plans.`,
      `Officials confirm ${w} defeated ${l1}. No further explanation was provided.`,
    ]))
  })

  valid.filter(isPublished).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 3)
    .forEach(room => msgs.push('CHAMPIONSHIP DESK: ' + bracketHeadline(room)))

  ;[...drawRounds].sort(() => Math.random() - 0.5).slice(0, 3).forEach(rd => {
    const names = (rd.combatants || []).map(c => c.name)
    if (names.length < 2) return
    msgs.push(pick([
      `${names[0]} and ${names[1]} fought to a draw. The council is still arguing about it.`,
      `DRAW DECLARED. ${names[0]} vs ${names[1]}. Nobody won. Everyone lost.`,
      `${names[0]} and ${names[1]} were so evenly matched it became a diplomatic incident.`,
      `The arena officially ruled ${names[0]} vs ${names[1]} a draw. Both parties are unsatisfied.`,
    ]))
  })

  Object.entries(stats).forEach(([name, s]) => {
    if (s.losses >= 4) msgs.push(pick([
      `Breaking news: ${name} has now lost ${s.losses} times. Thoughts and prayers.`,
      `${name} is ${s.wins}-${s.losses}. Statistically speaking, rough.`,
      `Sources close to ${name} say they are "doing fine." They are not fine.`,
    ]))
    if (s.wins >= 4 && s.losses === 0) msgs.push(pick([
      `${name} sits at ${s.wins}-0. Suspicious. Very suspicious.`,
      `Nobody has beaten ${name} yet. The arena is getting nervous.`,
      `ALERT: ${name} remains undefeated. An investigation has been opened.`,
    ]))
    if (s.wins >= 3 && s.losses >= 3) msgs.push(
      `${name} is ${s.wins}-${s.losses}. A complicated legacy. A messy record. A legend, maybe.`
    )
  })

  ;[...players].sort(() => Math.random() - 0.5).slice(0, 4).forEach(p => msgs.push(pick([
    `Greetings, returning player ${p}. The arena remembers. The arena judges.`,
    `${p} is back. Somebody warn the others.`,
    `A warm welcome to ${p}, who has definitely lost sleep over these matches.`,
    `${p} has rejoined the arena. Their combatants tremble with anticipation.`,
  ])))

  msgs.push(
    "Today's forecast: chaotic neutral with a high chance of upsets.",
    "All combatants are equal. Some are just more equal than others.",
    "The council reminds you: it's not personal. Actually, it's extremely personal.",
    "Scientists are baffled. Philosophers are concerned. Combatants are ready.",
    "No crying in the arena. This is your only warning.",
    "The loser will not be forgotten. Neither will the winner. We forget nothing.",
    "New challenger approaching. Old challenger still sulking in the corner.",
    "The arena does not accept appeals, complaints, or requests for recounts.",
    "Fun fact: 100% of combatants who have never lost are currently undefeated.",
    "Management is not responsible for emotional damage caused by game results.",
    "Somewhere, a combatant is preparing. It probably won't help.",
    "Submit your 8. Destiny will handle the rest.",
    "This ticker is legally distinct from sports journalism.",
    "Please do not taunt the combatants. They are doing their best.",
    "Win or lose, everyone goes home with a story. Losers go home with two.",
  )

  return msgs.sort(() => Math.random() - 0.5)
}
