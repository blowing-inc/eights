import { describe, expect, it } from 'vitest'
import { readExportPages } from '../supabase/functions/admin-action/export-pages.js'

function changingTable(change) {
  let rows = ['b', 'c', 'd'].map(id => ({ id }))
  let calls = 0
  const db = { from: () => ({ select: () => ({ order: () => {
    let cursor = null
    return {
      limit: size => ({
        gt: (_column, id) => { cursor = id; return { then: resolve => limit(size).then(resolve) } },
        then: resolve => limit(size).then(resolve),
      }),
      range: (from, to) => page(rows.slice(from, to + 1)),
    }
    function limit(size) { return page(rows.filter(row => cursor === null || row.id > cursor).slice(0, size)) }
    function page(data) {
      calls++
      if (calls === 1) rows = change(rows)
      return Promise.resolve({ data, error: null })
    }
  } }) }) }
  return db
}

describe.each(['rooms', 'combatants', 'users'])('admin export pagination: %s', table => {
  it('keeps later rows when an earlier row is deleted between pages', async () => {
    const db = changingTable(rows => rows.filter(row => row.id !== 'b'))
    expect((await readExportPages(db, table, 'id', 1)).map(row => row.id)).toEqual(['b', 'c', 'd'])
  })

  it('does not repeat a row when an earlier row is inserted between pages', async () => {
    const db = changingTable(rows => [{ id: 'a' }, ...rows])
    expect((await readExportPages(db, table, 'id', 1)).map(row => row.id)).toEqual(['b', 'c', 'd'])
  })
})

it('propagates a page error instead of returning an incomplete export', async () => {
  const failure = new Error('page failed')
  const db = { from: () => ({ select: () => ({ order: () => ({ limit: () => Promise.resolve({ data: null, error: failure }) }) }) }) }
  await expect(readExportPages(db, 'rooms', 'id', 1)).rejects.toBe(failure)
})
