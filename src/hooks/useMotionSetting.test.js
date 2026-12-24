import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMotionStore } from './useMotionSetting.js'

function device({ saved, reduces = false, storageThrows = false } = {}) {
  const values = new Map(saved === undefined ? [] : [['eights_motion', saved]])
  const refuse = () => { throw new Error('Storage is blocked') }
  vi.stubGlobal('localStorage', {
    getItem: storageThrows ? refuse : key => values.get(key) ?? null,
    setItem: storageThrows ? refuse : (key, value) => values.set(key, value),
    removeItem: storageThrows ? refuse : key => values.delete(key),
  })
  const query = new EventTarget()
  query.matches = reduces
  vi.stubGlobal('matchMedia', () => query)
  const setReduces = next => { query.matches = next; query.dispatchEvent(new Event('change')) }
  return { values, setReduces }
}

afterEach(() => vi.unstubAllGlobals())

describe('the motion setting', () => {
  it('starts from the saved choice', () => {
    device({ saved: 'off' })
    expect(createMotionStore().read()).toEqual({ level: 'off', isFollowingDevice: false })
  })

  it('saves a choice and tells everyone watching', () => {
    const { values } = device()
    const store = createMotionStore()
    const seen = vi.fn()
    store.subscribe(seen)
    // The same level, but no longer following the device.
    store.choose('full')
    expect(seen).toHaveBeenCalledOnce()
    expect(store.read()).toEqual({ level: 'full', isFollowingDevice: false })
    expect(values.get('eights_motion')).toBe('full')
    store.choose('full') // one tap can report itself twice
    expect(seen).toHaveBeenCalledOnce()
    expect(createMotionStore().read()).toEqual({ level: 'full', isFollowingDevice: false })
  })

  it('follows the device until a choice is made, and stops when no one is watching', () => {
    const { setReduces } = device()
    const store = createMotionStore()
    const seen = vi.fn()
    const stop = store.subscribe(seen)
    setReduces(true)
    expect(seen).toHaveBeenCalledOnce()
    expect(store.read()).toEqual({ level: 'reduced', isFollowingDevice: true })
    store.choose('full')
    setReduces(false)
    setReduces(true)
    expect(store.read().level).toBe('full')
    stop()
    seen.mockClear()
    setReduces(false)
    store.choose('off')
    expect(seen).not.toHaveBeenCalled()
  })

  it('can go back to following the device', () => {
    const { values, setReduces } = device({ saved: 'off' })
    const store = createMotionStore()
    store.choose(null)
    expect(store.read()).toEqual({ level: 'full', isFollowingDevice: true })
    expect(values.has('eights_motion')).toBe(false)
    setReduces(true)
    expect(store.read()).toEqual({ level: 'reduced', isFollowingDevice: true })
  })

  // React re-renders forever when an unchanged snapshot is a new object.
  it('returns the same object until something changes', () => {
    device()
    const store = createMotionStore()
    expect(store.read()).toBe(store.read())
  })

  it('keeps a choice until reload when storage throws', () => {
    device({ storageThrows: true, reduces: true })
    const store = createMotionStore()
    expect(store.read()).toEqual({ level: 'reduced', isFollowingDevice: true })
    store.choose('full')
    expect(store.read()).toEqual({ level: 'full', isFollowingDevice: false })
    expect(createMotionStore().read()).toEqual({ level: 'reduced', isFollowingDevice: true })
  })
})
