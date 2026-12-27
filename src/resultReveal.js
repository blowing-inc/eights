// Moves the cards of a round from where they stood during the vote to where the result
// puts them. The page changes first and is complete at once. Motion then draws each card
// from its old place, so an interrupted or missing reveal still ends on the right screen.
//   data-combatant  a card, found again by id after VoteScreen gives way to the result
//   data-arrives    what the result adds around the cards
import { flushSync } from 'react-dom'
import { loadedAnimate } from './hooks/useCardMotion.js'
import { currentMotion, onMotionChange } from './hooks/useMotionSetting.js'
import { mergeAppears, mergeArrives, mergeAside, mergeParent, reducedFade, resultArrives, resultFront, resultSettle } from './motionPresets.js'

// A waking phone delivers what it slept through. Give it a moment to catch up.
const WAKE_MS = 1000
let shownSince = -WAKE_MS
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (!document.hidden) shownSince = performance.now() })

const canPlay = () => loadedAnimate() && !document.hidden && performance.now() - shownSince >= WAKE_MS && !document.querySelector('dialog[open]')

let isRevealing = false
// True only while the page first shows a result everyone was watching for.
export const isResultRevealing = () => isRevealing

const cards = () => [...document.querySelectorAll('[data-combatant]')]

// Every card still moving, so all of them can be put to rest together.
const moving = new Set()
const endListeners = new Set()
let stopWatching = null
let isSettingUp = false
let isEnding = false
function finishReveal(interrupted) {
  if (!endListeners.size) return
  const pending = [...endListeners]
  endListeners.clear()
  for (const fn of pending) fn(interrupted)
}
// Runs once the current reveal finishes (or right away if none is running).
// Passed `true` when interrupted by endReveal so callers can snap open without extra motion.
export function whenRevealEnds(fn) {
  if (!isSettingUp && !moving.size) {
    fn(false)
    return () => {}
  }
  endListeners.add(fn)
  return () => endListeners.delete(fn)
}
// Ends the reveal where it was going. A new Motion setting does this, and so does
// touching a card, which would otherwise wait for the reveal to let go of it.
export function endReveal() {
  if (!moving.size) return
  isEnding = true
  try { for (const clear of [...moving]) clear() } finally { isEnding = false }
}

// Motion leaves its last frame behind as an inline style. The stylesheet already says
// where everything rests, so nothing may stay.
function play(element, keyframes, options) {
  const movement = loadedAnimate()(element, keyframes, options)
  const clear = () => {
    if (!moving.delete(clear)) return
    movement.cancel()
    for (const name of Object.keys(keyframes)) element.style.removeProperty(name)
    if (!moving.size) {
      stopWatching?.(); stopWatching = null
      if (isEnding) finishReveal(true)
      else flushSync(() => finishReveal(false))
    }
  }
  moving.add(clear)
  stopWatching ??= onMotionChange(endReveal)
  movement.finished.then(clear, clear)
}

// Where every card rests, without the turn and depth its place gives it.
// Batches writes before reads so N cards trigger a single layout flush.
function restsOf(elements) {
  const list = [...elements]
  for (const el of list) {
    el.style.transition = 'none'
    el.style.transform = 'none'
  }
  const rests = new Map(list.map(el => [el, el.getBoundingClientRect()]))
  const coverflow = document.querySelector('.coverflow')
  let coverflowMetrics = null
  if (coverflow) {
    const styles = getComputedStyle(coverflow)
    coverflowMetrics = {
      spread: styles.getPropertyValue('--spread').trim(),
      step: styles.getPropertyValue('--step').trim(),
    }
  }
  for (const el of list) {
    el.style.removeProperty('transform')
    el.style.removeProperty('transition')
  }
  return { rests, coverflowMetrics }
}

// Resolves a card's final --place transform into concrete pixels/degrees so WAAPI
// can animate it on the compositor without unresolved calc()/var()/% terms.
function toPx(raw, width) {
  if (!raw) return 0
  return raw.endsWith('%') ? (parseFloat(raw) / 100) * width : parseFloat(raw) || 0
}
function placeOf(card, rest, coverflowMetrics) {
  if (coverflowMetrics && card.closest('[data-coverflow]')) {
    const turn = parseFloat(card.style.getPropertyValue('--turn')) || 0
    const past = parseFloat(card.style.getPropertyValue('--past')) || 0
    const x = turn * toPx(coverflowMetrics.spread, rest.width) + past * toPx(coverflowMetrics.step, rest.width)
    const z = Math.abs(turn) * -110 + Math.abs(past) * -60
    const angle = turn * -38
    return `translate3d(${x}px, 0px, ${z}px) rotateY(${angle}deg) scale(1)`
  }
  return 'translate3d(0px, 0px, 0px) rotateY(0deg) scale(1)'
}

// Draws a card resting at `rest` with its top edge centered on another point.
const middle = box => box.left + box.width / 2
const drawAt = (rest, x, y, scale = 1, turn = 0) => `translate3d(${x - middle(rest)}px, ${y - rest.top}px, 0px) rotateY(${turn}deg) scale(${scale})`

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
  if (level === 'off' || !canPlay()) return update()
  const places = new Map(cards().map(card => [card.dataset.combatant, card.getBoundingClientRect()]))
  isSettingUp = true
  try {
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
    if (!moving.size) flushSync(() => finishReveal(false))
  }
}
