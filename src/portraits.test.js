import { describe, expect, it } from 'vitest'
import { choosePortrait, mergePortraits, readEveryPage } from './portraits.js'

const row = (id, time, removed_at = null) => ({ id, submitted_at: new Date(time).toISOString(), removed_at })
const first = row('first', 1000)
const second = row('second', 2000)
const third = row('third', 3000)
const resolved = serverResolvedAt => ({ winner: { id: 'c' }, serverResolvedAt })

describe('choosePortrait', () => {
  it('shows the latest image outside resolved rounds', () => {
    expect(choosePortrait([first, second])).toEqual({ image: second })
    expect(choosePortrait([first, second], { winner: null, draw: null })).toEqual({ image: second })
  })
  it('shows nothing without an image', () => {
    expect(choosePortrait(undefined)).toBeNull()
    expect(choosePortrait([], resolved(5000))).toBeNull()
    expect(choosePortrait([row('gone', 1000, 'later')], resolved(5000))).toBeNull()
  })
  it('shows a resolved round as it looked, with the current image as the alternative', () => {
    expect(choosePortrait([first, second, third], resolved(2500))).toEqual({ image: second, label: 'Then', other: third })
    expect(choosePortrait([first, second], { draw: true, serverResolvedAt: 1500 })).toEqual({ image: first, label: 'Then', other: second })
  })
  it('includes an image submitted at the moment the round resolved', () => {
    expect(choosePortrait([first, second], resolved(1000)).image).toBe(first)
  })
  it('offers no alternative when nothing has changed since', () => {
    expect(choosePortrait([first, second], resolved(9000))).toEqual({ image: second })
  })
  it('labels the current image Now when the round came first', () => {
    expect(choosePortrait([first, second], resolved(500))).toEqual({ image: second, label: 'Now' })
    expect(choosePortrait([first], { winner: {} })).toEqual({ image: first, label: 'Now' })
  })
  it.each([['ahead', 9000], ['behind', 1]])('ignores a resolving device whose clock is %s', (_, resolvedAt) => {
    const then = { image: second, label: 'Then', other: third }
    for (const result of [{ winner: { id: 'c' } }, { winner: null, draw: { combatantIds: ['c', 'd'] } }]) {
      expect(choosePortrait([first, second, third], { ...result, resolvedAt, serverResolvedAt: 2500 })).toEqual(then)
      // Rounds resolved before portraits existed have no server time.
      expect(choosePortrait([first, second, third], { ...result, resolvedAt })).toEqual({ image: third, label: 'Now' })
    }
  })
  it('falls back to the previous submission after a removal', () => {
    expect(choosePortrait([first, row('second', 2000, 'later')])).toEqual({ image: first })
    expect(choosePortrait([first, row('second', 2000, 'later'), third], resolved(2500))).toEqual({ image: first, label: 'Then', other: third })
  })
})

describe('mergePortraits', () => {
  it('sorts by submission and ignores repeats', () => {
    expect(mergePortraits([second], [third, first, second]).map(r => r.id)).toEqual(['first', 'second', 'third'])
  })
  it('keeps a removal when an older read arrives afterward', () => {
    const merged = mergePortraits([row('first', 1000, 'later')], [first])
    expect(merged[0].removed_at).toBe('later')
  })
})

describe('readEveryPage', () => {
  const server = (rows, cap) => async from => ({ data: rows.slice(from, from + cap), count: rows.length })
  it('reads past the server row limit, whatever it is', async () => {
    const rows = Array.from({ length: 7 }, (_, i) => i)
    for (const cap of [1, 3, 7, 1000]) expect(await readEveryPage(server(rows, cap))).toEqual({ rows })
  })
  it('asks only once when everything fits', async () => {
    const asked = []
    const page = server([1, 2], 2)
    await readEveryPage(from => { asked.push(from); return page(from) })
    expect(asked).toEqual([0])
    expect(await readEveryPage(server([], 5))).toEqual({ rows: [] })
  })
  it('stops when rows disappear while reading', async () => {
    expect(await readEveryPage(async from => ({ data: from ? [] : [1], count: 3 }))).toEqual({ rows: [1] })
  })
  it('keeps what it has and reports a failed page', async () => {
    const error = new Error('offline')
    expect(await readEveryPage(async from => from ? { data: null, error } : { data: [1], count: 2 })).toEqual({ rows: [1], error })
  })
})
