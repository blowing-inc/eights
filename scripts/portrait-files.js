// Small valid files for portrait tests.
import { crc32, deflateSync } from 'node:zlib'

const u32 = value => { const b = Buffer.alloc(4); b.writeUInt32BE(value); return b }
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data])
  return Buffer.concat([u32(data.length), body, u32(crc32(body))])
}

export function testPng(rgb, size = 512) {
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array(size).fill(Buffer.from(rgb)))])
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.concat([u32(size), u32(size), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(Buffer.concat(Array(size).fill(row)))), chunk('IEND', Buffer.alloc(0))])
}

// Only the header is real. The browser tests use drawings made by the editor.
export function testPsd(size = 1024, note = '') {
  const header = Buffer.alloc(26)
  header.write('8BPS')
  header.writeUInt16BE(1, 4); header.writeUInt16BE(3, 12); header.writeUInt32BE(size, 14)
  header.writeUInt32BE(size, 18); header.writeUInt16BE(8, 22); header.writeUInt16BE(3, 24)
  return Buffer.concat([header, Buffer.alloc(100), Buffer.from(note)])
}
