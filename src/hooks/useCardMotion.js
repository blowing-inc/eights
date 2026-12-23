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

// The styles in Round.css read three values from a moving card: how open it is,
// its height without details, and the height of its details.
function measure(card, details) {
  // A card turned in depth is drawn smaller than it is laid out.
  if (card.closest('[data-coverflow]')) {
    card.style.setProperty('--closed', details.offsetTop + 'px')
    card.style.setProperty('--natural', details.firstElementChild.offsetHeight + 'px')
    return
  }
  card.style.setProperty('--closed', details.getBoundingClientRect().top - card.getBoundingClientRect().top + 'px')
  card.style.setProperty('--natural', details.firstElementChild.getBoundingClientRect().height + 'px')
}

function clear(card, details) {
  delete card.dataset.moving
  for (const name of ['--open', '--closed', '--natural']) card.style.removeProperty(name)
  details.style.removeProperty('opacity')
}

// Moves one card between closed and open. `open` stays the truth and changes on
// the tap. This only decides what the change looks like, and `isClosing` keeps the
// details mounted until they are out of sight. `level` comes from useReadyMotion.
export function useCardMotion(open, level) {
  const cardRef = useRef(null)
  const detailsRef = useRef(null)
  const movement = useRef(null)
  const shownOpen = useRef(open)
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
      if (isMoving) measure(card, details) // a late portrait or a new vote can change the height
      else if (!movement.current && !isClosing) clear(card, details)
      return
    }
    shownOpen.current = open
    if (level !== 'full') settle()
    if (!level || (level === 'reduced' && !open)) return clear(card, details)

    movement.current?.stopWatching()
    let animation
    if (level === 'reduced') animation = animate(details, { opacity: [0, 1] }, reducedFade)
    else {
      if (!card.hasAttribute('data-moving')) {
        card.style.setProperty('--open', open ? 0 : 1)
        card.dataset.moving = ''
      }
      measure(card, details)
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
      requestAnimationFrame(() => { if (movement.current?.card === card && card.hasAttribute('data-moving')) measure(card, details) })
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
  })

  // A new setting ends the movement at once, and so does leaving.
  useLayoutEffect(() => settle, [level, settle])

  return { cardRef, detailsRef, isClosing }
}
