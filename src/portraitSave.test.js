import { describe, expect, it } from 'vitest'
import { createSaver } from './portraitSave.js'

// Stands in for the Edge Function: versions, request IDs and lost replies.
function server() {
  const state = { version: 0, images: 0, done: new Map(), lose: [], uploads: 0, blockUpload: false }
  const run = {
    begin: ({ requestId, expectedVersion }) => state.done.get(requestId) ||
      (expectedVersion === state.version ? { uploads: { psd: {}, png: {} } } : { error: 'conflict', version: state.version }),
    finish: ({ requestId, submit, expectedVersion }) => {
      if (state.done.has(requestId)) return state.done.get(requestId)
      if (expectedVersion !== state.version) return { error: 'conflict', version: state.version }
      state.version++
      if (submit) state.images++
      state.done.set(requestId, { version: state.version })
      return state.done.get(requestId)
    },
  }
  state.api = {
    async call(action, body) {
      const result = run[action](body)
      if (state.lose[0] !== action) return result
      state.lose.shift()
      return { error: 'failed' }
    },
    async upload() { state.uploads++; return !state.blockUpload },
  }
  return state
}
const drawing = (png = true) => ({ psd: {}, png: png ? {} : undefined })

describe('createSaver', () => {
  it('saves privately, then submits', async () => {
    const s = server(), save = createSaver(s.api, 'c', 0)
    expect(await save(drawing(false))).toEqual({ version: 1 })
    expect([s.uploads, s.images]).toEqual([1, 0])
    expect(await save(drawing())).toEqual({ version: 2 })
    expect([s.uploads, s.images]).toEqual([3, 1])
  })
  it('does not add a second image when the reply was lost and the same drawing is sent again', async () => {
    const s = server(), save = createSaver(s.api, 'c', 0), files = drawing()
    s.lose = ['finish']
    expect(await save(files)).toEqual({ error: 'failed' })
    expect(await save(files)).toEqual({ version: 1 })
    expect(s.images).toBe(1)
  })
  it('continues from a save that arrived after its reply was lost', async () => {
    const s = server(), save = createSaver(s.api, 'c', 0)
    s.lose = ['finish']
    await save(drawing())
    expect(await save(drawing())).toEqual({ version: 2 })
  })
  it('does not start a new save while the earlier outcome is still unknown', async () => {
    const s = server(), save = createSaver(s.api, 'c', 0)
    s.lose = ['finish', 'begin']
    await save(drawing())
    expect(await save(drawing())).toEqual({ error: 'failed' })
    expect(s.version).toBe(1)
    expect(await save(drawing())).toEqual({ version: 2 })
  })
  it('retries after a failed upload', async () => {
    const s = server(), save = createSaver(s.api, 'c', 0), files = drawing()
    s.blockUpload = true
    expect(await save(files)).toEqual({ error: 'failed' })
    s.blockUpload = false
    expect(await save(files)).toEqual({ version: 1 })
  })
  it('reports a save from another device and replaces it only when asked', async () => {
    const s = server(), save = createSaver(s.api, 'c', 0), files = drawing()
    s.version = 4
    expect(await save(files)).toEqual({ error: 'conflict', version: 4 })
    expect(await save(files)).toEqual({ error: 'conflict', version: 4 })
    expect(await save(files, { replace: 4 })).toEqual({ version: 5 })
  })
  it('stops before finishing when canceled', async () => {
    const s = server(), save = createSaver(s.api, 'c', 0), stop = new AbortController()
    const upload = s.api.upload
    s.api.upload = (...args) => { stop.abort(); return upload(...args) }
    expect(await save(drawing(), { signal: stop.signal })).toEqual({ error: 'canceled' })
    expect([s.version, s.images]).toEqual([0, 0])
    expect(await save(drawing())).toEqual({ version: 1 })
  })
})
