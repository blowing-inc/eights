import { useLayoutEffect, useSyncExternalStore } from 'react'
import { resolveMotion } from '../motionPreference.js'

const KEY = 'eights_motion'

// One choice per device, shared by everything that moves. Browser APIs wait for
// the first read, so importing this is safe where there is no browser.
export function createMotionStore() {
  const listeners = new Set()
  let saved
  let deviceQuery = null
  let current = null

  function start() {
    if (deviceQuery) return
    deviceQuery = matchMedia('(prefers-reduced-motion: reduce)')
    try { saved = localStorage.getItem(KEY) } catch { /* Storage is blocked, so there is no saved choice. */ }
  }

  function read() {
    start()
    const next = resolveMotion(saved, deviceQuery.matches)
    if (next.level !== current?.level || next.isFollowingDevice !== current.isFollowingDevice) current = next
    return current
  }

  // A level, or null to follow the device again.
  function choose(level) {
    start()
    if (level === saved) return // one tap can report itself twice
    saved = level
    try { level ? localStorage.setItem(KEY, level) : localStorage.removeItem(KEY) } catch { /* The choice lasts until reload. */ }
    listeners.forEach(notify => notify())
  }

  function subscribe(notify) {
    start()
    listeners.add(notify)
    deviceQuery.addEventListener('change', notify)
    return () => {
      listeners.delete(notify)
      deviceQuery.removeEventListener('change', notify)
    }
  }

  return { read, choose, subscribe }
}

const store = createMotionStore()
const withoutBrowser = resolveMotion(null, false)

export const chooseMotion = store.choose
export const currentMotion = () => store.read().level
export const onMotionChange = store.subscribe
export const useMotionSetting = () => useSyncExternalStore(store.subscribe, store.read, () => withoutBrowser)

// Marks the page while Motion is off, so index.css can drop every small transition too.
export function useStillPage() {
  const { level } = useMotionSetting()
  useLayoutEffect(() => { document.documentElement.toggleAttribute('data-still', level === 'off') }, [level])
}
