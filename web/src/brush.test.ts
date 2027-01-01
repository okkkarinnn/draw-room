import assert from 'node:assert/strict'
import { test } from 'node:test'

/** Path2D, который запоминает команды: в Node настоящего нет. */
class Recorder {
  ops: (string | number)[][]
  constructor(from?: Recorder) {
    this.ops = from ? [...from.ops] : []
  }
  moveTo(...a: number[]): void { this.ops.push(['M', ...a]) }
  lineTo(...a: number[]): void { this.ops.push(['L', ...a]) }
  quadraticCurveTo(...a: number[]): void { this.ops.push(['Q', ...a]) }
  arc(...a: number[]): void { this.ops.push(['A', ...a]) }
  closePath(): void { this.ops.push(['Z']) }
}
Object.assign(globalThis, { Path2D: Recorder })
const { cost, random, reach, trace } = await import('./brush.ts')
type Shape = import('./brush.ts').Shape

const ops = (s: Shape) => (trace(s).update(s) as unknown as Recorder).ops
const TOOLS = ['pen', 'marker', 'hatch', 'eraser'] as const

/** Рваная линия с возвратами, повторами точек и дальними прыжками. */
function wild(seed: number, n: number): Shape['pts'] {
  const pts = [800, 500]
  for (let i = 1; i < n; i++) {
    const far = random(seed, i * 5) < 0.05 ? 900 : 25
    const same = random(seed, i * 5 + 1) < 0.05
    for (const [at, max] of [[2, 1600], [3, 1000]] as const) {
      const v = pts.at(-2)! + (same ? 0 : (random(seed, i * 5 + at) - 0.5) * far)
      pts.push(Math.round(Math.min(max, Math.max(0, v)) * 10) / 10)
    }
  }
  return pts
}
const shape = (tool: Shape['tool'], size: number, pts: Shape['pts'], id = '1234abcd'): Shape =>
  ({ id, tool, size, color: 0, pts, w: tool === 'pen' ? pts.filter((_, i) => i % 2 === 0).map((x) => Math.round(x) % 101) : [] })

test('штрих, который видели по частям, совпадает с построенным сразу', () => {
  for (const tool of TOOLS) {
    for (let seed = 1; seed <= 30; seed++) {
      const all = shape(tool, seed % 3, wild(seed, 80))
      const grown = trace(all)
      for (let n = 1; n < 80; n += 1 + Math.floor(random(seed, n) * 6)) {
        const part = { ...all, pts: all.pts.slice(0, n * 2), w: all.w.slice(0, n) }
        const seen = (grown.update(part) as unknown as Recorder).ops
        assert.deepEqual(seen, ops(part), `${tool}, seed ${seed}, точек ${n}`)
      }
      assert.deepEqual((grown.update(all) as unknown as Recorder).ops, ops(all))
    }
  }
})

test('форма не выходит за расчётные границы и не содержит плохих чисел', () => {
  for (const tool of TOOLS) {
    for (let seed = 1; seed <= 30; seed++) {
      const s = shape(tool, seed % 3, wild(seed, 60))
      const xs = s.pts.filter((_, i) => i % 2 === 0)
      const edge = tool === 'pen' || tool === 'hatch' ? reach(tool, s.size) : 0.02
      for (const [op, ...v] of ops(s) as [string, ...number[]][]) {
        assert.ok(v.every(Number.isFinite), `${tool} ${op} ${v}`)
        if (op === 'Z') continue
        assert.ok(v[0]! >= Math.min(...xs) - edge && v[0]! <= Math.max(...xs) + edge, `${tool} ${op} ${v}`)
      }
    }
  }
})

test('перо заострено с обоих концов, а точка остаётся точкой', () => {
  const pts = Array.from({ length: 101 }, (_, i) => [100 + i * 4, 500]).flat()
  const s: Shape = { id: '1', tool: 'pen', size: 1, color: 0, pts, w: new Array(101).fill(100) }
  const height = (x: number) => Math.max(...ops(s).filter((o) => o[0] !== 'Z' && Math.abs((o[1] as number) - x) < 3).map((o) => Math.abs((o[2] as number) - 500)))
  assert.ok(height(100) < 1.5 && height(500) < 1.5)
  assert.ok(Math.abs(height(300) - 5.5) < 0.01)
  assert.deepEqual(ops({ ...s, pts: [5, 5], w: [100] }).map((o) => o[0]), ['M', 'A'])
})

test('штриховка: линии параллельны, разброс зависит только от id', () => {
  const pts = wild(3, 60)
  const lines = (s: Shape) => {
    const o = ops(s).filter((v) => v[0] !== 'Z') as [string, number, number][]
    return Array.from({ length: o.length / 3 }, (_, i) => o.slice(i * 3, i * 3 + 3))
  }
  const all = lines(shape('hatch', 1, pts))
  assert.ok(all.length > 20)
  const angles = all.map(([a, b, c]) => Math.atan2(c![2] - (a![2] + b![2]) / 2, c![1] - (a![1] + b![1]) / 2))
  assert.ok(Math.max(...angles) - Math.min(...angles) < 1e-9)
  assert.deepEqual(ops(shape('hatch', 1, pts)), ops(shape('hatch', 1, pts)))
  assert.notDeepEqual(ops(shape('hatch', 1, pts)), ops(shape('hatch', 1, pts, 'ffff0000')))
})

test('штриховка из далёких точек остаётся посильной', () => {
  const pts = Array.from({ length: 5000 }, (_, i) => (i % 2 ? [1600, 1000] : [0, 0])).flat()
  const s = shape('hatch', 0, pts)
  assert.ok(ops(s).length / 4 <= 5000 * 25)
  assert.ok(cost(s) <= 5000 * 25)
})
