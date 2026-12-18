import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { supabase } from './supabase.js'
import { choosePortrait, mergePortraits } from './portraits.js'

// Submitted portraits for the combatants currently on screen. Every card asks for
// its own combatant. Cards that mount together share one request, and all of them
// share one Realtime channel.

const BATCH = 200 // keeps the request address well below proxy limits
const portraits = new Map()
const watching = new Map()
const listeners = new Set()
const pending = new Set()
let channel = null

function add(rows) {
  for (const id of new Set(rows.map(row => row.combatant_id))) {
    portraits.set(id, mergePortraits(portraits.get(id) || [], rows.filter(row => row.combatant_id === id)))
  }
  if (rows.length) listeners.forEach(notify => notify())
}

async function load(ids) {
  for (let i = 0; i < ids.length; i += BATCH) {
    // Newest first, so a response limit can only drop the oldest images.
    const { data, error } = await supabase.from('combatant_portraits')
      .select('id, combatant_id, image_path, submitted_at, removed_at')
      .in('combatant_id', ids.slice(i, i + BATCH)).order('submitted_at', { ascending: false })
    if (error) console.error('Could not load portraits', error)
    else add(data || [])
  }
}

function flush() {
  const ids = [...pending]
  pending.clear()
  if (ids.length) load(ids)
}

// Realtime events can be missed, so read again after every connection.
function connect() {
  channel = supabase.channel('portraits')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'combatant_portraits' }, ({ new: row }) => {
      if (watching.has(row?.combatant_id)) add([row])
    })
    .subscribe(status => { if (status === 'SUBSCRIBED') load([...watching.keys()]) })
}

function watch(id) {
  watching.set(id, (watching.get(id) || 0) + 1)
  if (!pending.size) queueMicrotask(flush)
  pending.add(id)
  if (!channel) connect()
  return () => {
    const left = watching.get(id) - 1
    if (left) watching.set(id, left)
    else watching.delete(id)
    // Changing screens unmounts one set of cards just before mounting the next.
    if (!watching.size) setTimeout(() => {
      if (watching.size || !channel) return
      supabase.removeChannel(channel)
      channel = null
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
