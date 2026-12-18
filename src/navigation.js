import { useEffect, useLayoutEffect, useState } from 'react'

const pages = new Set(['home', 'workshop', 'workshop-login', 'archive', 'fighter', 'arena', 'players', 'profile'])

function readEntry(state) {
  const entry = state?.eights
  if (!pages.has(entry?.page) || !Number.isSafeInteger(entry.index) || entry.index < 0) return null
  return entry
}

function storeEntry(entry, push = false) {
  window.history[push ? 'pushState' : 'replaceState']({ eights: entry }, '')
}

// Only public identifiers and browsing preferences go into session history.
// The object passed by a list is a render shortcut for the initial click only.
export function useNavigation(startPage) {
  const [entry, setEntry] = useState(() => readEntry(window.history.state) || { page: startPage, index: 0 })
  useLayoutEffect(() => {
    if (!readEntry(window.history.state)) storeEntry({ page: startPage, index: 0 })
    const previous = window.history.scrollRestoration
    window.history.scrollRestoration = 'manual'
    function pop(event) {
      setEntry(readEntry(event.state) || { page: 'home', index: 0 })
    }
    window.addEventListener('popstate', pop)
    return () => {
      window.history.scrollRestoration = previous
      window.removeEventListener('popstate', pop)
    }
  }, [startPage])

  function open(page, id, record) {
    const current = readEntry(window.history.state) || entry
    storeEntry({ ...current, scroll: window.scrollY })
    const next = { page, id, index: current.index + 1 }
    storeEntry(next, true)
    setEntry({ ...next, record })
  }

  function back() {
    if (entry.index) window.history.back()
    else setEntry({ page: 'home', index: 0 })
  }

  return { entry, open, back }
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

// Results arrive after mount. Restore once the document can scroll to the
// saved position, and stop if the user starts interacting first.
export function useScrollRestore(entry) {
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
