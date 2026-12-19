// File checks shared by the Edge Function and its tests. No imports, so Deno and Node both run it.

export const CANVAS_SIZE = 1024
export const IMAGE_SIZE = 512
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024
export const MAX_PSD_BYTES = 40 * 1024 * 1024
export const PSD_HEADER_BYTES = 26

const ascii = (bytes, start, length) => String.fromCharCode(...bytes.subarray(start, start + length))

// A complete 8-bit PNG of exactly the card size, with nothing after its end.
export function isPortraitPng(bytes) {
  if (bytes.length > MAX_IMAGE_BYTES || bytes.length < 57) return false
  if (bytes[0] !== 0x89 || ascii(bytes, 1, 7) !== 'PNG\r\n\x1a\n' || ascii(bytes, 12, 4) !== 'IHDR') return false
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(16) !== IMAGE_SIZE || view.getUint32(20) !== IMAGE_SIZE || bytes[24] !== 8) return false
  if (![2, 6].includes(bytes[25])) return false
  let hasPixels = false
  for (let at = 8; at + 12 <= bytes.length;) {
    const type = ascii(bytes, at + 4, 4)
    if (type === 'IDAT') hasPixels = true
    at += 12 + view.getUint32(at)
    if (type === 'IEND') return hasPixels && at === bytes.length
  }
  return false
}

// The header is enough. Only the owner's own editor ever opens the rest.
export function isPortraitPsd(header, size) {
  if (size > MAX_PSD_BYTES || size <= PSD_HEADER_BYTES || header.length < PSD_HEADER_BYTES) return false
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
  return ascii(header, 0, 4) === '8BPS' && view.getUint16(4) === 1 &&
    view.getUint32(14) === CANVAS_SIZE && view.getUint32(18) === CANVAS_SIZE
}
