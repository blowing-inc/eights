import { afterEach, expect, it, vi } from 'vitest'
import { subscribeToRoom, supabase } from './supabase.js'

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ removeChannel: vi.fn() }) }))

afterEach(() => vi.useRealTimers())

function connect(onConfirm) {
  let status
  const handlers = {}
  const channel = {
    on(event, _filter, handler) { handlers[event] = handler; return this },
    subscribe(handler) { status = handler; return this },
  }
  const read = vi.fn()
  supabase.channel = () => channel
  supabase.from = () => ({ select() { return this }, eq() { return this }, maybeSingle: read })
  const received = []
  const stop = subscribeToRoom({ id: 'TEST', _revision: 5 }, room => received.push(room._revision), onConfirm)
  const send = revision => handlers.postgres_changes({ new: { data: { _revision: revision } } })
  const join = () => status('SUBSCRIBED')
  const flow = async () => {
    handlers.system({ extension: 'postgres_changes', status: 'ok' })
    for (let i = 0; i < 10; i++) await null // the read settles without timers
  }
  const reconnect = () => { join(); return flow() }
  return { read, received, send, join, flow, reconnect, stop }
}

it('ignores delayed previous-round updates and duplicate revisions', () => {
  const { received, send, stop } = connect()
  for (const revision of [4, 5, 7, 6, 7, 8]) send(revision)
  stop()
  send(9)
  expect(received).toEqual([7, 8])
})

it('recovers missed changes on resubscribe without overwriting a newer event or a left room', async () => {
  const { read, received, send, reconnect, stop } = connect()
  const snapshot = revision => ({ data: { data: { _revision: revision } } })
  read.mockResolvedValueOnce(snapshot(8)).mockResolvedValueOnce(snapshot(9)).mockResolvedValueOnce(snapshot(11))
  await reconnect()
  expect(received).toEqual([8])
  const pending = reconnect()
  send(10)
  await pending
  const final = reconnect()
  stop()
  await final
  expect(received).toEqual([8, 10])
})

it('completes a just-saved result without treating it as a new revision', async () => {
  const confirm = vi.fn()
  const { read, received, send, reconnect, stop } = connect(confirm)
  const saved = { _revision: 5, rounds: [{ id: 'r1', serverResolvedAt: 1000 }] }
  read.mockResolvedValue({ data: { data: saved } })
  await reconnect()
  expect(confirm).toHaveBeenCalledExactlyOnceWith(saved)
  expect(received).toEqual([])
  send(6)
  await reconnect() // the read is now older than the event
  stop()
  await reconnect()
  expect(confirm).toHaveBeenCalledOnce()
  expect(received).toEqual([6])
})

it('reads again when an idle server starts sending changes late', async () => {
  vi.useFakeTimers()
  const { read, received, join, flow } = connect()
  const snapshot = revision => ({ data: { data: { _revision: revision } } })
  read.mockResolvedValueOnce(snapshot(5)).mockResolvedValueOnce(snapshot(7))
  join()
  await vi.advanceTimersByTimeAsync(2000)
  expect(read).toHaveBeenCalledTimes(1) // it does not wait for a server that never answers
  expect(received).toEqual([])
  await flow()
  expect(received).toEqual([7]) // saved after the first read and never sent
})

it('reads once when changes flow straight away, and not at all after leaving', async () => {
  vi.useFakeTimers()
  const table = connect()
  table.read.mockResolvedValue({ data: { data: { _revision: 5 } } })
  await table.reconnect()
  await vi.advanceTimersByTimeAsync(2000)
  expect(table.read).toHaveBeenCalledTimes(1)
  table.join()
  table.stop()
  await vi.advanceTimersByTimeAsync(2000)
  expect(table.read).toHaveBeenCalledTimes(1)
})
