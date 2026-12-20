import { describe, expect, it, vi } from 'vitest'
import { createHeldPortraits, draftSlot, editingId } from './heldPortraits.js'

vi.mock('./portraitStore.js', () => ({ addPortrait: vi.fn() }))

const idle = () => new Promise(resolve => setTimeout(resolve))
const art = name => ({ psd: { name: name + '.psd' }, png: { name: name + '.png' } })

// Stands in for IndexedDB and for saving. `replies` are used before every save succeeds.
function desk({ copies = new Map(), replies = [], canStore = true } = {}) {
  const sent = [], saved = []
  const key = (playerId, id) => playerId + '/' + id
  const store = {
    list: async playerId => [...copies].filter(([k]) => k.startsWith(playerId + '/')).map(([k, v]) => [k.slice(playerId.length + 1), v]),
    read: async (playerId, id) => copies.get(key(playerId, id)),
    write: async (playerId, id, copy) => { if (canStore) copies.set(key(playerId, id), copy); return canStore },
    clear: async (playerId, id) => { copies.delete(key(playerId, id)) },
  }
  const send = async entry => {
    sent.push(entry)
    const reply = await (replies.shift() ?? { version: 1, portrait: { id: 'p', combatant_id: entry.combatantId } })
    if (reply instanceof Error) throw reply
    return reply
  }
  const held = createHeldPortraits({ store, send, onSaved: row => saved.push(row.combatant_id) })
  const states = () => [...held.getAll().values()].map(e => e.id + ' ' + e.state)
  return { held, copies, sent, saved, states }
}
const draft = (roster, phase = 'draft') => ({ id: 'ROOM', phase, players: [{ id: 'me' }], combatants: roster ? { me: roster } : {} })

