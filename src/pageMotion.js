// Everyday movement around a game: pages, lists, seats and the step from one round to
// the next. A decided round belongs to resultReveal.js.
//   data-entry      one row of a list that can be sorted or searched
//   data-seat       one player before play begins
//   data-seat-mark  what a seat says about its player's progress
//   data-carry      where an opened record shows the portrait that was tapped
import { flushSync } from 'react-dom'
import { currentMotion } from './hooks/useMotionSetting.js'
import { pageArrives, placeChanges, reducedFade } from './motionPresets.js'
import { canMove, drawAt, endMoves, middle, placeOf, play, restsOf } from './moves.js'
import { revealResult } from './resultReveal.js'

const RISE = 18 // pixels a new matchup comes up by
const SLIDE = 24 // pixels a page comes in from the side
const CARRY_MS = 400 // a page that takes longer than this has lost the portrait that was tapped

const all = selector => [...document.querySelectorAll(selector)]
const isInView = box => box.height > 0 && box.bottom > 0 && box.top < window.innerHeight
const fadeIn = (element, timing) => play(element, { opacity: [0, 1] }, timing)

// Changes the page at once and hands over to `move`, unless nothing may move now.
// Ends only the moves of what `ends` matches, so a list that loads while its page is
// still coming in does not cut that short.
function change(update, look, move, ends) {
  const level = currentMotion()
  if (level === 'off' || !canMove()) return update()
  const before = look()
  endMoves(ends)
  flushSync(update)
  move(before, level)
}

// The page below the header. Messages, who is hosting and what is still loading stay put.
const content = () => all('.page-header ~ :not([role=status], [role=alert], dialog, .portrait-queue, .room-authority)').filter(el => el.getBoundingClientRect().height)

// Slides what was already on screen to its new place and fades in the rest.
const placesOf = (selector, key) => new Map(all(selector).map(el => [el.dataset[key], el.getBoundingClientRect()]))
function shift(selector, key, places, level) {
  const moves = all(selector).map(element => ({ element, to: element.getBoundingClientRect(), from: places.get(element.dataset[key]) }))
  for (const { element, to, from } of moves) {
    const wasInView = from && isInView(from)
    if (!wasInView && !isInView(to)) continue
    const x = wasInView ? from.left - to.left : 0, y = wasInView ? from.top - to.top : 0
    if (wasInView && Math.abs(x) < 1 && Math.abs(y) < 1) continue
    if (level === 'reduced') fadeIn(element, reducedFade)
    else if (wasInView) play(element, { transform: [`translate3d(${x}px, ${y}px, 0px)`, 'translate3d(0px, 0px, 0px)'] }, placeChanges)
    else fadeIn(element, placeChanges)
  }
}

export const moveList = update => change(update, () => placesOf('[data-entry]', 'entry'),
  (places, level) => shift('[data-entry]', 'entry', places, level), '[data-entry]')

const marks = () => new Map(all('[data-seat-mark]').map(el => [el.dataset.seatMark, el.textContent]))
const moveSeats = update => change(update, () => ({ places: placesOf('[data-seat]', 'seat'), said: marks() }), ({ places, said }, level) => {
  shift('[data-seat]', 'seat', places, level)
  for (const mark of all('[data-seat-mark]')) {
    const before = said.get(mark.dataset.seatMark)
    if (before !== undefined && before !== mark.textContent) fadeIn(mark, level === 'reduced' ? reducedFade : placeChanges)
  }
}, '[data-seat], [data-seat-mark]')

const placesOfCards = () => placesOf('[data-combatant]', 'combatant')
function rise(elements, level) {
  const { rests, coverflowMetrics } = restsOf(elements.filter(element => element.hasAttribute('data-combatant')))
  for (const element of elements) {
    if (level === 'reduced') { fadeIn(element, reducedFade); continue }
    fadeIn(element, placeChanges)
    const rest = rests.get(element)
    play(element, { transform: rest ? [drawAt(rest, middle(rest), rest.top + RISE), placeOf(element, rest, coverflowMetrics)] : [`translate3d(0px, ${RISE}px, 0px)`, 'translate3d(0px, 0px, 0px)'] }, placeChanges)
  }
}

