import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HEIGHT, WIDTH } from './protocol.ts'
import { MAX_SCALE, View, type Point } from './view.ts'

const near = (a: Point, b: Point, what: string) =>
  assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6, `${what}: ${a} и ${b}`)
const stage = (w: number, h: number) => {
  const v = new View()
  v.resize(w, h)
  return v
}

test('сначала холст виден целиком и по центру', () => {
  for (const [w, h] of [[375, 560], [812, 319], [1152, 760]] as Point[]) {
    const v = stage(w, h)
    const { left, top, right, bottom } = v.visible()
    assert.ok(left >= 0 && top >= 0 && right <= w && bottom <= h)
    assert.ok(Math.abs((right - left) / (bottom - top) - WIDTH / HEIGHT) < 1e-9)
    near([left + right, top + bottom], [w, h], 'центр')
  }
})

test('координаты переводятся туда и обратно при любом масштабе', () => {
  const v = stage(375, 560)
  v.zoom([200, 280], 4)
  v.pan(-37, 21)
  near(v.toBoard(v.toScreen([1234.5, 678.9])), [1234.5, 678.9], 'туда и обратно')
})

test('точка под пальцами остаётся под ними, масштаб от 1 до 4', () => {
  const v = stage(1152, 760)
  const at: Point = [600, 400]
  const before = v.toBoard(at)
  v.zoom(at, 2.5)
  near(v.toBoard(at), before, 'под пальцами')
  v.zoom(at, 100)
  assert.equal(v.scale, MAX_SCALE)
  near(v.toBoard(at), before, 'на пределе')
  v.zoom(at, 0.001)
  assert.equal(v.scale, 1)
  assert.deepEqual([v.x, v.y], [stage(1152, 760).x, stage(1152, 760).y])
})

test('холст нельзя утащить за экран', () => {
  const v = stage(375, 560)
  v.zoom([187, 280], 4)
  for (const [dx, dy] of [[9999, 9999], [-9999, -9999]] as Point[]) {
    v.pan(dx, dy)
    const { left, top, right, bottom } = v.visible()
    assert.ok(right - left >= 375 - 16 && bottom - top >= 560 - 16)
  }
})

test('поворот телефона сохраняет масштаб и центр', () => {
  const v = stage(375, 560)
  v.zoom([187, 280], 4)
  const center = v.toBoard([187.5, 280])
  v.resize(552, 319)
  assert.equal(v.scale, 4)
  near(v.toBoard([276, 159.5]), center, 'центр')
})

test('кадр приближается на весь экран, а вид сам не меняется', () => {
  const v = stage(375, 560)
  const box = { left: 812, top: 38, right: 1562, bottom: 488 }
  const to = v.around(box)
  assert.equal(v.scale, 1)
  v.set(to)
  const [l, t] = v.toScreen([box.left, box.top]), [r, b] = v.toScreen([box.right, box.bottom])
  assert.ok(l >= 0 && t >= 0 && r <= 375.001 && b <= 560, 'кадр виден целиком')
  assert.ok(r - l > 340, 'и занимает всю ширину')
  v.set(v.around({ left: 0, top: 0, right: WIDTH, bottom: HEIGHT }))
  assert.equal(v.scale, 1)
})
