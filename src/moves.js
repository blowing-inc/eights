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
let isEnding = false
// Ends every move where it was going. A new Motion setting does this, and so does
// touching a card, which would otherwise wait for the reveal to let go of it.
// A selector ends only the moves of what it matches.
export function endMoves(selector) {
  isEnding = true
  try {
    for (const [clear, element] of [...moving]) if (!selector || element.matches(selector)) clear()
  } finally { isEnding = false }
}

// Motion leaves its last frame behind as an inline style. The stylesheet already says
// where everything rests, so nothing may stay. `onEnd` hears whether the move was cut short.
export function play(element, keyframes, options, onEnd) {
  const movement = loadedAnimate()(element, keyframes, options)
  const clear = () => {
    if (!moving.delete(clear)) return
    if (!moving.size) { stopWatching(); stopWatching = null }
    movement.cancel()
    for (const name of Object.keys(keyframes)) element.style.removeProperty(name)
    onEnd?.(isEnding)
  }
  moving.set(clear, element)
  stopWatching ??= onMotionChange(() => endMoves())
  movement.finished.then(clear, clear)
}

// Where every card rests, without the turn and depth its place gives it.
// Batches writes before reads so N cards trigger a single layout flush.
export function restsOf(elements) {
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
export function placeOf(card, rest, coverflowMetrics) {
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
export const middle = box => box.left + box.width / 2
export const drawAt = (rest, x, y, scale = 1, turn = 0) => `translate3d(${x - middle(rest)}px, ${y - rest.top}px, 0px) rotateY(${turn}deg) scale(${scale})`