// The next matchup rises together. A new phase with no cards brings its whole page up.
const moveStep = (update, { isNewRound }) => change(update, placesOfCards, (places, level) => {
  const cards = all('[data-combatant]')
  if (cards.length) rise(cards.filter(card => isNewRound || !places.has(card.dataset.combatant)), level)
  else rise(content(), level)
})

// An undo in Brackets opens the same round again, so its cards go back to where they stood
// for the vote. In Classic it removes the round and shows what came before, already settled.
const moveBack = update => change(update, placesOfCards, (places, level) => {
  const cards = all('[data-combatant]')
  if (!cards.some(card => places.has(card.dataset.combatant))) return
  if (level === 'reduced') return rise(cards, level)
  const { rests, coverflowMetrics } = restsOf(cards)
  for (const card of cards) {
    const from = places.get(card.dataset.combatant)
    if (!from) { fadeIn(card, placeChanges); continue }
    const rest = rests.get(card)
    play(card, { transform: [drawAt(rest, middle(from), from.top, Math.max(0.6, Math.min(1, from.width / rest.width))), placeOf(card, rest, coverflowMetrics)] }, placeChanges)
  }
})

// Where a tapped entry shows its portrait, so the page it opens can bring that along.
export function portraitPlace(id) {
  const portrait = id && document.querySelector(`[data-focus-key="${CSS.escape(id)}"] .portrait[data-filled=true]`)
  const box = portrait?.getBoundingClientRect()
  return box && isInView(box) ? box : null
}

// Everything beside `target` on the way up to `element`, but nothing that holds it.
const beside = (element, target) => element === target ? [] : element.contains(target) ? [...element.children].flatMap(child => beside(child, target)) : [element]

// Brings in the page that has just replaced another, once it has downloaded. Returns
// the cleanup for a page that is left before then.
export function enterPage({ from, portrait }) {
  endMoves()
  const asked = performance.now()
  const isLoading = () => document.querySelector('.page-status')
  const arrive = () => {
    const level = currentMotion()
    if (level === 'off' || !canMove()) return
    const isPrompt = performance.now() - asked < CARRY_MS
    const target = level === 'full' && portrait && isPrompt && document.querySelector('[data-carry] .portrait')
    const to = target && target.getBoundingClientRect()
    // A portrait on its way is seen all along, and the page around it holds still.
    for (const element of target ? content().flatMap(part => beside(part, target)) : content()) {
      fadeIn(element, level === 'reduced' ? reducedFade : pageArrives)
      if (level === 'full' && !target) play(element, { transform: [`translate3d(${from === 'left' ? -SLIDE : SLIDE}px, 0px, 0px)`, 'translate3d(0px, 0px, 0px)'] }, pageArrives)
    }
    if (target) play(target, { transform: [`translate3d(${middle(portrait) - middle(to)}px, ${portrait.top + portrait.height / 2 - to.top - to.height / 2}px, 0px) scale(${portrait.width / to.width})`, 'translate3d(0px, 0px, 0px) scale(1)'] }, placeChanges)
  }
  if (!isLoading()) { arrive(); return }
  const observer = new MutationObserver(() => {
    if (isLoading()) return
    observer.disconnect()
    arrive()
  })
  observer.observe(document.body, { childList: true, subtree: true })
  return () => observer.disconnect()
}

// Runs a room update with the movement that fits what it changed, from tableChange.
export function moveTable(news, update) {
  if (!news) return update()
  if (news.kind === 'result') return revealResult(news.result, update)
  return { seats: moveSeats, step: moveStep, undo: moveBack }[news.kind](update, news)
}
