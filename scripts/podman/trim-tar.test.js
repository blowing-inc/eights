import { expect, it } from 'vitest'
import { trimTar } from './trim-tar.js'

function entry(name, body) {
  const header = Buffer.alloc(512)
  header.write(name)
  header.write(body.length.toString(8).padStart(11, '0') + '\0', 124)
  return Buffer.concat([header, body, Buffer.alloc((512 - body.length % 512) % 512)])
}

const end = Buffer.alloc(1024)

it('drops padding but keeps files that contain only zeros', () => {
  const files = Buffer.concat([entry('a', Buffer.from('hello')), entry('empty', Buffer.alloc(0)), entry('zeros', Buffer.alloc(1500))])
  const trimmed = Buffer.concat([files, end])
  expect(trimTar(Buffer.concat([trimmed, Buffer.alloc(8192)])).equals(trimmed)).toBe(true)
  expect(trimTar(trimmed).equals(trimmed)).toBe(true)
})

it('passes through input it cannot read', () => {
  const odd = Buffer.alloc(2048, 0xff)
  expect(trimTar(odd)).toBe(odd)
  expect(trimTar(Buffer.alloc(0))).toHaveLength(0)
})
