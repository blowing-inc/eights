import { buffer } from 'node:stream/consumers'
import { pathToFileURL } from 'node:url'

const block = 512

// Drop optional padding after the two zero blocks that end a tar. File contents are untouched.
export function trimTar(tar) {
  let offset = 0
  while (offset + block <= tar.length) {
    const header = tar.subarray(offset, offset + block)
    if (header.every(byte => byte === 0)) return tar.subarray(0, offset + 2 * block)
    const size = parseInt(header.toString('latin1', 124, 136), 8)
    // Pass through anything unusual, such as sizes over 8 GB.
    if (!Number.isSafeInteger(size)) return tar
    offset += block + Math.ceil(size / block) * block
  }
  return tar
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(trimTar(await buffer(process.stdin)))
}
