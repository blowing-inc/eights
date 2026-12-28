// How long a connected channel may take to start sending changes before we read without them.
const READY_WAIT = 500

/**
 * Subscribes a channel to database changes and calls `read` whenever a change may have been missed.
 *
 * Realtime reports SUBSCRIBED once the channel is joined, then connects it to the database. On a
 * server that has been idle this takes a couple of seconds, and changes in between are never sent.
 * A system message says when they start to flow, so only a read after that message misses nothing.
 * It normally arrives within the wait, and one read is enough. `onStatus` hears every change of connection.
 */
export function listen(channel, read, onStatus) {
  let timer
  return channel
    .on('system', {}, ({ extension, status }) => {
      if (extension !== 'postgres_changes' || status !== 'ok') return
      clearTimeout(timer)
      read()
    })
    .subscribe(status => {
      clearTimeout(timer)
      onStatus?.(status)
      if (status === 'SUBSCRIBED') timer = setTimeout(read, READY_WAIT)
    })
}
