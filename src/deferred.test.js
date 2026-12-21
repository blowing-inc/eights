import { describe, expect, it, vi } from 'vitest'
import { onDemand } from './deferred.js'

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
    expect(failure.message).toMatch(/Failed to fetch/)
    expect(await request()).toEqual({ default: 'Table' })
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('treats a loader that throws at once like a failed download', async () => {
    const load = vi.fn(() => { throw new Error('offline') })
    const request = onDemand(load)
    await expect(request()).rejects.toThrow('offline')
    await expect(request()).rejects.toThrow('offline')
    expect(load).toHaveBeenCalledTimes(2)
  })
})
