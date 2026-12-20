import { describe, expect, it } from 'vitest'
import { BACKGROUNDS, backgroundLayerName, countLockedLayers, getBackground } from './background'

const layers = (...names: string[]) => names.map(name => ({ name }))

describe('locked backgrounds', () => {
  it('finds every background by its layer name', () => {
    for (const background of BACKGROUNDS) {
      const drawing = layers(backgroundLayerName(background), 'Drawing')
      expect(getBackground(drawing)).toBe(background)
      expect(countLockedLayers(drawing)).toBe(1)
    }
    expect(new Set(BACKGROUNDS.map(backgroundLayerName)).size).toBe(BACKGROUNDS.length)
  })

  it('never locks a layer from before backgrounds, whatever the player called it', () => {
    for (const name of ['Drawing', 'Background', 'background', 'Sunburst', 'Background - Sunburst', ''])
      expect(countLockedLayers(layers(name, 'Layer 1'))).toBe(0)
    expect(countLockedLayers([])).toBe(0)
  })

  it('only looks at the bottom layer', () => {
    expect(countLockedLayers(layers('Drawing', backgroundLayerName(BACKGROUNDS[0])))).toBe(0)
  })
})
