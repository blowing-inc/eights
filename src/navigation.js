import { enterPage, portraitPlace } from './pageMotion.js'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'

const pages = new Set(['home', 'workshop', 'workshop-login', 'workshop-form', 'archive', 'fighter', 'arena', 'players', 'profile',
  'chronicles', 'history-room', 'history-fighter', 'seasons', 'season', 'new-season', 'summary', 'help',
  'create', 'join', 'lobbies', 'game', 'spectate', 'auth', 'superhost', 'admin'])

function readEntry(state) {
  const entry = state?.eights
  if (!pages.has(entry?.page) || !Number.isSafeInteger(entry.index) || entry.index < 0) return null
  return entry
}

function storeEntry(entry, push = false) {
  window.history[push ? 'pushState' : 'replaceState']({ eights: entry }, '')
}

// Multiple independent editors can be mounted. Ask once before leaving any.
export function useUnsavedWork(dirty, scope) {
  useLayoutEffect(() => {
    if (!dirty) return
    const block = event => event.preventDefault()
    if (scope) window.addEventListener('eights:leaving-' + scope, block)
    window.addEventListener('beforeunload', block)
    window.addEventListener('eights:leaving', block)
    return () => {
      if (scope) window.removeEventListener('eights:leaving-' + scope, block)
      window.removeEventListener('beforeunload', block)
      window.removeEventListener('eights:leaving', block)
    }
  }, [dirty, scope])
}

export function confirmLeave(scope) {
  const event = scope ? 'eights:leaving-' + scope : 'eights:leaving'
  return window.dispatchEvent(new Event(event, { cancelable: true })) ||
    window.confirm('Discard unsaved changes and leave this screen?')
}

// The game can move a player on without asking. Give open editors a moment to
// keep a copy first, but never hold the game up for long.
export async function keepUnsavedWork() {
  const copies = []
  window.dispatchEvent(new CustomEvent('eights:keep', { detail: copies }))
  if (copies.length) await Promise.race([Promise.all(copies), new Promise(resolve => setTimeout(resolve, 8000))])
}

// Only public identifiers and browsing preferences go into session history.
// The object passed by a list is a render shortcut for the initial click only.
export function useNavigation(start, onTravel) {
  const travel = useEffectEvent(onTravel)
  const saved = useRef(false)
  const activeEntry = useRef(null)
  const goingHome = useRef(false)
  // How the page about to appear should come in. A reload or a direct link has none.
  const arrival = useRef(null)
  const [entry, setEntry] = useState(() => readEntry(window.history.state) || start)
  // Sheets add Back steps without remounting the room or leaving a ballot.
  const [sheet, setSheet] = useState(entry.sheet)
  const depth = sheet?.depth || 0

  // `over` is the editor sheet that stays open below this one, with its unsaved text.
  function showSheet(combatant, kind = 'record', roundId, over) {
    const current = readEntry(window.history.state)
    if (!stillHere() || (depth && !over && !confirmLeave('sheet'))) return
    const next = { id: combatant?.id, depth: depth + 1, kind, roundId,
      review: kind === 'review' || sheet?.review,
      ...(over && { over: { id: over.id, kind: over.kind, roundId: over.roundId } }) }
    storeEntry({ ...current, sheet: next }, true)
    setSheet({ ...next, combatant })
  }

  useLayoutEffect(() => {
    activeEntry.current = entry
    if (!readEntry(window.history.state)) {
      storeEntry({ page: 'home', index: 0 })
      if (entry.index === 1) storeEntry(entry, true)
    }
    const previous = window.history.scrollRestoration
    window.history.scrollRestoration = 'manual'
    function pop(event) {
      goingHome.current = false
      const next = readEntry(event.state) || { page: 'home', index: 0 }
      // popstate fires after traversal. Reverse a canceled move without
      // remounting the editor, including when several entries were skipped.
      const distance = entry.index + depth - next.index - (next.sheet?.depth || 0)
      if (!distance) return
      if (next.index === entry.index) {
        const leavesCovered = Boolean(sheet?.over) && (
          next.sheet?.kind !== sheet.over.kind ||
          next.sheet?.id !== sheet.over.id ||
          next.sheet?.roundId !== sheet.over.roundId
        )
        if (depth && (!confirmLeave('sheet') || (leavesCovered && !confirmLeave('covered')))) window.history.go(distance)
        else setSheet(next.sheet)
        return
      }
      if (!saved.current && !confirmLeave()) {
        window.history.go(distance)
        return
      }
      saved.current = false
      setSheet(next.sheet)
      travel(next)
      // A swipe back on some phones has already moved the page by itself.
      if (!event.hasUAVisualTransition) arrival.current = { from: next.index < entry.index ? 'left' : 'right' }
      setEntry(next)
    }
    window.addEventListener('popstate', pop)
    return () => {
      window.history.scrollRestoration = previous
      window.removeEventListener('popstate', pop)
    }
  }, [entry, depth, sheet])

  // A slow rejoin can finish after Back or a second click.
  function stillHere() {
    const current = readEntry(window.history.state)
    return activeEntry.current === entry && current?.index === entry.index && current.page === entry.page
  }

  function open(page, id, record, filters) {
    if (!stillHere() || !confirmLeave()) return false
    const current = readEntry(window.history.state) || entry
    storeEntry({ ...current, scroll: window.scrollY, focus: document.activeElement?.dataset.focusKey })
    const next = { page, id, filters, index: current.index + depth + 1 }
    storeEntry(next, true)
    setSheet(undefined)
    arrival.current = { from: 'right', portrait: portraitPlace(id) }
    setEntry({ ...next, record })
    return true
  }

  // Live updates keep callbacks from before a sheet opened, so count its
  // Back steps from the browser's own state.
  function position() {
    const current = readEntry(window.history.state)
    return (current?.index || 0) + (current?.sheet?.depth || 0)
  }

  // Successful joins replace their form, so Back never replays a submission.
  function replace(page, id) {
    if (!stillHere()) return false
    const next = { page, id, index: position() }
    setSheet(undefined)
    storeEntry(next)
    arrival.current = { from: 'right' }
    setEntry(next)
    return true
  }

  // Ending a game asks twice, once for the save and once for its live update. The
  // browser moves later, so a second move from the same place would leave Eights.
  function home() {
    if (goingHome.current) return
    if (position()) {
      goingHome.current = true
      window.history.go(-position())
    }
    else if (confirmLeave()) replace('home')
  }

  function back() {
    if (entry.index) window.history.back()
    else home()
  }

  // Leave the screen along with any sheets above it.
  function leave() {
    if (entry.index) window.history.go(entry.index - 1 - position())
    else home()
  }

  function finishForm() {
    // Ignore a late response if the writer already navigated away.
    if (activeEntry.current !== entry || readEntry(window.history.state)?.page !== 'workshop-form') return
    saved.current = true
    back()
  }

  return { entry, arrival, open, replace, home, back, leave, finishForm, sheet, showSheet }
}

