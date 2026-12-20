import { describe, expect, it } from 'vitest'
import { fillWithEdges } from './edge-fill'

const SIZE = 48
const BLACK = [0, 0, 0]
const WHITE = [255, 255, 255]
const RED = [224, 38, 43]
const VISIBLE = 16 // of 255, far below the halo flood fill leaves
type Color = number[]

// 1 is fully line, fractions are its anti-aliased edge. The smallest pen draws a half width of 1.5.
const ring = (radius: number, halfWidth: number) => (x: number, y: number) =>
  Math.min(1, Math.max(0, halfWidth + 0.5 - Math.abs(Math.hypot(x - 24, y - 24) - radius)))
const diagonal = (x: number, y: number) => Math.min(1, Math.max(0, 1.5 + 0.5 - Math.abs(x - y * 0.7 - 4) * 0.82))

function draw(line: (x: number, y: number) => number, color: (x: number, y: number) => Color, ink: Color = BLACK) {
  const pixels = new Uint8ClampedArray(SIZE * SIZE * 4)
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const share = line(x, y), i = (y * SIZE + x) * 4, background = color(x, y)
    for (let c = 0; c < 3; c++) pixels[i + c] = ink[c] * share + background[c] * (1 - share)
    pixels[i + 3] = 255
  }
  return pixels
}

// The same steps as the editor: Klecks finds the area, then the edges are filled.
function fill(target: Uint8ClampedArray, x: number, y: number, rgb: Color, composed = target, covered?: Uint8ClampedArray) {
  const shown = composed.slice(), filled = new Uint8Array(SIZE * SIZE), start = y * SIZE + x, queue = [start]
  filled[start] = 255
  for (let i = queue.pop(); i !== undefined; i = queue.pop()) {
    const px = i % SIZE
    for (const n of [px > 0 ? i - 1 : -1, px < SIZE - 1 ? i + 1 : -1, i - SIZE, i + SIZE]) {
      if (n < 0 || n >= SIZE * SIZE || filled[n]) continue
      if ([0, 1, 2, 3].every(c => Math.abs(shown[n * 4 + c] - shown[start * 4 + c]) <= 24)) { filled[n] = 255; queue.push(n) }
    }
  }
  fillWithEdges({ composed: shown, filled, target, covered, width: SIZE, height: SIZE, start, rgb: { r: rgb[0], g: rgb[1], b: rgb[2] } })
  return filled
}

const worst = (a: Uint8ClampedArray, b: Uint8ClampedArray) => a.reduce((max, value, i) => Math.max(max, Math.abs(value - b[i])), 0)
const inRing = (x: number, y: number) => Math.hypot(x - 24, y - 24) < 15

describe('fillWithEdges', () => {
  for (const [name, line] of Object.entries({ thin: ring(15, 1.5), medium: ring(15, 2.5), thick: ring(15, 5), diagonal }))
    for (const [ground, from] of Object.entries({ white: WHITE, peach: [255, 210, 173], navy: [27, 37, 89], 'dark gray': [50, 50, 50] }))
      it(`leaves no halo along a ${name} line on ${ground}`, () => {
        const pixels = draw(line, () => from)
        fill(pixels, 24, 24, RED)
        if (name !== 'diagonal') fill(pixels, 0, 0, RED)
        else fill(pixels, 0, 40, RED)
        expect(worst(pixels, draw(line, () => RED))).toBeLessThan(VISIBLE)
      })

  it('keeps a thin line when the other side already has another color', () => {
    const blue = [33, 88, 214]
    const pixels = draw(ring(15, 0.9), (x, y) => inRing(x, y) ? [50, 50, 50] : RED)
    fill(pixels, 24, 24, blue)
    const center = (24 * SIZE + 39) * 4
    expect([...pixels.slice(center, center + 3)].every(value => value < 30)).toBe(true)
  })

  it('handles a colored line', () => {
    const line = ring(15, 2), green = [31, 143, 67]
    const pixels = draw(line, () => WHITE, green)
    fill(pixels, 24, 24, RED)
    fill(pixels, 0, 0, RED)
    expect(worst(pixels, draw(line, () => RED, green))).toBeLessThan(VISIBLE)
  })

  it('leaks through a gap like any flood fill, and still keeps the line clean', () => {
    const line = (x: number, y: number) => x > 24 && Math.abs(y - 24) < 3 ? 0 : ring(15, 1.5)(x, y)
    const pixels = draw(line, () => WHITE)
    const filled = fill(pixels, 24, 24, RED)
    expect(filled[0]).toBe(255)
    expect(worst(pixels, draw(line, () => RED))).toBeLessThan(VISIBLE)
  })

  it('fills a transparent area beside a line on the same layer', () => {
    const line = ring(15, 1.5), pixels = new Uint8ClampedArray(SIZE * SIZE * 4)
    for (let i = 0; i < SIZE * SIZE; i++) pixels[i * 4 + 3] = line(i % SIZE, Math.floor(i / SIZE)) * 255
    fill(pixels, 24, 24, RED)
    fill(pixels, 0, 0, RED)
    expect(worst(pixels, draw(line, () => RED))).toBeLessThan(VISIBLE)
  })

  // New drawings put the line on a transparent layer over the Background layer.
  for (const [name, line] of Object.entries({ thin: ring(15, 1.5), medium: ring(15, 2.5), thick: ring(15, 5) }))
    it(`leaves no halo along a ${name} line drawn above an opaque background`, () => {
      const target = new Uint8ClampedArray(SIZE * SIZE * 4), blue = [33, 88, 214]
      for (let i = 0; i < SIZE * SIZE; i++) target[i * 4 + 3] = line(i % SIZE, Math.floor(i / SIZE)) * 255
      // What the player sees, with white underneath.
      const shown = () => target.map((value, i) => {
        const alpha = target[i - i % 4 + 3] / 255
        return i % 4 === 3 ? 255 : value * alpha + 255 * (1 - alpha)
      })
      fill(target, 24, 24, RED, shown())
      expect(worst(shown(), draw(line, (x, y) => inRing(x, y) ? RED : WHITE))).toBeLessThan(VISIBLE)
      fill(target, 0, 0, RED, shown())
      fill(target, 24, 24, blue, shown())
      expect(worst(shown(), draw(line, (x, y) => inRing(x, y) ? blue : RED))).toBeLessThan(VISIBLE)
      // The filled layer covers the background completely, so nothing shows through later.
      expect(target.every((value, i) => i % 4 !== 3 || value === 255)).toBe(true)
    })

  it('paints underneath a line on a layer above', () => {
    const line = ring(15, 0.6), composed = draw(line, () => WHITE)
    const above = new Uint8ClampedArray(SIZE * SIZE * 4), target = new Uint8ClampedArray(SIZE * SIZE * 4)
    for (let i = 0; i < SIZE * SIZE; i++) above[i * 4 + 3] = line(i % SIZE, Math.floor(i / SIZE)) * 255
    fill(target, 24, 24, RED, composed, above)
    const under = (24 * SIZE + 39) * 4
    expect([...target.slice(under, under + 4)]).toEqual([...RED, 255])
    expect(target[3]).toBe(0)
  })

  it('does nothing beyond a closed line', () => {
    const line = ring(15, 1.5), pixels = draw(line, () => WHITE)
    fill(pixels, 24, 24, RED)
    expect(worst(pixels, draw(line, (x, y) => inRing(x, y) ? RED : WHITE))).toBeLessThan(VISIBLE)
  })
})