describe('held portraits', () => {
  it('uploads nothing until the combatant is saved, then saves it once for that combatant', async () => {
    const d = desk()
    await d.held.hold('me', 'form:1', art('owl'))
    await idle()
    expect(d.sent).toEqual([])
    expect([...d.copies.keys()]).toEqual(['me/form:1'])
    await d.held.attach('me', 'form:1', { id: 'owl', name: 'Owl' })
    await idle()
    expect(d.sent).toMatchObject([{ combatantId: 'owl', version: 0, psd: { name: 'owl.psd' }, png: { name: 'owl.png' } }])
    expect(d.saved).toEqual(['owl'])
    expect(d.states()).toEqual([])
    expect(d.copies.size).toBe(0)
  })

  it('discards the drawing and its recovery copy, leaving other slots and players alone', async () => {
    const d = desk()
    for (const slot of [0, 1]) await d.held.hold('me', draftSlot('ROOM', slot), art('slot' + slot))
    await d.held.hold('you', draftSlot('ROOM', 0), art('yours'))
    d.copies.set('me/' + editingId(draftSlot('ROOM', 0)), { psd: {}, version: 0, at: Date.now() })
    d.copies.set('me/saved-combatant', { psd: {}, version: 3, at: Date.now() })
    await d.held.release('me', draftSlot('ROOM', 0))
    expect([...d.copies.keys()].sort()).toEqual(['me/draft:ROOM:1', 'me/saved-combatant', 'you/draft:ROOM:0'])
    expect(d.sent).toEqual([])
  })

  it('does not bring back a drawing that was discarded while it was being written', async () => {
    const d = desk()
    const writing = d.held.hold('me', 'form:1', art('owl'))
    await d.held.release('me', 'form:1')
    await writing
    await idle()
    expect(d.copies.size).toBe(0)
  })

  it('continues the saved version only for the combatant the drawing came from', async () => {
    const d = desk()
    await d.held.hold('me', 'form:1', { ...art('a'), base: 'owl', version: 4 })
    await d.held.attach('me', 'form:1', { id: 'owl', name: 'Owl' })
    await d.held.hold('me', 'form:2', { ...art('b'), base: 'owl', version: 4 })
    await d.held.attach('me', 'form:2', { id: 'renamed', name: 'New Owl' })
    await idle()
    expect(d.sent.map(e => [e.combatantId, e.version])).toEqual([['owl', 4], ['renamed', 0]])
  })

  it('gives each drafted drawing to the combatant locked in its slot', async () => {
    const d = desk()
    await d.held.hold('me', draftSlot('ROOM', 2), art('third'))
    await d.held.hold('me', draftSlot('ROOM', 0), art('first'))
    await d.held.settleDraft('me', draft())
    expect(d.states()).toHaveLength(2) // still drafting
    const roster = ['a', 'b', 'c'].map(id => ({ id, name: id }))
    // Every room update asks again.
    await Promise.all([d.held.settleDraft('me', draft(roster)), d.held.settleDraft('me', draft(roster, 'battle'))])
    await idle()
    expect(d.sent.map(e => [e.combatantId, e.psd.name]).sort()).toEqual([['a', 'first.psd'], ['c', 'third.psd']])
    expect(d.copies.size).toBe(0)
  })

  it('discards drafted drawings when the game goes on without this player', async () => {
    for (const over of [draft(null, 'battle'), draft(null, 'ended'), { ...draft(), players: [] }]) {
      const d = desk()
      await d.held.hold('me', draftSlot('ROOM', 0), art('first'))
      await d.held.settleDraft('me', over)
      expect([d.sent, d.states(), d.copies.size]).toEqual([[], [], 0])
    }
  })

  it('keeps an unfinished drawing recoverable under its combatant', async () => {
    const d = desk()
    d.copies.set('me/' + editingId(draftSlot('ROOM', 0)), { psd: 'unfinished', version: 0, at: 5 })
    await d.held.settleDraft('me', draft([{ id: 'a', name: 'A' }]))
    expect([...d.copies]).toEqual([['me/a', { psd: 'unfinished', version: 0, at: 5 }]])
  })

  it('keeps a failed save and repeats the same request when asked', async () => {
    const d = desk({ replies: [new Error('offline'), { error: 'failed' }] })
    await d.held.hold('me', 'form:1', art('owl'))
    await d.held.attach('me', 'form:1', { id: 'owl', name: 'Owl' })
    await idle()
    for (let i = 0; i < 2; i++) {
      const [entry] = d.held.getAll().values()
      expect(entry).toMatchObject({ state: 'failed', error: 'failed', isStored: true })
      expect([...d.copies.keys()]).toEqual(['me/queued:owl'])
      d.held.retry(entry)
      await idle()
    }
    expect(new Set(d.sent.map(e => e.requestId)).size).toBe(1)
    expect([d.sent.length, d.saved, d.copies.size]).toEqual([3, ['owl'], 0])
  })

  it('starts a new request when the old one has expired', async () => {
    const d = desk({ replies: [{ error: 'invalid' }] })
    await d.held.hold('me', 'form:1', art('owl'))
    await d.held.attach('me', 'form:1', { id: 'owl', name: 'Owl' })
    await idle()
    d.held.retry([...d.held.getAll().values()][0])
    await idle()
    expect(new Set(d.sent.map(e => e.requestId)).size).toBe(2)
  })

  it('replaces a newer saved drawing only when asked', async () => {
    const d = desk({ replies: [{ error: 'conflict', version: 7 }] })
    await d.held.hold('me', 'form:1', art('owl'))
    await d.held.attach('me', 'form:1', { id: 'owl', name: 'Owl' })
    await idle()
    const [entry] = d.held.getAll().values()
    expect(entry.state).toBe('conflict')
    d.held.retry(entry)
    await idle()
    expect(d.sent.map(e => e.version)).toEqual([0, 7])
  })

  it('continues an unfinished save after a reload, with the same request', async () => {
    const before = desk({ replies: [new Promise(() => {})] })
    await before.held.hold('me', 'form:1', art('owl'))
    await before.held.attach('me', 'form:1', { id: 'owl', name: 'Owl' })
    const after = desk({ copies: before.copies })
    await after.held.ready('me')
    await idle()
    expect(after.sent[0].requestId).toBe(before.sent[0].requestId)
    expect([after.saved, after.copies.size]).toEqual([['owl'], 0])
  })

  it('restores a draft after a reload and forgets forms nobody can return to', async () => {
    const copies = new Map()
    const old = Date.now() - 2 * 24 * 60 * 60 * 1000
    copies.set('me/draft:ROOM:0', { ...art('a'), state: 'held', at: old })
    copies.set('me/form:gone', { ...art('b'), state: 'held', at: old })
    copies.set('me/draft:OLD:0', { ...art('c'), state: 'held', at: old * .9 })
    copies.set('me/owl', { psd: {}, version: 2, at: old * .9 }) // the editor's own recovery copy
    const d = desk({ copies })
    await d.held.ready('me')
    expect(d.states()).toEqual(['draft:ROOM:0 held'])
    expect(d.held.draftRooms('me')).toEqual(['ROOM'])
    expect([...copies.keys()]).toEqual(['me/draft:ROOM:0', 'me/owl'])
  })

  it('still works, and says so, when this device refuses to store copies', async () => {
    const d = desk({ canStore: false })
    await d.held.hold('me', 'form:1', art('owl'))
    expect([...d.held.getAll().values()][0].isStored).toBe(false)
    await d.held.attach('me', 'form:1', { id: 'owl', name: 'Owl' })
    await idle()
    expect(d.saved).toEqual(['owl'])
  })

  it('lets the editor wait for a save that is on its way', async () => {
    const reply = Promise.withResolvers()
    const d = desk({ replies: [reply.promise] })
    await d.held.hold('me', 'form:1', art('owl'))
    await d.held.attach('me', 'form:1', { id: 'owl', name: 'Owl' })
    let isDone = false
    const waiting = d.held.saved('me', 'owl').then(entry => { isDone = true; return entry })
    await idle()
    expect(isDone).toBe(false)
    reply.resolve({ version: 1 })
    expect(await waiting).toBeUndefined()
  })

  describe('when a guest seat is linked to an account', () => {
    const linked = (roster = []) => ({ ...draft(), players: [{ id: 'acct' }], combatants: { acct: roster.map(id => ({ id, name: id })) } })

    it('moves held drawings and recovery copies for that game only, then attaches them', async () => {
      const d = desk()
      await d.held.hold('me', draftSlot('ROOM', 0), art('first'))
      await d.held.hold('me', draftSlot('OTHER', 0), art('other'))
      for (const id of [editingId(draftSlot('ROOM', 1)), 'mine', 'unrelated']) d.copies.set('me/' + id, { psd: { name: id }, version: 2, at: Date.now() })
      await d.held.transfer('me', 'acct', linked(['mine']))
      expect([...d.copies.keys()].sort()).toEqual(['acct/draft:ROOM:0', 'acct/draft:ROOM:1:edit', 'acct/mine', 'me/draft:OTHER:0', 'me/unrelated'])
      expect(d.held.draftRooms('acct')).toEqual(['ROOM'])
      expect(d.sent).toEqual([])
      await d.held.settleDraft('acct', linked(['a', 'b']))
      await idle()
      expect(d.sent).toMatchObject([{ playerId: 'acct', combatantId: 'a', psd: { name: 'first.psd' } }])
      expect([...d.copies.keys()].sort()).toEqual(['acct/b', 'acct/mine', 'me/draft:OTHER:0', 'me/unrelated'])
    })

    it('continues a save that was refused before the link, with the same request', async () => {
      const d = desk({ replies: [{ error: 'not_owner' }] })
      await d.held.hold('me', 'form:1', art('owl'))
      await d.held.attach('me', 'form:1', { id: 'owl', name: 'Owl' })
      await idle()
      expect(d.states()).toEqual(['queued:owl failed'])
      await d.held.transfer('me', 'acct', linked(['owl']))
      await idle()
      expect(d.sent.map(e => e.playerId)).toEqual(['me', 'acct'])
      expect(d.sent[1].requestId).toBe(d.sent[0].requestId)
      expect([d.saved, d.states(), d.copies.size]).toEqual([['owl'], [], 0])
    })

    it('asks again under the same request when a save was on its way, and keeps a conflict for the player', async () => {
      const reply = Promise.withResolvers()
      const d = desk({ replies: [{ error: 'conflict', version: 4 }, reply.promise] })
      for (const id of ['fox', 'owl']) {
        await d.held.hold('me', 'form:' + id, art(id))
        await d.held.attach('me', 'form:' + id, { id, name: id })
      }
      await idle()
      await d.held.transfer('me', 'acct', linked(['fox', 'owl']))
      reply.resolve({ error: 'invalid' }) // the guest's session ended half way
      await idle()
      expect(d.sent.map(e => [e.playerId, e.combatantId])).toEqual([['me', 'fox'], ['me', 'owl'], ['acct', 'owl']])
      expect(d.sent[2].requestId).toBe(d.sent[1].requestId)
      expect(d.states()).toEqual(['queued:fox conflict'])
      expect([...d.copies.keys()]).toEqual(['acct/queued:fox'])
    })

    it('moves what an earlier visit left, and changes nothing when the guest registered', async () => {
      const copies = new Map([['me/queued:owl', { ...art('owl'), state: 'saving', combatantId: 'owl', requestId: 'r1', version: 0, at: Date.now() }]])
      const d = desk({ copies, replies: [{ error: 'failed' }, { error: 'failed' }] })
      await d.held.transfer('me', 'me', linked())
      expect([...copies.keys()]).toEqual(['me/queued:owl'])
      await d.held.transfer('me', 'acct', linked(['owl']))
      await idle()
      expect([...copies.keys()]).toEqual(['acct/queued:owl'])
      expect(new Set(d.sent.map(e => e.requestId))).toEqual(new Set(['r1']))
    })

    it('never mixes in what the account left in that room, or overwrites its newer copy', async () => {
      const d = desk()
      await d.held.hold('acct', draftSlot('ROOM', 1), art('stale'))
      await d.held.hold('acct', draftSlot('OTHER', 0), art('elsewhere'))
      d.copies.set('acct/' + editingId(draftSlot('ROOM', 2)), { psd: {}, version: 0, at: Date.now() })
      await d.held.hold('me', draftSlot('ROOM', 0), art('guest'))
      for (const [id, mine, theirs] of [['owl', 5, 9], ['fox', 9, 5]]) {
        d.copies.set('me/' + id, { psd: { name: 'guest' }, version: 1, at: mine })
        d.copies.set('acct/' + id, { psd: { name: 'account' }, version: 1, at: theirs })
      }
      await d.held.transfer('me', 'acct', linked(['owl', 'fox']))
      expect([...d.copies.keys()].sort()).toEqual(['acct/draft:OTHER:0', 'acct/draft:ROOM:0', 'acct/fox', 'acct/owl', 'me/owl'])
      expect([d.copies.get('acct/owl').psd.name, d.copies.get('acct/fox').psd.name]).toEqual(['account', 'guest'])
      expect(d.copies.get('acct/draft:ROOM:0').psd.name).toBe('guest.psd')
    })

    it('ignores a copy of the game read before the link, which would discard the drawings', async () => {
      const d = desk()
      await d.held.hold('me', draftSlot('ROOM', 0), art('owl'))
      await d.held.transfer('me', 'acct', { ...linked(), _revision: 8 })
      await d.held.settleDraft('acct', { ...draft(), _revision: 7 })
      expect(d.states()).toEqual(['draft:ROOM:0 held'])
      await d.held.settleDraft('acct', { ...draft(), _revision: 9 }) // really removed
      expect(d.states()).toEqual([])
    })

    it('keeps the drawing in memory when this device refuses to store copies', async () => {
      const d = desk({ canStore: false })
      await d.held.hold('me', draftSlot('ROOM', 0), art('owl'))
      await d.held.transfer('me', 'acct', linked())
      expect([...d.held.getAll().values()]).toMatchObject([{ playerId: 'acct', isStored: false, psd: { name: 'owl.psd' } }])
    })
  })
})

