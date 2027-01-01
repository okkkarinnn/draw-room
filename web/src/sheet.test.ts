import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { HEIGHT, WIDTH } from './protocol.ts'
import { clipOf, FRAMES, frameAt, type Sheet } from './sheet.ts'

// В Node нет Path2D, а здесь важно только, обрезается штрих или нет.
Object.assign(globalThis, { Path2D: class { lineTo() {} closePath() {} } })

const SHEETS = Object.keys(FRAMES) as Sheet[]

test('на каждом листе доступны все кадры и место между ними', () => {
  for (const sheet of SHEETS) {
    const seen = new Set<number>()
    for (let x = 0; x <= WIDTH; x += 7) for (let y = 0; y <= HEIGHT; y += 7) seen.add(frameAt(sheet, x, y))
    assert.equal(seen.size, FRAMES[sheet].length + 1, sheet)
  }
})

test('кадры и промежутки находятся там, где нарисованы', () => {
  assert.equal(frameAt('clean', 800, 500), 0)
  assert.deepEqual([300, 542, 800, 1300].map((x) => frameAt('three', x, 500)), [1, 0, 2, 3])
  assert.deepEqual([[400, 250], [1200, 250], [400, 750], [1200, 750], [800, 500]].map(([x, y]) => frameAt('four', x!, y!)), [1, 2, 3, 4, 0])
  // Между диагональными сторонами: одна и та же x, разные кадры.
  assert.equal(frameAt('manga', 960, 60), 1)
  assert.equal(frameAt('manga', 960, 340), 2)
})

test('целиком внутри кадра штрих не обрезается, а через край обрезается', () => {
  const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom })
  assert.equal(clipOf('four', 1, box(100, 100, 700, 400)), null)
  assert.notEqual(clipOf('four', 1, box(100, 100, 900, 400)), null)
  assert.equal(clipOf('four', 0, box(100, 100, 900, 400)), null)
  // В прямоугольник вокруг кадра попадает, но за диагональю.
  assert.notEqual(clipOf('manga', 1, box(900, 300, 980, 380)), null)
})

test('кадры совпадают с таблицей в протоколе', () => {
  const doc = readFileSync(new URL('../../docs/protocol.md', import.meta.url), 'utf8').replace(/\s/g, '')
  for (const f of FRAMES.manga) {
    const corners = f.flatMap((x, i) => (i % 2 ? [] : [`(${x},${f[i + 1]})`])).join('')
    assert.ok(doc.includes(corners), `нет кадра ${corners}`)
  }
})
