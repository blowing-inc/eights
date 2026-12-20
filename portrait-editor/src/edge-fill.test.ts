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
function fill(target: Uint8ClampedArray, x: number, y: number, rgb: Color) {
  const filled = new Uint8Array(SIZE * SIZE), start = y * SIZE + x, queue = [start]
  filled[start] = 255
  for (let i = queue.pop(); i !== undefined; i = queue.pop()) {
    const px = i % SIZE
    for (const n of [px > 0 ? i - 1 : -1, px < SIZE - 1 ? i + 1 : -1, i - SIZE, i + SIZE]) {
      if (n < 0 || n >= SIZE * SIZE || filled[n]) continue
      if ([0, 1, 2, 3].every(c => Math.abs(target[n * 4 + c] - target[start * 4 + c]) <= 24)) { filled[n] = 255; queue.push(n) }
    }
  }
  fillWithEdges({ filled, target, width: SIZE, height: SIZE, start, rgb: { r: rgb[0], g: rgb[1], b: rgb[2] } })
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

  // New drawings put the line on a transparent layer. Other layers only matter for how it looks.
  for (const [name, line] of Object.entries({ thin: ring(15, 1.5), medium: ring(15, 2.5), thick: ring(15, 5) }))
    it(`leaves no halo along a ${name} line drawn above an opaque background`, () => {
      const target = new Uint8ClampedArray(SIZE * SIZE * 4), blue = [33, 88, 214]
      for (let i = 0; i < SIZE * SIZE; i++) target[i * 4 + 3] = line(i % SIZE, Math.floor(i / SIZE)) * 255
      // What the player sees, with white underneath. The fill never does.
      const shown = () => target.map((value, i) => {
        const alpha = target[i - i % 4 + 3] / 255
        return i % 4 === 3 ? 255 : value * alpha + 255 * (1 - alpha)
      })
      fill(target, 24, 24, RED)
      expect(worst(shown(), draw(line, (x, y) => inRing(x, y) ? RED : WHITE))).toBeLessThan(VISIBLE)
      fill(target, 0, 0, RED)
      fill(target, 24, 24, blue)
      expect(worst(shown(), draw(line, (x, y) => inRing(x, y) ? blue : RED))).toBeLessThan(VISIBLE)
      // The filled layer covers the background completely, so nothing shows through later.
      expect(target.every((value, i) => i % 4 !== 3 || value === 255)).toBe(true)
    })

  for (const [name, line] of Object.entries({ thin: ring(15, 1.5), medium: ring(15, 2.5), thick: ring(15, 5), diagonal }))
    it(`recolors a ${name} stroke on a transparent layer and keeps its shape`, () => {
      const green = [31, 143, 67], blue = [33, 88, 214]
      const stroke = (color: Color) => Uint8ClampedArray.from({ length: SIZE * SIZE * 4 }, (_, i) => {
        const pixel = i >> 2, alpha = Math.round(line(pixel % SIZE, Math.floor(pixel / SIZE)) * 255)
        return i % 4 === 3 ? alpha : alpha && color[i % 4]
      })
      const pixels = stroke(green)
      const start = pixels.findIndex((value, i) => i % 4 === 3 && value === 255) >> 2
      for (const color of [RED, blue]) {
        fill(pixels, start % SIZE, Math.floor(start / SIZE), color)
        const ideal = stroke(color)
        expect(worst(pixels.filter((_, i) => i % 4 === 3), ideal.filter((_, i) => i % 4 === 3))).toBeLessThan(3)
        expect(worst(pixels.map((v, i) => v * pixels[i | 3] / 255), ideal.map((v, i) => v * ideal[i | 3] / 255))).toBeLessThan(VISIBLE)
      }
    })

  it('recolors edge pixels whose color the canvas has rounded', () => {
    // Read from a stroke drawn in the editor, from its solid middle out to the clear layer.
    const columns = [[31, 143, 67, 255], [30, 142, 66, 251], [30, 141, 65, 67], [21, 149, 64, 12], [0, 0, 0, 0]]
    const pixels = Uint8ClampedArray.from({ length: SIZE * SIZE * 4 }, (_, i) => columns[Math.min(4, Math.max(0, (i >> 2) % SIZE - 20))][i % 4])
    fill(pixels, 5, 24, RED)
    const row = columns.map((_, i) => [...pixels.slice((24 * SIZE + 20 + i) * 4, (24 * SIZE + 21 + i) * 4)])
    row.slice(0, 4).forEach(([r, g, b, alpha], i) => {
      expect(Math.abs(alpha - columns[i][3])).toBeLessThan(6)
      expect(Math.max(...[r, g, b].map((value, c) => Math.abs(value - RED[c]) * alpha / 255))).toBeLessThan(VISIBLE / 2)
    })
    expect(row[4]).toEqual([0, 0, 0, 0])
  })

  it('does nothing beyond a closed line', () => {
    const line = ring(15, 1.5), pixels = draw(line, () => WHITE)
    fill(pixels, 24, 24, RED)
    expect(worst(pixels, draw(line, (x, y) => inRing(x, y) ? RED : WHITE))).toBeLessThan(VISIBLE)
  })
})
