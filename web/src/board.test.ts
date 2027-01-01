import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Board } from './board.ts'
import { extendCurve, tail } from './curve.ts'
import type { RoomEvent, StrokeData } from './protocol.ts'

/** Толщина в тестах равна x точки: так видно, что она не отстала. */
const xs = (pts: number[]) => pts.filter((_, i) => i % 2 === 0)
const data = (n: number, id: string, pts: number[], done = true): StrokeData =>
  ({ n, id, user: 9, tool: 'pen', color: 0, size: 0, done, pts, w: xs(pts) })
const begin = (seq: number, n: number, id: string, pts: number[]): RoomEvent =>
  ({ t: 'begin', seq, n, id, user: 9, tool: 'pen', color: 0, size: 0, pts, w: xs(pts) })

test('свой штрих занимает место, которое назначил сервер', () => {
  const b = new Board()
  b.load(0, 1, [])
  const mine = b.start('pen', 1, 1, [5, 5], [5])
  b.extend(mine, 6, 6, 6)
  assert.ok(b.apply(begin(1, 1, 'other', [1, 1])))
  assert.deepEqual(b.pending, [mine])
  assert.ok(b.apply(begin(2, 2, mine.id, [5, 5])))
  assert.deepEqual(b.pending, [])
  assert.deepEqual(b.strokes.map((s) => s.id), ['other', mine.id])
  assert.deepEqual(mine.pts, [5, 5, 6, 6], 'эхо не дублирует и не теряет точки')
  assert.ok(b.apply({ t: 'append', seq: 3, id: mine.id, from: 1, pts: [6, 6], w: [6] }))
  assert.ok(b.apply({ t: 'end', seq: 4, id: mine.id }))
  assert.deepEqual(mine.pts, [5, 5, 6, 6])
  assert.ok(mine.done)
})

test('чужой незаконченный штрих из снимка продолжается', () => {
  const b = new Board()
  b.load(7, 1, [data(3, 'x', [1, 1], false)])
  assert.ok(b.apply({ t: 'append', seq: 8, id: 'x', from: 1, pts: [2, 2], w: [2] }))
  assert.ok(b.apply({ t: 'end', seq: 9, id: 'x' }))
  assert.deepEqual(b.strokes[0]!.pts, [1, 1, 2, 2])
  assert.deepEqual(b.strokes[0]!.w, [1, 2])
})

test('у ластика всегда цвет 0, какой бы ни был выбран', () => {
  const b = new Board()
  assert.equal(b.start('eraser', 6, 1, [1, 1], [1]).color, 0)
  assert.equal(b.start('pen', 6, 1, [1, 1], [1]).color, 6)
})

test('пропуск seq замечен', () => {
  const b = new Board()
  b.load(7, 1, [])
  assert.equal(b.apply({ t: 'leave', seq: 9, user: 1 }), false)
})

test('при нехватке точек остаётся принятая часть', () => {
  const b = new Board()
  b.load(0, 1, [])
  const mine = b.start('pen', 0, 0, [1, 1], [1])
  b.extend(mine, 2, 2, 2)
  b.extend(mine, 3, 3, 3)
  b.apply(begin(1, 1, mine.id, [1, 1]))
  b.apply({ t: 'append', seq: 2, id: mine.id, from: 1, pts: [2, 2], w: [2] })
  b.apply({ t: 'end', seq: 3, id: mine.id })
  assert.deepEqual(b.strokes[0]!.pts, [1, 1, 2, 2])
  assert.deepEqual(b.strokes[0]!.w, [1, 2])
})

test('лимиты считаются вместе с неподтверждённым и освобождаются', () => {
  const b = new Board()
  b.load(0, 1, Array.from({ length: 4999 }, (_, i) => data(i + 1, `s${i}`, [1, 1])))
  assert.equal(b.full(true), null)
  b.start('pen', 0, 0, [1, 1], [1])
  assert.equal(b.full(true), 'strokes_limit')
  assert.equal(b.full(false), null, 'начатый штрих можно дорисовать')
  b.apply({ t: 'undo', seq: 1, id: 's0' })
  assert.equal(b.full(true), null)
  b.load(0, 1, [data(1, 'big', new Array(1_000_000).fill(1))])
  assert.equal(b.full(false), 'points_limit')
  b.apply({ t: 'undo', seq: 1, id: 'big' })
  assert.equal(b.full(false), null)
})

test('кривая гладкая на стыках и не зависит от размера пачек', () => {
  // Резкий зигзаг из редких точек, как при быстром движении.
  const pts = [0, 0, 300, 20, 320, 400, 700, 380, 720, 10]
  type Op = [string, ...number[]]
  const record = (steps: number[]) => {
    const ops: Op[] = []
    const sink = {
      moveTo: (...a: number[]) => void ops.push(['M', ...a]),
      lineTo: (...a: number[]) => void ops.push(['L', ...a]),
      quadraticCurveTo: (...a: number[]) => void ops.push(['Q', ...a]),
    }
    let done = 0
    for (const count of steps) done = extendCurve(sink, pts.slice(0, count * 2), done)
    return ops
  }
  const ops = record([5])
  assert.deepEqual(record([1, 2, 3, 4, 5]), ops)

  // Направление в конце куска совпадает с направлением в начале следующего.
  const angle = (x1: number, y1: number, x2: number, y2: number) => Math.atan2(y2 - y1, x2 - x1)
  const curves = ops.filter((o) => o[0] === 'Q') as [string, number, number, number, number][]
  assert.equal(curves.length, 3)
  for (let i = 1; i < curves.length; i++) {
    const [, cx, cy, x, y] = curves[i - 1]!
    const [, nx, ny] = curves[i]!
    assert.ok(Math.abs(angle(cx, cy, x, y) - angle(x, y, nx, ny)) < 1e-9)
  }
  const last = curves.at(-1)!
  const [x1, y1, x2, y2] = tail(pts)!
  assert.deepEqual([x1, y1, x2, y2], [last[3], last[4], 720, 10])
  assert.ok(Math.abs(angle(last[1], last[2], x1, y1) - angle(x1, y1, x2, y2)) < 1e-9)
})
