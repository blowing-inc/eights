import { expect, it, vi } from 'vitest'
import { subscribeToRoom, supabase } from './supabase.js'

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ removeChannel: vi.fn() }) }))

function connect() {
  let push, status
  const channel = {
    on(_event, _filter, handler) { push = handler; return this },
    subscribe(handler) { status = handler; return this },
  }
  const read = vi.fn()
  supabase.channel = () => channel
  supabase.from = () => ({ select() { return this }, eq() { return this }, maybeSingle: read })
  const received = []
  const stop = subscribeToRoom({ id: 'TEST', _revision: 5 }, room => received.push(room._revision))
  const send = revision => push({ new: { data: { _revision: revision } } })
  const reconnect = () => status('SUBSCRIBED')
  return { read, received, send, reconnect, stop }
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
