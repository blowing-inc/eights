// What every move in Eights shares. The page changes first and is complete at once.
// Motion then draws each thing from where it was, so a move that is interrupted, or never
// starts, still ends on the right screen.
import { loadedAnimate } from './hooks/useCardMotion.js'
import { onMotionChange } from './hooks/useMotionSetting.js'

// A waking phone delivers what it slept through. Give it a moment to catch up.
const WAKE_MS = 1000
let shownSince = -WAKE_MS
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (!document.hidden) shownSince = performance.now() })

export const canMove = () => loadedAnimate() && !document.hidden && performance.now() - shownSince >= WAKE_MS && !document.querySelector('dialog[open]')

// Everything still moving, as the way to end each move and the element it moves.
const moving = new Map()
let stopWatching = null
// Ends every move where it was going. A new Motion setting does this, and so does
// touching a card, which would otherwise wait for the reveal to let go of it.
// A selector ends only the moves of what it matches.
export function endMoves(selector) {
  for (const [clear, element] of [...moving]) if (!selector || element.matches(selector)) clear()
}

// Motion leaves its last frame behind as an inline style. The stylesheet already says
// where everything rests, so nothing may stay.
export function play(element, keyframes, options) {
  const movement = loadedAnimate()(element, keyframes, options)
  const clear = () => {
    if (!moving.delete(clear)) return
    if (!moving.size) { stopWatching(); stopWatching = null }
    movement.cancel()
    for (const name of Object.keys(keyframes)) element.style.removeProperty(name)
  }
  moving.set(clear, element)
  stopWatching ??= onMotionChange(() => endMoves())
  movement.finished.then(clear, clear)
}

// Where a card rests, without the turn and depth its place gives it.
export function restOf(card) {
  card.style.transition = 'none'
  card.style.transform = 'none'
  const rest = card.getBoundingClientRect()
  card.style.removeProperty('transform')
  card.style.removeProperty('transition')
  return rest
}

// Draws a card resting at `rest` with its top edge centered on another point.
export const middle = box => box.left + box.width / 2
export const drawAt = (rest, x, y, scale = 1, turn = 0) => `translate3d(${x - middle(rest)}px, ${y - rest.top}px, 0px) rotateY(${turn}deg) scale(${scale})`
