import { extendCurve, tail } from './curve.ts'
import { WIDTHS, type Tool } from './protocol.ts'
import type { Rect } from './view.ts'

// Форма штриха зависит только от его полей: docs/protocol.md, раздел 3.

/** Что нужно знать о штрихе, чтобы его нарисовать. */
export interface Shape {
  readonly id: string
  readonly tool: Tool
  readonly color: number
  readonly size: number
  readonly pts: readonly number[]
  readonly w: readonly number[]
}

/**
 * Построенная часть штриха. Пока его ведут, готовое не пересчитывается,
 * а результат такой же, как при построении с нуля.
 */
export interface Trace {
  /** Сколько точек учтено. */
  count: number
  /** Дополняет форму новыми точками и возвращает её целиком. */
  update(s: Shape): Path2D
}

/** Место штриха на холсте с учётом толщины. */
export function bounds(s: Shape): Rect {
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  for (let i = 0; i < s.pts.length; i += 2) {
    box.left = Math.min(box.left, s.pts[i]!)
    box.right = Math.max(box.right, s.pts[i]!)
    box.top = Math.min(box.top, s.pts[i + 1]!)
    box.bottom = Math.max(box.bottom, s.pts[i + 1]!)
  }
  const edge = reach(s.tool, s.size)
  return { left: box.left - edge, top: box.top - edge, right: box.right + edge, bottom: box.bottom + edge }
}

export function trace(s: Shape): Trace {
  if (s.tool === 'pen') return new PenTrace()
  return s.tool === 'hatch' ? new HatchTrace() : new LineTrace()
}

/** Готовая форма законченного штриха: заново её не строят. */
export function frozen(s: Shape, path: Path2D): Trace {
  return { count: s.pts.length / 2, update: () => path }
}

/** Маркер и ластик: линия постоянной толщины. */
class LineTrace implements Trace {
  count = 0
  private readonly body = new Path2D()

  update({ pts }: Shape): Path2D {
    this.count = extendCurve(this.body, pts, this.count)
    const end = tail(pts)
    if (!end) return this.body
    // Один контур вместе с хвостом: иначе прозрачный маркер потемнел бы на стыке.
    const whole = new Path2D(this.body)
    whole.lineTo(end[2], end[3])
    return whole
  }
}

/** Наибольшее отклонение ломаной от кривой, единицы холста. */
const FLAT = 0.04
/** По столько отрезков форма откладывается в готовую часть. */
const CHUNK = 32
/** Поля одной точки в samples: x, y, направление, радиус, путь от начала. */
const FIELDS = 6

/** Перо: контур переменной толщины с острыми концами. */
class PenTrace implements Trace {
  count = 0
  private readonly body = new Path2D()
  private readonly samples: number[] = []
  /** Столько отрезков уже в body, кратно CHUNK. */
  private emitted = 0

  update({ pts, w, size }: Shape): Path2D {
    const width = WIDTHS.pen[size]!
    const n = pts.length / 2
    const radius = (i: number) => (width / 2) * ((w[i] ?? 0) / 100)
    for (let i = Math.max(1, this.count); i < n; i++) this.piece(pts, i, radius)
    this.count = n

    const s = this.samples
    const kept = s.length
    const x = pts[n * 2 - 2]!, y = pts[n * 2 - 1]!
    if (kept) {
      const a = kept - FIELDS
      this.sample(x, y, x - s[a]!, y - s[a + 1]!, radius(n - 1))
    }
    const total = kept ? s.at(-1)! : 0
    if (total < width * 0.8) {
      s.length = kept
      const dot = new Path2D()
      circle(dot, pts[0]!, pts[1]!, Math.max(0.8, radius(0) * 0.9))
      return dot
    }
    const full = 16 + width * 2.2
    const sharp = Math.min(full, total / 2)
    const last = s.length / FIELDS - 1
    if (total >= full * 2) {
      // Дальше от конца, чем остриё: форма этих отрезков больше не изменится.
      while (this.emitted + CHUNK < last && s[(this.emitted + CHUNK) * FIELDS + 5]! <= total - full) {
        this.ribbon(this.body, this.emitted, total, sharp, last)
        this.emitted += CHUNK
      }
    }
    const whole = new Path2D(this.body)
    for (let i = this.emitted; i < last; i += CHUNK) this.ribbon(whole, i, total, sharp, last)
    s.length = kept
    return whole
  }

