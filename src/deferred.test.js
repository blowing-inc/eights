import { describe, expect, it, vi } from 'vitest'
import { isLoadFailure, onDemand } from './deferred.js'

describe('onDemand', () => {
  it('downloads once and shares the result', async () => {
    const load = vi.fn(async () => ({ default: 'Table' }))
    const request = onDemand(load)
    expect(load).not.toHaveBeenCalled()
    const [first, second] = await Promise.all([request(), request()])
    expect(await request()).toBe(first)
    expect(second).toBe(first)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('forgets a failed download so the next attempt asks again', async () => {
    const load = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
      .mockResolvedValueOnce({ default: 'Table' })
    const request = onDemand(load)
    const failure = await request().catch(error => error)
    expect(isLoadFailure(failure)).toBe(true)
    expect(failure.message).toMatch(/Failed to fetch/)
    expect(await request()).toEqual({ default: 'Table' })
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('treats a loader that throws at once like a failed download', async () => {
    const request = onDemand(() => { throw 'offline' })
    const failure = await request().catch(error => error)
    expect(failure).toBeInstanceOf(Error)
    expect(failure.message).toBe('offline')
    expect(isLoadFailure(failure)).toBe(true)
  })

  it('leaves other errors to the app error screen', () => {
    expect(isLoadFailure(new Error('A screen broke while rendering'))).toBe(false)
    expect(isLoadFailure(null)).toBe(false)
  })
})
