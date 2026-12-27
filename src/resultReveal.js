// Moves the cards of a round from where they stood during the vote to where the result
// puts them. The page changes first and is complete at once. Motion then draws each card
// from its old place, so an interrupted or missing reveal still ends on the right screen.
//   data-combatant  a card, found again by id after VoteScreen gives way to the result
//   data-arrives    what the result adds around the cards
import { flushSync } from 'react-dom'
import { currentMotion } from './hooks/useMotionSetting.js'
import { mergeAppears, mergeArrives, mergeAside, mergeParent, reducedFade, resultArrives, resultFront, resultSettle } from './motionPresets.js'
import { canMove, drawAt, endMoves, middle, placeOf, play as move, restsOf } from './moves.js'

let isRevealing = false
// True only while the page first shows a result everyone was watching for.
export const isResultRevealing = () => isRevealing

const cards = () => [...document.querySelectorAll('[data-combatant]')]

// How many movements of the reveal are still running.
let revealing = 0
const endListeners = new Set()
let isSettingUp = false
function finishReveal(interrupted) {
  if (!endListeners.size) return
  const pending = [...endListeners]
  endListeners.clear()
  for (const fn of pending) fn(interrupted)
}
// Runs once the current reveal finishes (or right away if none is running).
// Passed `true` when interrupted by endMoves so callers can snap open without extra motion.
export function whenRevealEnds(fn) {
  if (!isSettingUp && !revealing) {
    fn(false)
    return () => {}
  }
  endListeners.add(fn)
  return () => endListeners.delete(fn)
}

function play(element, keyframes, options) {
  revealing++
  move(element, keyframes, options, interrupted => {
    if (--revealing) return
    if (interrupted) finishReveal(true)
    else flushSync(() => finishReveal(false))
  })
}

function moveCard(card, from, rest, coverflowMetrics, kind) {
  // A losing row can be much wider than the card it was, and must not shrink to a sliver.
  const size = Math.max(0.6, Math.min(1, from.width / rest.width))
  const start = lift => drawAt(rest, middle(from), from.top, size * lift)
  const end = placeOf(card, rest, coverflowMetrics)
  // The winner lifts off the table first. In a draw nobody comes forward, so the tied
  // cards ease back together instead.
  if (card.hasAttribute('data-front')) play(card, { transform: [start(1), start(kind === 'draw' ? 0.96 : 1.05), end] }, resultFront)
  else play(card, { transform: [start(1), start(1), end] }, resultSettle)
}

// Two parents or more, they all meet at one point: where the new form will stand.
function mergeCards(round, places, rests, coverflowMetrics) {
  const all = cards()
  const made = all.find(card => card.dataset.combatant === round.merge.toId)
  const parents = all.filter(card => card.closest('[data-depth=parents]'))
  if (!made || !parents.length) return false
  const goal = rests.get(made)
  const x = middle(goal), y = goal.top + Math.min(goal.height, 160) / 4
  for (const card of all) {
    const from = places.get(card.dataset.combatant)
    const rest = rests.get(card)
    const end = placeOf(card, rest, coverflowMetrics)
    if (card === made) {
      play(card, { opacity: [0, 0, 1, 1] }, mergeAppears)
      play(card, { transform: [drawAt(goal, x, y, 0.8), drawAt(goal, x, y, 0.8), drawAt(goal, x, goal.top - 4, 1.02), end] }, mergeArrives)
      continue
    }
    if (!from) continue
    const size = Math.max(0.6, Math.min(1, from.width / rest.width))
    if (!parents.includes(card)) {
      const start = drawAt(rest, middle(from), from.top, size)
      play(card, { transform: [start, start, drawAt(rest, middle(from), from.top + 10, size * 0.97), end] }, mergeAside)
      continue
    }
    const away = { x: middle(from) - x, y: from.top - y }, far = Math.hypot(away.x, away.y) || 1
    const side = Math.sign(Math.round(away.x))
    const start = drawAt(rest, middle(from), from.top, size)
    const apart = drawAt(rest, middle(from) + away.x / far * 14, from.top + away.y / far * 14, size, side * -8)
    play(card, { transform: [start, apart, drawAt(rest, x, y, size * 0.92), drawAt(rest, x, y, size * 0.86), end] }, mergeParent)
  }
  return true
}

export function revealResult(result, update) {
  const level = result ? currentMotion() : 'off'
  if (level === 'off' || !canMove()) return update()
  const places = new Map(cards().map(card => [card.dataset.combatant, card.getBoundingClientRect()]))
  isSettingUp = true
  try {
    endMoves() // a page or a round still coming in gives way to the result
    isRevealing = level === 'full'
    try { flushSync(update) } finally { isRevealing = false }
    const currentCards = cards()
    const arrivals = document.querySelectorAll('[data-arrives]')
    if (level === 'reduced') {
      for (const element of [...currentCards, ...arrivals]) play(element, { opacity: [0, 1] }, reducedFade)
      return
    }
    const { rests, coverflowMetrics } = restsOf(currentCards)
    const hasMerged = result.kind === 'merge' && mergeCards(result.round, places, rests, coverflowMetrics)
    if (!hasMerged) for (const card of currentCards) {
      const from = places.get(card.dataset.combatant)
      if (from) moveCard(card, from, rests.get(card), coverflowMetrics, result.kind)
      else play(card, { opacity: [0, 1] }, resultArrives)
    }
    for (const element of arrivals) play(element, { opacity: [0, 1] }, resultArrives)
  } finally {
    isSettingUp = false
    if (!revealing) flushSync(() => finishReveal(false))
  }
}