  /** Кусок гладкой кривой до середины между точками i-1 и i. */
  private piece(pts: readonly number[], i: number, radius: (i: number) => number): void {
    const cx = pts[i * 2 - 2]!, cy = pts[i * 2 - 1]!
    const bx = (cx + pts[i * 2]!) / 2, by = (cy + pts[i * 2 + 1]!) / 2
    const to = (radius(i - 1) + radius(i)) / 2
    if (i === 1) {
      this.sample(cx, cy, bx - cx, by - cy, radius(0))
      this.sample(bx, by, bx - cx, by - cy, to)
      return
    }
    const ax = (pts[i * 2 - 4]! + cx) / 2, ay = (pts[i * 2 - 3]! + cy) / 2
    const from = (radius(i - 2) + radius(i - 1)) / 2
    const steps = Math.min(10, Math.max(1, Math.ceil(Math.sqrt(Math.hypot(ax - 2 * cx + bx, ay - 2 * cy + by) / 4 / FLAT))))
    for (let j = 1; j <= steps; j++) {
      const t = j / steps, u = 1 - t
      this.sample(
        u * u * ax + 2 * u * t * cx + t * t * bx, u * u * ay + 2 * u * t * cy + t * t * by,
        u * (cx - ax) + t * (bx - cx), u * (cy - ay) + t * (by - cy), from + (to - from) * t,
      )
    }
  }

  private sample(x: number, y: number, dx: number, dy: number, r: number): void {
    const s = this.samples, a = s.length - FIELDS
    const d = Math.hypot(dx, dy)
    const path = a < 0 ? 0 : Math.hypot(x - s[a]!, y - s[a + 1]!)
    if (a >= 0 && path < 1e-4) return // повтор точки формы не меняет
    const [tx, ty] = d > 1e-6 ? [dx / d, dy / d] : a >= 0 ? [s[a + 2]!, s[a + 3]!] : [1, 0]
    s.push(x, y, tx, ty, r, a < 0 ? 0 : s[a + 5]! + path)
  }

  /** Радиус в точке i с учётом острых концов. */
  private radius(i: number, total: number, sharp: number): number {
    const at = this.samples[i * FIELDS + 5]!
    const part = Math.min(1, at / sharp, Math.max(0, total - at) / sharp)
    return this.samples[i * FIELDS + 4]! * part * (2 - part)
  }

  /** Направления в начале и в конце отрезка i. */
  private ends(i: number, total: number, sharp: number): [number, number, number, number] {
    const s = this.samples, a = i * FIELDS, b = a + FIELDS
    const ux = s[a + 2]!, uy = s[a + 3]!, vx = s[b + 2]!, vy = s[b + 3]!
    const d = s[b + 5]! - s[a + 5]!
    const turn = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy))
    if (turn < 0.35 && turn * Math.max(this.radius(i, total, sharp), this.radius(i + 1, total, sharp)) < d * 0.9) {
      return [ux, uy, vx, vy]
    }
    // Крутой поворот: внутренний край вывернулся бы, поэтому отрезок прямой.
    const x = (s[b]! - s[a]!) / d, y = (s[b + 1]! - s[a + 1]!) / d
    return [x, y, x, y]
  }

  /** Лента из CHUNK отрезков. Обходится всегда в одну сторону, поэтому дыр на пересечениях нет. */
  private ribbon(path: Path2D, from: number, total: number, sharp: number, last: number): void {
    const s = this.samples
    const right: number[] = []
    const close = () => {
      for (let i = right.length - 2; i >= 0; i -= 2) path.lineTo(right[i]!, right[i + 1]!)
      path.closePath()
      right.length = 0
    }
    let before: ReturnType<PenTrace['ends']> | null = null
    // Лента заходит на соседнюю: на общей границе был бы виден шов.
    for (let i = Math.max(0, from - 1); i < Math.min(last, from + CHUNK); i++) {
      const x = s[i * FIELDS]!, y = s[i * FIELDS + 1]!, r = this.radius(i, total, sharp)
      const next = this.ends(i, total, sharp)
      const [ux, uy, vx, vy] = next
      if (before && (Math.abs(before[2] * uy - before[3] * ux) > 0.02 || before[2] * ux + before[3] * uy < 0)) {
        close()
        wedge(path, x, y, r, before[2], before[3], ux, uy)
      }
      if (!right.length) {
        path.moveTo(x + uy * r, y - ux * r)
        right.push(x - uy * r, y + ux * r)
      }
      const bx = s[i * FIELDS + 6]!, by = s[i * FIELDS + 7]!, rb = this.radius(i + 1, total, sharp)
      path.lineTo(bx + vy * rb, by - vx * rb)
      right.push(bx - vy * rb, by + vx * rb)
      before = next
    }
    if (right.length) close()
  }
}

const LAP = 0.2

