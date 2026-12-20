import { describe, expect, it } from 'vitest'
import { BACKGROUNDS, backgroundLayerName, countLockedLayers } from './background'
import { countLayersBelowFrame, FRAMES, frameLayerName, getFrame } from './frame'

const layers = (...names: string[]) => names.map(name => ({ name }))

describe('frames', () => {
  it('finds every frame by the name of the top layer', () => {
    for (const frame of FRAMES) {
      const drawing = layers('Drawing', frameLayerName(frame))
      expect(getFrame(drawing)).toBe(frame)
      expect(countLayersBelowFrame(drawing)).toBe(1)
    }
    expect(new Set(FRAMES.map(frameLayerName)).size).toBe(FRAMES.length)
    expect(new Set(FRAMES.map(frame => frame.shape))).toEqual(new Set(['square', 'circle']))
  })

  it('leaves the count of locked backgrounds alone', () => {
    const drawing = layers(backgroundLayerName(BACKGROUNDS[0]), 'Drawing', frameLayerName(FRAMES[0]))
    expect(countLockedLayers(drawing)).toBe(1)
    expect(countLayersBelowFrame(drawing)).toBe(2)
  })

  it('never takes a layer of the player for a frame', () => {
    for (const name of ['Drawing', 'Frame', 'Gold circle', 'Frame - Gold circle', ''])
      expect(getFrame(layers('Drawing', name))).toBeUndefined()
    expect(getFrame(layers(frameLayerName(FRAMES[0]), 'Drawing'))).toBeUndefined()
    // A drawing always keeps a layer to draw on.
    expect(getFrame(layers(frameLayerName(FRAMES[0])))).toBeUndefined()
    expect(getFrame([])).toBeUndefined()
  })
})
