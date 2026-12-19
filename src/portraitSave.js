// Saves one combatant's drawing. `api` is injected so the rules can be tested.
//
// Each save has a request ID. A lost reply leaves its outcome unknown, so the same
// files are resent under the same ID, and different files wait until it is known.
// Files may bring their own request ID, so a save can continue after a reload.
// That way a save that did arrive is never repeated or mistaken for someone else's.

const UNKNOWN = new Set(['failed', 'missing_file'])

export function createSaver(api, combatantId, version) {
  let expected = version
  let unsettled = null

  const begin = ({ requestId, png, expectedVersion }) =>
    api.call('begin', { combatantId, requestId, submit: Boolean(png), expectedVersion })

  async function send(request, signal) {
    unsettled = request
    const { psd, png, requestId, expectedVersion } = request
    let result = await begin(request)
    if (result.uploads) {
      if (signal?.aborted) return { error: 'canceled' }
      const sent = await Promise.all([
        api.upload(result.uploads.psd, psd, 'image/vnd.adobe.photoshop'),
        png && api.upload(result.uploads.png, png, 'image/png'),
      ])
      if (signal?.aborted) return { error: 'canceled' }
      if (sent.includes(false)) return { error: 'failed' }
      result = await api.call('finish', { requestId, submit: Boolean(png), expectedVersion })
    }
    if (!UNKNOWN.has(result.error)) unsettled = null
    if (!result.error) expected = result.version
    return result
  }

  // Returns { version, portrait? } or { error, version?, updatedAt? }.
  return async function save(files, { signal, replace } = {}) {
    if (unsettled && unsettled.psd !== files.psd) {
      const earlier = await begin(unsettled)
      if (UNKNOWN.has(earlier.error)) return earlier
      if (!earlier.error && !earlier.uploads) expected = earlier.version
      unsettled = null
    }
    if (replace !== undefined) expected = replace
    if (signal?.aborted) return { error: 'canceled' }
    return send(unsettled || { requestId: crypto.randomUUID(), ...files, expectedVersion: expected }, signal)
  }
}
