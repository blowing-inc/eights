// Moves the cards of a round from where they stood during the vote to where the result
// puts them. The page changes first and is complete at once. Motion then draws each card
// from its old place, so an interrupted or missing reveal still ends on the right screen.
//   data-combatant  a card, found again by id after VoteScreen gives way to the result
//   data-arrives    what the result adds around the cards
import { flushSync } from 'react-dom'
import { loadedAnimate } from './hooks/useCardMotion.js'
import { currentMotion, onMotionChange } from './hooks/useMotionSetting.js'
import { reducedFade, resultArrives, resultFront, resultSettle } from './motionPresets.js'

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
let stopWatching = null
// Ends the reveal where it was going. A new Motion setting does this, and so does
// touching a card, which would otherwise wait for the reveal to let go of it.
export function endReveal() { for (const clear of [...moving]) clear() }

// Motion leaves its last frame behind as an inline style. The stylesheet already says
// where everything rests, so nothing may stay.
function play(element, keyframes, options) {
  const movement = loadedAnimate()(element, keyframes, options)
  const clear = () => {
    if (!moving.delete(clear)) return
    if (!moving.size) { stopWatching(); stopWatching = null }
    movement.cancel()
    for (const name of Object.keys(keyframes)) element.style.removeProperty(name)
  }
  moving.add(clear)
  stopWatching ??= onMotionChange(endReveal)
  movement.finished.then(clear, clear)
}

function moveCard(card, from, kind) {
  // Where the card rests, without the turn and depth its place gives it.
  card.style.transition = 'none'
  card.style.transform = 'none'
  const to = card.getBoundingClientRect()
  card.style.removeProperty('transform')
  card.style.removeProperty('transition')
  // A losing row can be much wider than the card it was, and must not shrink to a sliver.
  const size = Math.max(0.6, Math.min(1, from.width / to.width))
  const start = lift => `translate3d(${from.left + from.width / 2 - to.left - to.width / 2}px, ${from.top - to.top}px, 0px) rotateY(0deg) scale(${size * lift})`
  const isFront = card.hasAttribute('data-front')
  // The winner lifts off the table first. In a draw nobody comes forward, so the tied
  // cards ease back together instead.
  if (isFront) play(card, { transform: [start(1), start(kind === 'draw' ? 0.96 : 1.05), 'var(--place)'] }, resultFront)
  else play(card, { transform: [start(1), start(1), 'var(--place)'] }, resultSettle)
}

export function revealResult(result, update) {
  const level = result ? currentMotion() : 'off'
  if (level === 'off' || !canPlay()) return update()
  const places = new Map(cards().map(card => [card.dataset.combatant, card.getBoundingClientRect()]))
  isRevealing = level === 'full'
  try { flushSync(update) } finally { isRevealing = false }
  const arrivals = document.querySelectorAll('[data-arrives]')
  if (level === 'reduced') {
    for (const element of [...cards(), ...arrivals]) play(element, { opacity: [0, 1] }, reducedFade)
    return
  }
  for (const card of cards()) {
    const from = places.get(card.dataset.combatant)
    if (from) moveCard(card, from, result.kind)
    else play(card, { opacity: [0, 1] }, resultArrives)
  }
  for (const element of arrivals) play(element, { opacity: [0, 1] }, resultArrives)
}
