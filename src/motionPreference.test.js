import { describe, expect, it } from 'vitest'
import { resolveMotion } from './motionPreference.js'

describe('resolveMotion', () => {
  it.each([undefined, null])('follows the device when nothing is saved (%s)', saved => {
    expect(resolveMotion(saved, false)).toEqual({ level: 'full', isFollowingDevice: true })
    expect(resolveMotion(saved, true)).toEqual({ level: 'reduced', isFollowingDevice: true })
  })

  it.each(['full', 'reduced', 'off'])('keeps a saved %s whatever the device prefers', saved => {
    for (const deviceReduces of [false, true]) {
      expect(resolveMotion(saved, deviceReduces)).toEqual({ level: saved, isFollowingDevice: false })
    }
  })

  it.each(['', 'FULL', 'none', 'constructor'])('treats the unknown value "%s" as no choice', saved => {
    expect(resolveMotion(saved, false)).toEqual({ level: 'full', isFollowingDevice: true })
    expect(resolveMotion(saved, true)).toEqual({ level: 'reduced', isFollowingDevice: true })
  })
})
