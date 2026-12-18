import { describe, expect, it } from 'vitest'
import { CANVAS_SIZE, IMAGE_SIZE, MAX_IMAGE_BYTES, MAX_PSD_BYTES, isPortraitPng, isPortraitPsd } from './files.js'
import { testPng, testPsd } from '../../../scripts/portrait-files.js'

describe('isPortraitPng', () => {
  const png = testPng([224, 38, 43])
  it('accepts a complete card image', () => {
    expect(isPortraitPng(png)).toBe(true)
  })
  it('rejects the wrong size, a cut-off file, extra data and other types', () => {
    expect(isPortraitPng(testPng([0, 0, 0], IMAGE_SIZE * 2))).toBe(false)
    expect(isPortraitPng(png.subarray(0, -1))).toBe(false)
    expect(isPortraitPng(png.subarray(0, 40))).toBe(false)
    expect(isPortraitPng(Buffer.concat([png, Buffer.from('<script>')]))).toBe(false)
    expect(isPortraitPng(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"></svg>' + ' '.repeat(80)))).toBe(false)
    expect(isPortraitPng(new Uint8Array())).toBe(false)
    expect(isPortraitPng(Buffer.concat([png, Buffer.alloc(MAX_IMAGE_BYTES)]))).toBe(false)
  })
  it('rejects a file without pixels', () => {
    const at = png.indexOf('IDAT')
    const length = png.readUInt32BE(at - 4)
    expect(isPortraitPng(Buffer.concat([png.subarray(0, at - 4), png.subarray(at + 8 + length)]))).toBe(false)
  })
})

describe('isPortraitPsd', () => {
  const psd = testPsd()
  it('accepts a canvas-size PSD header', () => {
    expect(isPortraitPsd(psd.subarray(0, 26), psd.length)).toBe(true)
  })
  it('rejects other sizes, formats and oversized files', () => {
    expect(isPortraitPsd(testPsd(CANVAS_SIZE + 1), 5000)).toBe(false)
    expect(isPortraitPsd(Buffer.alloc(26), 5000)).toBe(false)
    expect(isPortraitPsd(psd, MAX_PSD_BYTES + 1)).toBe(false)
    expect(isPortraitPsd(psd.subarray(0, 20), 20)).toBe(false)
  })
})