/** Скругляет внешнюю сторону поворота от направления a к направлению b. */
function wedge(path: Path2D, x: number, y: number, r: number, ax: number, ay: number, bx: number, by: number): void {
  const angle = Math.atan2(ax * by - ay * bx, ax * bx + ay * by)
  if (r < 0.05) return
  // Внешний край в начале дуги; обход в ту же сторону, что и у ленты.
  // Клин немного заходит на обе ленты, чтобы между ними не было шва.
  const start = (angle > 0 ? Math.atan2(-ax, ay) : Math.atan2(bx, -by)) - LAP
  const sweep = Math.abs(angle) + LAP * 2
  const steps = Math.ceil(sweep / 0.4)
  const inner = start + sweep / 2
  path.moveTo(x - Math.cos(inner) * r * 0.7, y - Math.sin(inner) * r * 0.7)
  for (let i = 0; i <= steps; i++) {
    const at = start + (sweep * i) / steps
    path.lineTo(x + Math.cos(at) * r, y + Math.sin(at) * r)
  }
  path.closePath()
}

/** Путь, после которого наклон штриховки известен. */
const AIM = 8
const MAX_TICKS = 24
const SLANT = (72 * Math.PI) / 180
const GAPS = [6, 9, 13]
const THICK = [2.4, 3.4, 5]

/** Штриховка: ряд параллельных линий, каждая сходит на нет. */
class HatchTrace implements Trace {
  count = 0
  private body = new Path2D()
  private angle: number | null = null
  private ticks = 0
  /** Сколько пути осталось до следующей линии. */
  private rest = 0

  update({ id, pts, size }: Shape): Path2D {
    const n = pts.length / 2
    const [x0, y0] = [pts[0]!, pts[1]!]
    for (let i = 1; this.angle === null && i < n; i++) {
      const dx = pts[i * 2]! - x0, dy = pts[i * 2 + 1]! - y0
      if (Math.hypot(dx, dy) >= AIM) this.angle = Math.atan2(dy, dx) + SLANT
    }
    const seed = parseInt(id.slice(0, 8), 16) >>> 0 || 1
    const angle = this.angle ?? SLANT
    // Остриё всегда внизу, куда бы ни вели руку.
    const flip = Math.sin(angle) < 0 ? -1 : 1
    const ux = Math.cos(angle) * flip, uy = Math.sin(angle) * flip
    if (this.angle === null) {
      const one = new Path2D()
      tick(one, x0, y0, ux, uy, size, seed, 0)
      this.count = n
      return one
    }
    const gap = GAPS[size]!
    if (this.ticks === 0) {
      tick(this.body, x0, y0, ux, uy, size, seed, this.ticks++)
      this.rest = gap
      this.count = 1
    }
    for (let i = this.count; i < n; i++) {
      const ax = pts[i * 2 - 2]!, ay = pts[i * 2 - 1]!
      const dx = pts[i * 2]! - ax, dy = pts[i * 2 + 1]! - ay
      const d = Math.hypot(dx, dy)
      const step = Math.max(gap, d / MAX_TICKS)
      let at = this.rest
      for (; at <= d; at += step) tick(this.body, ax + (dx * at) / d, ay + (dy * at) / d, ux, uy, size, seed, this.ticks++)
      this.rest = Math.min(gap, at - d)
    }
    this.count = n
    return this.body
  }
}

function tick(path: Path2D, x: number, y: number, ux: number, uy: number, size: number, seed: number, i: number): void {
  const length = WIDTHS.hatch[size]!
  const half = (length / 2) * (0.84 + 0.3 * random(seed, i * 3))
  const shift = length * 0.09 * (random(seed, i * 3 + 1) - 0.5)
  const thick = (THICK[size]! / 2) * (0.75 + 0.5 * random(seed, i * 3 + 2))
  const cx = x + ux * shift, cy = y + uy * shift
  path.moveTo(cx - ux * half - uy * thick, cy - uy * half + ux * thick)
  path.lineTo(cx - ux * half + uy * thick, cy - uy * half - ux * thick)
  path.lineTo(cx + ux * half, cy + uy * half)
  path.closePath()
}

/** Число от 0 до 1, одинаковое у всех для одной и той же линии. */
export function random(seed: number, i: number): number {
  let h = (seed ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b)
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b)
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32
}

function circle(path: Path2D, x: number, y: number, r: number): void {
  path.moveTo(x + r, y)
  path.arc(x, y, r, 0, Math.PI * 2)
}

/** Насколько штрих выходит за свои точки, с запасом на сглаживание. */
export function reach(tool: Tool, size: number): number {
  return WIDTHS[tool][size]! * (tool === 'hatch' ? 0.65 : 0.5) + 4
}

/** Во сколько точек маркера обходится отрисовка штриха: веса взяты из замера. */
export function cost({ tool, size, pts }: Shape): number {
  if (tool !== 'hatch') return (pts.length / 2) * (tool === 'pen' ? 5 : 1)
  let sum = 0
  for (let i = 2; i < pts.length; i += 2) {
    sum += Math.min(MAX_TICKS, Math.hypot(pts[i]! - pts[i - 2]!, pts[i + 1]! - pts[i - 1]!) / GAPS[size]!)
  }
  return sum
}