describe('drawings for a bracket', () => {
  const bracket = (mine, { phase = 'draft', you = { id: 'me', role: 'player' } } = {}) =>
    ({ id: 'ROOM', mode: 'brackets', phase, players: [{ id: 'me' }], combatants: {}, draft: { mine }, you })
  const slot = (slotId, status, id) => ({ slotId, status, entry: id ? { id, name: id } : null })

  it('saves each drawing as its slot is submitted and keeps the unfinished ones', async () => {
    const d = desk()
    await d.held.hold('me', draftSlot('ROOM', 'k7x'), art('owl'))
    await d.held.hold('me', draftSlot('ROOM', 'q2m'), art('fox'))
    await d.held.settleDraft('me', bracket([slot('k7x', 'submitted', 'owl'), slot('q2m', 'open')]))
    await idle()
    expect(d.sent).toMatchObject([{ combatantId: 'owl' }])
    expect(d.states()).toEqual(['draft:ROOM:q2m held'])
  })
  it('keeps a replacement drawing away from the vetoed combatant', async () => {
    const d = desk()
    await d.held.hold('me', draftSlot('ROOM', 'k7x'), art('new'))
    await d.held.settleDraft('me', bracket([slot('k7x', 'vetoed', 'owl')]))
    expect(d.sent).toEqual([])
    expect(d.states()).toEqual(['draft:ROOM:k7x held'])
  })
  it('lets go once the slot is passed off or the draft ends', async () => {
    for (const room of [bracket([]), bracket([slot('k7x', 'open')], { phase: 'opening' })]) {
      const d = desk()
      await d.held.hold('me', draftSlot('ROOM', 'k7x'), art('owl'))
      await d.held.settleDraft('me', room)
      expect(d.states()).toEqual([])
      expect(d.sent).toEqual([])
    }
  })
  it('does nothing with the public record, which names no slots', async () => {
    const d = desk()
    await d.held.hold('me', draftSlot('ROOM', 'k7x'), art('owl'))
    await d.held.settleDraft('me', bracket([], { you: undefined }))
    expect(d.states()).toEqual(['draft:ROOM:k7x held'])
  })
})
