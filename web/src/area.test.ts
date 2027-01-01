import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Area } from './area.ts'
import { bounds, type Shape } from './brush.ts'

const line = (...pts: number[]): Shape => ({ id: 'a', tool: 'marker', color: 0, size: 2, pts }) as unknown as Shape
const at = (x: number, y: number) => ({ left: x, top: y, right: x, bottom: y })

test('клетки закрывают весь штрих вместе с толщиной', () => {
  const area = new Area()
  const s = line(100, 100, 400, 300, 700, 120)
  area.add(s)
  for (let t = 0; t <= 1; t += 0.05) {
    const x = 100 + 300 * t, y = 100 + 200 * t
    for (const [dx, dy] of [[0, 0], [28, 0], [-28, 0], [0, 28], [0, -28]]) assert.ok(area.meets(at(x + dx!, y + dy!), 0))
  }
  const box = bounds(s)
  for (const r of area.rects()) assert.ok(r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom)
})

test('длинная диагональ не занимает весь лист, а края листа не мешают', () => {
  const area = new Area()
  area.add(line(...Array.from({ length: 101 }, (_, i) => [i * 16, i * 10]).flat()))
  const size = area.rects().reduce((sum, r) => sum + (r.right - r.left) * (r.bottom - r.top), 0)
  assert.ok(size < 1600 * 1000 * 0.3, String(size))
  assert.ok(!area.meets(at(1500, 60), 0) && !area.meets(at(60, 900), 0))
  assert.ok(area.meets(at(0, 0), 0) && area.meets(at(1600, 1000), 1))
})
