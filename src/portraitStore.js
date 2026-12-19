import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { supabase } from './supabase.js'
import { choosePortrait, mergePortraits, readEveryPage } from './portraits.js'

// Submitted portraits for the combatants currently on screen. Every card asks for
// its own combatant. Cards that mount together share one request, and all of them
// share one Realtime channel.

const BATCH = 200 // keeps the request address well below proxy limits
const PAGE = 1000
const portraits = new Map()
const watching = new Map()
const listeners = new Set()
const pending = new Set()
const current = new Set() // already read, and kept up to date by the channel
let channel = null
const RETRY = 1000, SLOWEST_RETRY = 60_000
let retryDelay = RETRY
let retryTimer = null

function add(rows) {
  for (const id of new Set(rows.map(row => row.combatant_id))) {
    portraits.set(id, mergePortraits(portraits.get(id) || [], rows.filter(row => row.combatant_id === id)))
  }
  if (rows.length) listeners.forEach(notify => notify())
}

async function load(ids) {
  let failed = false
  for (let i = 0; i < ids.length; i += BATCH) {
    const batch = ids.slice(i, i + BATCH)
    // Newest first, so a failure partway leaves the latest images. The id settles
    // ties, or a row could fall between two pages.
    const { rows, error } = await readEveryPage(from => supabase.from('combatant_portraits')
      .select('id, combatant_id, image_path, submitted_at, removed_at', { count: 'exact' })
      .in('combatant_id', batch).order('submitted_at', { ascending: false }).order('id')
      .range(from, from + PAGE - 1))
    add(rows)
    if (error) {
      console.error('Could not load portraits', error)
      batch.forEach(id => current.delete(id))
      failed = true
    }
  }
  if (failed) retryLater()
  else retryDelay = RETRY
}

// A read can fail while Realtime stays connected, so nothing else would ask again.
// One timer covers every card, slowing to once a minute until the server answers.
function retryLater() {
  if (retryTimer || !watching.size) return
  retryTimer = setTimeout(() => {
    retryTimer = null
    watching.forEach((_, id) => { if (!current.has(id)) pending.add(id) })
    flush()
  }, retryDelay)
  retryDelay = Math.min(retryDelay * 2, SLOWEST_RETRY)
}

function stopRetrying() {
  clearTimeout(retryTimer)
  retryTimer = null
  retryDelay = RETRY
}

function flush() {
  const ids = [...pending]
  pending.clear()
  ids.forEach(id => current.add(id))
  if (ids.length) load(ids)
}

// Realtime events can be missed, so read again after every connection.
function connect() {
  channel = supabase.channel('portraits')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'combatant_portraits' }, ({ new: row }) => {
      // A card waiting for a retry still takes live updates.
      if (current.has(row?.combatant_id) || watching.has(row?.combatant_id)) add([row])
    })
    .subscribe(status => {
      current.clear()
      if (status !== 'SUBSCRIBED') return
      watching.forEach((_, id) => pending.add(id))
      flush()
    })
}

function watch(id) {
  watching.set(id, (watching.get(id) || 0) + 1)
  if (!current.has(id)) {
    if (!pending.size) queueMicrotask(flush)
    pending.add(id)
  }
  if (!channel) connect()
  return () => {
    const left = watching.get(id) - 1
    if (left) watching.set(id, left)
    else watching.delete(id)
    if (!watching.size) stopRetrying()
    // Changing screens unmounts one set of cards just before mounting the next.
    if (!watching.size) setTimeout(() => {
      if (watching.size || !channel) return
      supabase.removeChannel(channel)
      channel = null
      current.clear()
    }, 1000)
  }
}

function subscribe(notify) {
  listeners.add(notify)
  return () => listeners.delete(notify)
}

const imageUrl = row => row && supabase.storage.from('portraits').getPublicUrl(row.image_path).data.publicUrl

// The player who submitted sees the new image without waiting for Realtime.
export const addPortrait = row => add([row])

// Reads a whole roster at once, so later rounds need no further requests.
export function useRosterPortraits(room) {
  const ids = Object.values(room?.combatants || {}).flat().map(c => c.id).join()
  useEffect(() => {
    const stops = ids ? ids.split(',').map(watch) : []
    return () => stops.forEach(stop => stop())
  }, [ids])
}

// The current image for each combatant in a matchup, or null, in the same order.
// A matchup needs all of them at once to choose one treatment for its cards.
export function usePortraits(combatantIds) {
  const key = combatantIds.join()
  useEffect(() => {
    const stops = key ? key.split(',').map(watch) : []
    return () => stops.forEach(stop => stop())
  }, [key])
  const latest = id => choosePortrait(portraits.get(id))?.image
  // A string snapshot changes only when an image on these cards does.
  const read = () => combatantIds.map(id => latest(id)?.id || '').join()
  useSyncExternalStore(subscribe, read, read)
  return combatantIds.map(id => latest(id) ? { src: imageUrl(latest(id)) } : null)
}

// Returns { src, label, otherSrc } for a card, or null without a portrait.
// Pass a round to show how the combatant looked when it was resolved.
export function usePortrait(combatantId, round) {
  useEffect(() => combatantId ? watch(combatantId) : undefined, [combatantId])
  const read = () => portraits.get(combatantId)
  const list = useSyncExternalStore(subscribe, read, read)
  return useMemo(() => {
    const choice = choosePortrait(list, round)
    return choice && { id: choice.image.id, src: imageUrl(choice.image), label: choice.label, otherSrc: imageUrl(choice.other) }
  }, [list, round])
}
