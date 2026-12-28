import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { onDemand } from '../deferred.js'
import { cardOpen, reducedFade } from '../motionPresets.js'
import { useMotionSetting } from './useMotionSetting.js'

let animate = null
// Motion once it has downloaded, for effects that start outside a component.
export const loadedAnimate = () => animate
const request = onDemand(() => import('../motionEngine.js').then(engine => { animate = engine.animate }))

// Downloads Motion once something on screen could use it. Returns 'full' or
// 'reduced' when it is ready, and nothing until then. Nobody waits for it, and
// after a failure the next caller to mount tries again.
export function useReadyMotion() {
  const { level } = useMotionSetting()
  const isWanted = level !== 'off'
  const [isReady, setIsReady] = useState(() => Boolean(animate))
  useEffect(() => {
    if (!isWanted || isReady) return
    let active = true
    request().then(() => { if (active) setIsReady(true) }, () => {})
    return () => { active = false }
  }, [isWanted, isReady])
  return isWanted && isReady ? level : undefined
}

const SETTLE_MS = 1000
// Fetches Motion a moment after the first page is up, so that the first change can move.
export function useWarmMotion() {
  const { level } = useMotionSetting()
  useEffect(() => {
    if (level === 'off') return
    const timer = setTimeout(() => request().catch(() => {}), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [level])
}

const PART_STYLES = ['--x', '--y', '--scale', '--cut']
const partsOf = card => [...card.querySelectorAll('[data-moves]')]

function drawn(element, card) {
  const box = element.getBoundingClientRect(), from = card.getBoundingClientRect()
  return { x: box.left - from.left, y: box.top - from.top, width: box.width, height: box.height }
}
// A card turned in depth is drawn smaller than it is laid out. These are whole pixels.
function laidOut(element, card) {
  let x = 0, y = 0
  for (let el = element; el && el !== card; el = el.offsetParent) { x += el.offsetLeft; y += el.offsetTop }
  return { x, y, width: element.offsetWidth, height: element.offsetHeight }
}

// The styles in Round.css read where a moving card and its parts stand closed and open.
// The card is laid out open, so its closed layout is read by switching to it for a moment.
// Nothing is painted in between.
function measure(card) {
  const parts = partsOf(card)
  const place = card.closest('[data-coverflow]') ? laidOut : drawn
  const read = () => {
    const foot = place(card.querySelector('.matchup-foot'), card)
    return { height: foot.y + foot.height, parts: parts.map(part => ({ ...place(part, card), font: parseFloat(getComputedStyle(part).fontSize) })) }
  }
  const wasMoving = card.hasAttribute('data-moving')
  card.removeAttribute('data-moving')
  const open = read()
  card.dataset.open = false
  const closed = read()
  card.dataset.open = true
  if (wasMoving) card.dataset.moving = ''
  card.style.setProperty('--closed', closed.height + 'px')
  card.style.setProperty('--natural', open.height + 'px')
  // A name that wraps onto more lines beside a large picture pushes what is under it down.
  const name = parts.findIndex(part => part.closest('h3'))
  const pushed = Math.max(0, open.parts[name].height - closed.parts[name].height)
  parts.forEach((part, i) => {
    const from = closed.parts[i], to = open.parts[i]
    const isPicture = part.classList.contains('matchup-art')
    let [x, y, scale, cut] = [0, 0, 1, 0]
    // A picture the closed card does not show grows from its corner, into the room the text leaves it.
    if (isPicture && !from.width) scale = 0
    else if (from.width && to.width) {
      scale = isPicture ? from.width / to.width : from.font / to.font
      x = from.x - to.x
      y = from.y - to.y + (i > name ? pushed : 0)
      cut = Math.max(0, to.height - from.height / scale)
    }
    const values = [x + 'px', y + 'px', scale, cut + 'px']
    PART_STYLES.forEach((style, n) => part.style.setProperty(style, values[n]))
  })
}

function clear(card, details) {
  delete card.dataset.moving
  for (const name of ['--open', '--closed', '--natural']) card.style.removeProperty(name)
  for (const part of partsOf(card)) for (const name of PART_STYLES) part.style.removeProperty(name)
  details.style.removeProperty('opacity')
}

// Moves one card between closed and open. `open` stays the truth and changes on
// the tap. This only decides what the change looks like, and `isClosing` keeps the
// details mounted until they are out of sight. `level` comes from useReadyMotion.
export function useCardMotion(open, level, layoutKey) {
  const cardRef = useRef(null)
  const detailsRef = useRef(null)
  const movement = useRef(null)
  const shownOpen = useRef(open)
  const lastLayoutKey = useRef(layoutKey)
  const [wasOpen, setWasOpen] = useState(open)
  const [isClosing, setIsClosing] = useState(false)
  // During the render that closes the card. An effect would be too late to keep
  // the details, since they would already have unmounted.
  if (open !== wasOpen) {
    setWasOpen(open)
    setIsClosing(!open && level === 'full')
  }

  // Ends at the final pose. A closing card holds it until React has hidden the
  // details, or they would show at full height for a frame.
  const settle = useCallback(() => {
    if (!movement.current) return
    const { animation, card, details, isOpening, stopWatching } = movement.current
    movement.current = null
    stopWatching()
    animation.cancel()
    if (isOpening) return clear(card, details)
    card.style.setProperty('--open', 0)
    setIsClosing(false)
  }, [])

  // Before paint, so no frame shows the final size first. Comparing with the last
  // value means a first mount, and StrictMode running this twice, both do nothing.
  useLayoutEffect(() => {
    const card = cardRef.current, details = detailsRef.current
    const isMoving = movement.current && card.hasAttribute('data-moving')
    if (open === shownOpen.current) {
      if (isMoving && layoutKey !== lastLayoutKey.current) {
        lastLayoutKey.current = layoutKey
        measure(card) // a late portrait or a new vote can change the height
      } else if (!movement.current && !isClosing) {
        lastLayoutKey.current = layoutKey
        clear(card, details)
      }
      return
    }
    shownOpen.current = open
    lastLayoutKey.current = layoutKey
    if (level !== 'full') settle()
    if (!level || (level === 'reduced' && !open)) return clear(card, details)

    movement.current?.stopWatching()
    let animation
    if (level === 'reduced') animation = animate(details, { opacity: [0, 1] }, reducedFade)
    else {
      measure(card)
      if (!card.hasAttribute('data-moving')) {
        card.style.setProperty('--open', open ? 0 : 1)
        card.dataset.moving = ''
      }
      // One keyframe, so a second tap turns back from wherever the card is.
      animation = animate(card, { '--open': open ? 1 : 0 }, cardOpen)
    }
    // Phones also send resize when their toolbar slides away, which moves nothing here.
    const width = window.innerWidth
    const onResize = () => { if (window.innerWidth !== width) settle() }
    window.addEventListener('resize', onResize)
    // A scrollbar the taller page brings can narrow the card, and a bio then rewraps.
    // Measuring changes the card's height, so it waits for the next frame.
    let cardWidth = card.offsetWidth
    const onCardResize = new ResizeObserver(() => {
      if (card.offsetWidth === cardWidth) return
      cardWidth = card.offsetWidth
      requestAnimationFrame(() => { if (movement.current?.card === card && card.hasAttribute('data-moving')) measure(card) })
    })
    onCardResize.observe(card)
    const stopWatching = () => {
      window.removeEventListener('resize', onResize)
      onCardResize.disconnect()
    }
    const current = { animation, card, details, isOpening: open, stopWatching }
    movement.current = current
    const end = () => { if (movement.current === current) settle() }
    animation.finished.then(end, end) // a movement the browser cancels must not leave the card half open
  }, [open, level, isClosing, layoutKey, settle])

  // A new setting ends the movement at once, and so does leaving.
  useLayoutEffect(() => settle, [level, settle])

  return { cardRef, detailsRef, isClosing }
}