// Save only explicitly opted-in controls. A late effect from the departing
// screen must never modify the destination's history entry.
export function useBrowseState(key, initial) {
  const [source] = useState(() => readEntry(window.history.state))
  const [value, setValue] = useState(() => source?.filters?.[key] ?? initial)
  useLayoutEffect(() => {
    const current = readEntry(window.history.state)
    if (!current || source?.page !== current.page || source.index !== current.index) return
    storeEntry({ ...current, filters: { ...current.filters, [key]: value } })
  }, [key, source, value])
  return [value, setValue]
}

// Brings a page in once it is on screen and scrolled, so call it after useScrollRestore.
// Admin tabs are entries too, and stay still.
export function usePageArrival(entry, arrival) {
  useLayoutEffect(() => {
    const how = arrival.current
    arrival.current = null
    return how && entry.page !== 'admin' ? enterPage(how) : undefined
  }, [entry, arrival])
}

// Results arrive after mount. Restore once the document can scroll to the
// saved position, and stop if the user starts interacting first.
export function useScrollRestore(entry) {
  useLayoutEffect(() => {
    if (!entry.focus) return
    const observer = new MutationObserver(restore)
    function restore() {
      if (document.activeElement !== document.body) return observer.disconnect()
      const target = document.querySelector('[data-focus-key="' + CSS.escape(entry.focus) + '"]')
      if (!target) return
      observer.disconnect()
      target.focus({ preventScroll: true })
    }
    observer.observe(document.body, { childList: true, subtree: true })
    restore()
    return () => observer.disconnect()
  }, [entry])

  useLayoutEffect(() => {
    window.scrollTo(0, 0)
    if (!entry.scroll) return
    const observer = new ResizeObserver(() => {
      window.scrollTo(0, entry.scroll)
      if (window.scrollY >= entry.scroll - 1) stop()
    })
    const events = ['wheel', 'pointerdown', 'keydown']
    function stop() {
      observer.disconnect()
      events.forEach(type => window.removeEventListener(type, stop))
    }
    events.forEach(type => window.addEventListener(type, stop))
    observer.observe(document.body)
    return stop
  }, [entry])
}

export function useRecord(entry, load) {
  const [record, setRecord] = useState(entry.record)
  useEffect(() => {
    if (entry.record) return
    let active = true
    load(entry.id).then(value => {
      if (active) setRecord(value?.id === entry.id ? value : null)
    }).catch(() => { if (active) setRecord(null) })
    return () => { active = false }
  }, [entry, load])
  return record
}
