import { describe, expect, it } from 'vitest'
import { readRoomPages } from './roomPages.js'

function makePagedReader(initialRows, mutateAfterFirstPage) {
  let rows = [...initialRows]
  let calls = 0
  return async (lastId, limit) => {
    calls++
    const page = rows
      .filter(row => lastId === null || row.id > lastId)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, limit)
    if (calls === 1 && mutateAfterFirstPage) rows = mutateAfterFirstPage(rows)
    return { data: page, error: null }
  }
}

describe('readRoomPages', () => {
  it('aggregates across multiple pages past 1,000 rows until an empty final page', async () => {
    const all = Array.from({ length: 1005 }, (_, i) => ({ id: `r${String(i).padStart(4, '0')}`, data: { n: i } }))
    const seenCursors = []
    const result = await readRoomPages(async (lastId, limit) => {
      seenCursors.push(lastId)
      return { data: all.filter(r => lastId === null || r.id > lastId).slice(0, limit), error: null }
    }, 250)
    expect(result).toHaveLength(1005)
    expect(seenCursors).toEqual([null, 'r0249', 'r0499', 'r0749', 'r0999', 'r1004'])
  })

  it('handles an exact multiple of page size followed by an empty final page', async () => {
    const all = ['r1', 'r2', 'r3', 'r4'].map(id => ({ id }))
    const calls = []
    const result = await readRoomPages(async (lastId, limit) => {
      calls.push(lastId)
      return { data: all.filter(r => lastId === null || r.id > lastId).slice(0, limit), error: null }
    }, 2)
    expect(result.map(r => r.id)).toEqual(['r1', 'r2', 'r3', 'r4'])
    expect(calls).toEqual([null, 'r2', 'r4'])
  })

  it('returns empty array when the first page is empty', async () => {
    const result = await readRoomPages(async () => ({ data: [], error: null }), 10)
    expect(result).toEqual([])
  })

  it('propagates a page error instead of returning partial rows', async () => {
    const failure = new Error('boom')
    let call = 0
    await expect(readRoomPages(async () => {
      call++
      if (call === 2) return { data: null, error: failure }
      return { data: [{ id: 'r1' }], error: null }
    }, 1)).rejects.toBe(failure)
  })

  it('stays stable when rows before the cursor are inserted or deleted between pages', async () => {
    const base = ['b', 'c', 'd'].map(id => ({ id }))
    const afterDelete = await readRoomPages(makePagedReader(base, rows => rows.filter(r => r.id !== 'b')), 1)
    expect(afterDelete.map(r => r.id)).toEqual(['b', 'c', 'd'])
    const afterInsert = await readRoomPages(makePagedReader(base, rows => [{ id: 'a' }, ...rows]), 1)
    expect(afterInsert.map(r => r.id)).toEqual(['b', 'c', 'd'])
  })

  it('returns all pages when database collation orders mixed-case ids differently from JS code units', async () => {
    const pages = [
      [{ id: 'Z999' }, { id: 'a100' }],
      [{ id: 'B200' }],
      [],
    ]
    let call = 0
    const result = await readRoomPages(async () => ({ data: pages[call++], error: null }), 2)
    expect(result.map(r => r.id)).toEqual(['Z999', 'a100', 'B200'])
  })

  it('stops cleanly for id-less offline fixtures and throws if the cursor repeats', async () => {
    const noId = await readRoomPages(async () => ({ data: [{ data: { code: 'A' } }], error: null }), 10)
    expect(noId).toEqual([{ data: { code: 'A' } }])

    let calls = 0
    await expect(readRoomPages(async () => {
      calls++
      return { data: [{ id: 'r1' }, { id: 'r2' }], error: null }
    }, 2)).rejects.toThrow('Room pagination cursor did not advance')
    expect(calls).toBe(2)
  })
})
