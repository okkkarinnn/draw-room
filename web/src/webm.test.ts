import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withDuration } from './webm.ts'

const hex = (s: string) => new Uint8Array(s.replaceAll(' ', '').match(/../g)!.map((b) => parseInt(b, 16)))
const HEAD = '1A45DFA3 83 428681 '
const SEGMENT = '18538067 01FFFFFFFFFFFFFF '

test('длительность дописывается, остальное не меняется', () => {
  const tail = '1654AE6B 82 AABB 1F43B675 01FFFFFFFFFFFFFF E7 81 00'
  const out = withDuration(hex(HEAD + SEGMENT + '1549A966 87 2AD7B1 83 0F4240' + tail), 12_500)
  const float = [...new Uint8Array(new Float64Array([12_500]).buffer)].reverse().map((b) => b.toString(16).padStart(2, '0')).join('')
  assert.deepEqual(out, hex(HEAD + SEGMENT + '1549A966 0100000000000012 4489 88' + float + '2AD7B1 83 0F4240' + tail))
})

test('готовую длительность и незнакомый файл не трогает', () => {
  for (const s of [
    HEAD + SEGMENT + '1549A966 87 4489 84 00000000',
    HEAD + '18538067 89 1549A966 84 2AD7B1 80',
    '0000001866747970',
    '',
  ]) {
    const bytes = s ? hex(s) : new Uint8Array()
    assert.equal(withDuration(bytes, 1000), bytes)
  }
})
