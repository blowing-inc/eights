import { useSyncExternalStore } from 'react'
import { combatantIdsInGame } from './gameLogic.js'
import { addPortrait } from './portraitStore.js'
import { clearCopy, listCopies, readCopy, writeCopy } from './portraitRecovery.js'

// Drawings made in a form or draft slot, before there is a saved combatant to own them.
//
// A held drawing stays on this device and belongs to its form or slot. Nothing is
// uploaded, so giving up on the combatant leaves no files behind. Once the combatant
// is saved, the drawing is queued for it. A queued drawing is kept until the server
// has it or the player discards it, including after a reload.

const DAY = 24 * 60 * 60 * 1000
const QUEUED = 'queued:'
export const draftSlot = (roomId, slot) => 'draft:' + roomId + ':' + slot
// The editor's own recovery copy, separate so canceling keeps the last finished drawing.
export const editingId = id => id + ':edit'

// `store` keeps copies on the device and `send` saves one to the server. Both are
// injected so the rules can be tested.
export function createHeldPortraits({ store, send, onSaved = () => {} }) {
  let entries = new Map()
  const listeners = new Set()
  const loading = new Map()
  let isSending = false

  const keyOf = entry => entry.playerId + ':' + entry.id
  const find = (playerId, id) => entries.get(playerId + ':' + id)
  function change(update) {
    entries = new Map(entries)
    update(entries)
    listeners.forEach(notify => notify())
  }
  const put = entry => change(map => map.set(keyOf(entry), entry))
  async function keep(entry) {
    const { playerId, id, isStored: _, state, ...copy } = entry
    const isStored = Boolean(await store.write(playerId, id, { ...copy, state: state === 'held' ? 'held' : 'saving' }))
    const latest = entries.get(keyOf(entry))
    if (latest?.psd === entry.psd) put({ ...latest, isStored })
    else if (!latest) await store.clear(playerId, id) // discarded while it was being written
    return isStored
  }
  function drop(playerId, id) {
    if (find(playerId, id)) change(map => map.delete(playerId + ':' + id))
    return store.clear(playerId, id)
  }

  // Reads what an earlier visit left behind and continues any unfinished saves.
  function ready(playerId) {
    if (!loading.has(playerId)) loading.set(playerId, store.list(playerId).then(copies => {
      const found = []
      for (const [id, copy] of copies) {
        // A closed form cannot be reached again. A draft can be reopened for a while.
        const lifetime = id.startsWith('form:') ? DAY : id.startsWith('draft:') ? 30 * DAY : Infinity
        if (Date.now() - copy.at > lifetime) store.clear(playerId, id)
        else if (copy.state && !find(playerId, id)) found.push({ ...copy, id, playerId, isStored: true })
      }
      if (found.length) change(map => found.forEach(entry => map.set(keyOf(entry), entry)))
      run()
    }))
    return loading.get(playerId)
  }

  // `base` is the saved combatant whose drawing this continues, if any.
  function hold(playerId, id, { psd, png, version = 0, base = null }) {
    const entry = { playerId, id, psd, png, version, base, at: Date.now(), state: 'held' }
    put(entry)
    return keep(entry)
  }

  function release(playerId, id) {
    return Promise.all([drop(playerId, id), store.clear(playerId, editingId(id))])
  }

  // The combatant now exists, so its drawing can be saved for it.
  async function attach(playerId, id, combatant) {
    const held = find(playerId, id)
    // An unfinished drawing stays in recovery, now under its combatant.
    const editing = store.read(playerId, editingId(id)).then(copy =>
      copy && store.write(playerId, combatant.id, { psd: copy.psd, version: copy.version, at: copy.at }))
    if (!held) { await editing; return release(playerId, id) }
    const entry = { playerId, id: QUEUED + combatant.id, combatantId: combatant.id, name: combatant.name,
      psd: held.psd, png: held.png, version: held.base === combatant.id ? held.version : 0,
      requestId: crypto.randomUUID(), at: Date.now(), state: 'saving' }
    change(map => { map.delete(keyOf(held)); map.set(keyOf(entry), entry) })
    run()
    await Promise.all([keep(entry), editing])
    await release(playerId, id)
  }

  async function run() {
    if (isSending) return
    isSending = true
    for (;;) {
      const entry = [...entries.values()].find(e => e.state === 'saving')
      if (!entry) break
      const result = await send(entry).catch(() => ({ error: 'failed' }))
      const latest = entries.get(keyOf(entry))
      // Discarded or replaced by a newer drawing in the meantime.
      if (latest?.requestId !== entry.requestId) continue
      if (!result.error) {
        if (result.portrait) onSaved(result.portrait)
        await drop(entry.playerId, entry.id)
      } else if (result.error === 'conflict') put({ ...latest, state: 'conflict', savedVersion: result.version ?? 0 })
      // An expired request can never finish, so the next try starts a new one.
      else put({ ...latest, state: 'failed', error: result.error,
        requestId: result.error === 'invalid' ? crypto.randomUUID() : latest.requestId })
    }
    isSending = false
  }

  function retry(entry) {
    const next = { ...entry, state: 'saving', version: entry.state === 'conflict' ? entry.savedVersion : entry.version }
    put(next)
    keep(next)
    run()
  }

  // Every slot with a finished or unfinished drawing.
  async function slotsIn(playerId, roomId) {
    const prefix = draftSlot(roomId, '')
    const copies = await store.list(playerId)
    return [...new Set([...[...entries.values()].filter(e => e.playerId === playerId).map(e => e.id), ...copies.map(([id]) => id)]
      .filter(id => id.startsWith(prefix)).map(id => id.slice(prefix.length).split(':')[0]))]
  }
  const releaseDraft = async (playerId, roomId) =>
    Promise.all((await slotsIn(playerId, roomId)).map(slot => release(playerId, draftSlot(roomId, slot))))
  const settled = new Set()
  const linkedAt = new Map() // the room revision at which a guest's seat became this player's

  // A bracket hands out slots one at a time, and they can move to another player.
  async function settleBracket(playerId, room) {
    // The public record does not say whose slots are whose.
    if (room.you?.id !== playerId) return
    const isOver = !room.draft || room.phase !== 'draft' || room.you.role !== 'player'
    const mine = new Map((room.draft?.mine || []).map(slot => [slot.slotId, slot]))
    await Promise.all((await slotsIn(playerId, room.id)).map(slotId => {
      const id = draftSlot(room.id, slotId)
      const slot = mine.get(slotId)
      if (['submitted', 'approved'].includes(slot?.status) && slot.entry) return attach(playerId, id, slot.entry)
      return isOver || !slot ? release(playerId, id) : null
    }))
  }

  // Follows the saved room, so it also works when the reply to a lock was lost.
  async function settleDraft(playerId, room) {
    // Read before the link, the player only seems to have left.
    if (room._revision < linkedAt.get(playerId + ':' + room.id)) return
    if (room.mode === 'brackets' && room.phase !== 'lobby') return settleBracket(playerId, room)
    const roster = room.combatants?.[playerId] || []
    const isOver = !['lobby', 'draft'].includes(room.phase) || !room.players?.some(p => p.id === playerId)
    // Once per outcome. A player can be removed, rejoin and lock a new roster.
    const key = [playerId, room.id, ...roster.map(c => c.id)].join(':')
    if (!roster.length && !isOver) return
    if (roster.length && settled.has(key)) return
    settled.add(key)
    await Promise.all((await slotsIn(playerId, room.id)).map(slot => {
      const id = draftSlot(room.id, slot)
      return roster[slot] ? attach(playerId, id, roster[slot]) : release(playerId, id)
    }))
  }

  // A guest's seat now belongs to an account, so that game's drawings do too. `room` is
  // the linked game. Request IDs stay the same, so a save that already arrived is not repeated.
  async function transfer(from, to, room) {
    if (from === to) return
    linkedAt.set(to + ':' + room.id, room._revision)
    await Promise.all([ready(from), ready(to)])
    // Anything the account had here is from a seat it no longer held. Left alone, it could
    // join the guest's combatants.
    await releaseDraft(to, room.id)
    const [copies, existing] = await Promise.all([store.list(from), store.list(to)])
    const times = new Map(existing.map(([id, copy]) => [id, copy.at]))
    const owned = combatantIdsInGame(room, to)
    // A newer copy the account already has is never overwritten.
    const isMoving = (id, at) => !(times.get(id) > at) &&
      (id.startsWith(draftSlot(room.id, '')) || owned.has(id.startsWith(QUEUED) ? id.slice(QUEUED.length) : id))
    // A save refused between signing in and linking can go ahead now.
    const moving = [...entries.values()].filter(e => e.playerId === from && isMoving(e.id, e.at))
      .map(e => ({ ...e, playerId: to, state: e.state === 'failed' ? 'saving' : e.state }))
    change(map => moving.forEach(e => { map.delete(from + ':' + e.id); map.set(keyOf(e), e) }))
    run()
    // The old copy goes only once the new one is stored.
    const move = async (id, write) => { if (await write) await store.clear(from, id) }
    await Promise.all([
      ...moving.map(e => move(e.id, keep(e))),
      // The editor's recovery copies have no state and are not in `entries`.
      ...copies.filter(([id, copy]) => !copy.state && isMoving(id, copy.at)).map(([id, copy]) => move(id, store.write(to, id, copy))),
    ])
  }

  const queued = (playerId, combatantId) => find(playerId, QUEUED + combatantId)
  // Opening a drawing waits for a save that is still on its way.
  function saved(playerId, combatantId) {
    return new Promise(resolve => {
      const check = () => {
        if (queued(playerId, combatantId)?.state === 'saving') return
        listeners.delete(check)
        resolve(queued(playerId, combatantId))
      }
      listeners.add(check)
      check()
    })
  }

  return {
    ready, hold, release, attach, retry, releaseDraft, settleDraft, transfer, saved,
    dropQueued: (playerId, combatantId) => drop(playerId, QUEUED + combatantId),
    draftRooms: playerId => [...new Set([...entries.values()].filter(e => e.playerId === playerId && e.id.startsWith('draft:'))
      .map(e => e.id.split(':').slice(1, -1).join(':')))],
    getAll: () => entries,
    subscribe(notify) { listeners.add(notify); return () => listeners.delete(notify) },
  }
}

export const heldPortraits = createHeldPortraits({
  store: { list: listCopies, read: readCopy, write: writeCopy, clear: clearCopy },
  onSaved: addPortrait,
  // Normal play never loads the saving code.
  async send({ combatantId, version, psd, png, requestId }) {
    const [api, { createSaver }] = await Promise.all([import('./portraitApi.js'), import('./portraitSave.js')])
    return createSaver(api, combatantId, version)({ psd, png, requestId })
  },
})

export function useHeldPortraits(playerId) {
  const entries = useSyncExternalStore(heldPortraits.subscribe, heldPortraits.getAll, heldPortraits.getAll)
  return {
    find: id => entries.get(playerId + ':' + id),
    queued: [...entries.values()].filter(e => e.playerId === playerId && e.state !== 'held'),
  }
}
