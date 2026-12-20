import { useCallback, useEffect, useRef, useState } from 'react'

// One action at a time, with the reason when the server says no. A lost reply keeps its
// request ID, so trying again can never do the same thing twice. Once the server has
// answered, or the player has chosen something else, the next press is a new request.
export function useActions(act) {
  const [busy, setBusy] = useState(null)
  const [problem, setProblem] = useState(null)
  const running = useRef(false)
  const requests = useRef(new Map())

  const run = useCallback(async (action, payload = {}) => {
    if (running.current) return null
    running.current = true
    // One unconfirmed choice per thing acted on. Picking A, then B, then A is a third choice.
    const key = [action, payload.slotId, payload.roundId, payload.type].join()
    const choice = JSON.stringify(payload)
    const unconfirmed = requests.current.get(key)
    const requestId = unconfirmed?.choice === choice ? unconfirmed.requestId : crypto.randomUUID()
    requests.current.set(key, { choice, requestId })
    setBusy(action)
    setProblem(null)
    try {
      const result = await act(action, { ...payload, requestId })
      requests.current.delete(key)
      return result || true
    } catch (error) {
      const isAnswered = error.code && error.code !== 'offline'
      if (isAnswered) requests.current.delete(key)
      setProblem({ action, code: error.code, payload,
        text: isAnswered ? error.message : 'Could not confirm that. Check your connection and try again.' })
      return null
    } finally {
      running.current = false
      setBusy(null)
    }
  }, [act])

  return { run, busy, problem, dismiss: () => setProblem(null) }
}

// Writes a copy a moment after the last change. Only `save` decides what that means.
export function useAutosave(value, save, { delay = 1200, enabled = true } = {}) {
  const [saved, setSaved] = useState(value)
  const [status, setStatus] = useState(null)
  const latest = useRef(save)
  useEffect(() => { latest.current = save })
  const isDirty = value !== saved
  useEffect(() => {
    if (!enabled || !isDirty) return
    let active = true
    const timer = setTimeout(async () => {
      setStatus('saving')
      try {
        await latest.current(value)
        if (active) setStatus('saved')
        setSaved(value)
      } catch {
        if (active) setStatus('failed')
      }
    }, delay)
    return () => { active = false; clearTimeout(timer) }
  }, [value, enabled, isDirty, delay])
  return { isDirty, status }
}
