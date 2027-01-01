import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BubbleData } from './protocol.ts'
import { begun, HOLD_MS, makeStory, stepAt } from './story.ts'

type Source = Parameters<typeof makeStory>[1][number]
const stroke = (n: number | null, id: string, ...pts: number[]): Source =>
  ({ id, n, tool: 'pen', color: 0, size: 0, frame: 0, pts, w: pts.filter((_, i) => i % 2 === 0).map(() => 80) })
const bubble = (n: number, id: string, text = 'Сәлем!'): BubbleData =>
  ({ id, n, author: 1, kind: 'speech', at: [100, 100], box: [200, 100], tail: [0, 90], text })
const many = (count: number) => Array.from({ length: count }, (_, i) => stroke(i + 1, `s${i}`, 0, 0, 100, 0, 200, 50))

test('порядок создания общий у штрихов и баблов, неподтверждённое последним', () => {
  const s = makeStory('four', [stroke(2, 'б', 0, 0, 9, 9), stroke(7, 'г', 0, 0), stroke(null, 'д', 1, 1)], [bubble(1, 'а'), bubble(5, 'в')])
  assert.deepEqual(s.steps.map((x) => (x.stroke ?? x.bubble).id), ['а', 'б', 'в', 'г', 'д'])
})

test('маленький рисунок ближе к 10 секундам, большой к 20', () => {
  const totals = [3, 20, 100, 400, 5000].map((n) => makeStory('clean', many(n), []).total)
  assert.ok(totals[0]! >= 10_000 && totals[0]! < 11_000, String(totals[0]))
  assert.ok(totals.at(-1)! > 19_500 && totals.at(-1)! <= 20_000, String(totals.at(-1)))
  assert.deepEqual(totals, [...totals].sort((a, b) => a - b))
})

test('шаги идут подряд без пауз, в конце готовый рисунок стоит 2 секунды', () => {
  const s = makeStory('clean', many(50), [bubble(20.5, 'x')])
  let before = 0
  s.steps.forEach((step, i) => {
    assert.ok(step.end > before)
    assert.equal(stepAt(s, (before + step.end) / 2), i)
    before = step.end
  })
  assert.equal(before, s.drawn)
  assert.equal(s.total - s.drawn, HOLD_MS)
  assert.equal(stepAt(s, 0), 0)
  assert.equal(stepAt(s, s.drawn), s.steps.length)
})

test('штрих чертится постепенно и заканчивается теми же точками', () => {
  const s = { ...stroke(1, 'a', 0, 0, 100, 0, 100, 100), frame: 2 }
  s.w[1] = 40
  assert.deepEqual(begun(s, 0).pts, [0, 0, 0, 0])
  assert.deepEqual(begun(s, 0.25), { ...s, pts: [0, 0, 50, 0], w: [80, 60] })
  assert.deepEqual(begun(s, 0.75).pts, [0, 0, 100, 0, 100, 50])
  assert.equal(begun(s, 1), s)
  const dot = { ...stroke(1, 'b', 5, 5), frame: 0 }
  assert.equal(begun(dot, 0), dot)
})

test('повтор не видит того, что нарисовали после запуска', () => {
  const list = many(3)
  const s = makeStory('clean', list, [])
  ;(list[0]!.pts as number[]).push(999, 999)
  list.length = 0
  assert.equal(s.steps.length, 3)
  assert.equal(s.steps[0]!.stroke!.pts.length, 6)
})
