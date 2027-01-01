import { random } from './brush.ts'
import { layout, LEADING, LETTERS, tailReach, type Layout } from './bubble.ts'
import type { BubbleData, BubbleKind } from './protocol.ts'
import type { Point } from './view.ts'

// Рисование баблов: общее для экрана, PNG и кнопок. Координаты холста.

const INK = '#14213D'
const LINE = 5
/** Степень овала: чуть прямоугольнее эллипса, так текст стоит свободнее. */
const POWER = 2.4
const STEPS = 160

export const weight = (kind: BubbleKind): number => (kind === 'shout' ? 800 : 600)
export const font = (kind: BubbleKind, size: number): string => `${weight(kind)} ${size}px 'Golos Text', system-ui, sans-serif`

/** Загружает буквы, которые нужны баблам, до того как мерить текст. */
export async function loadLetters(): Promise<void> {
  const sample = 'Aa Жж Әә' // по одной из каждого файла шрифта
  await Promise.all([600, 800].map((w) => document.fonts.load(`${w} 100px 'Golos Text'`, sample)))
  layouts.clear()
  widths.clear()
}

let ruler: CanvasRenderingContext2D | undefined
const widths = new Map<string, number>()
/** Меряет всегда крупно: тогда переносы не зависят от масштаба и экрана. */
export function measure(kind: BubbleKind): (text: string) => number {
  ruler ??= document.createElement('canvas').getContext('2d')!
  const bold = weight(kind)
  return (text) => {
    const key = bold + text
    let width = widths.get(key)
    if (width === undefined) {
      if (widths.size > 20_000) widths.clear()
      ruler!.font = font(kind, 100)
      width = ruler!.measureText(text).width / 100
      widths.set(key, width)
    }
    return width
  }
}

const layouts = new Map<string, Layout>()
export function layoutOf(b: BubbleData): Layout {
  const key = `${b.kind}|${b.box}|${b.fixed ? 1 : 0}|${b.text}`
  let ready = layouts.get(key)
  if (!ready) {
    if (layouts.size > 500) layouts.clear()
    layouts.set(key, (ready = layout(b, measure(b.kind))))
  }
  return ready
}

/** Точка овала в направлении t. */
function rim(t: number, a: number, b: number): Point {
  const c = Math.cos(t), s = Math.sin(t)
  const r = (Math.abs(c) ** POWER + Math.abs(s) ** POWER) ** (-1 / POWER)
  return [c * r * a, s * r * b]
}

function speech(w: number, h: number, tail: Point): Path2D {
  const a = w / 2, b = h / 2, path = new Path2D()
  const shown = tailReach(tail, [w, h]) > 1.05
  const at = shown ? Math.atan2(tail[1] / b, tail[0] / a) : 0
  // Основание хвостика одинаковой ширины с любой стороны овала.
  const wide = Math.max(12, Math.min(46, Math.min(w, h) * 0.3))
  let gap = 0
  if (shown) {
    for (gap = 0.02; gap < 0.7; gap += 0.02) {
      const p = rim(at - gap, a, b), q = rim(at + gap, a, b)
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) >= wide) break
    }
  }
  for (let i = 0; i <= STEPS; i++) {
    path.lineTo(...rim(at + gap + ((Math.PI * 2 - gap * 2) * i) / STEPS, a, b))
  }
  if (shown) {
    // Хвостик слегка изогнут, как в тушевом рисунке.
    const p = rim(at - gap, a, b), q = rim(at + gap, a, b)
    const [x, y] = tail
    const bend = 0.12 * Math.sign(x || 1)
    const curve = ([px, py]: Point): Point => {
      const mx = (px + x) / 2, my = (py + y) / 2
      return [mx - (y - py) * bend * 0.6 - x * 0.04, my + (x - px) * bend * 0.6 - y * 0.04]
    }
    path.quadraticCurveTo(...curve(p), x, y)
    path.quadraticCurveTo(...curve(q), ...q)
  }
  path.closePath()
  return path
}

/** Облако: полукруги вдоль овала и цепочка кружков вместо хвостика. */
function thought(w: number, h: number, tail: Point, seed: number): Path2D {
  const a = w / 2, b = h / 2, path = new Path2D()
  const around = Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)))
  const n = Math.max(8, Math.min(18, Math.round(around / Math.max(46, Math.min(w, h) * 0.34))))
  const lobe = around / n / 2
  const ia = a - lobe * 0.72, ib = b - lobe * 0.72
  // Точки через равное расстояние по краю, а не по углу: иначе у длинного облака разные шишки.
  const edge: Point[] = [], length: number[] = [0]
  for (let i = 0; i <= 200; i++) {
    const t = (i / 200) * Math.PI * 2
    edge.push([Math.cos(t) * ia, Math.sin(t) * ib])
    if (i) length.push(length[i - 1]! + Math.hypot(edge[i]![0] - edge[i - 1]![0], edge[i]![1] - edge[i - 1]![1]))
  }
  const total = length.at(-1)!
  const spots: Point[] = []
  for (let i = 0; i < n; i++) {
    const want = (total * (i + 0.24 * (random(seed, i) - 0.5))) / n
    spots.push(edge[Math.max(0, length.findIndex((l) => l >= want))]!)
  }
  spots.forEach(([x, y], i) => {
    const [nx, ny] = spots[(i + 1) % n]!
    const r = Math.hypot(nx - x, ny - y) / 2
    const from = Math.atan2(y - ny, x - nx)
    path.arc((x + nx) / 2, (y + ny) / 2, r, from, from + Math.PI)
  })
  path.closePath()
  if (tailReach(tail, [w, h]) > 1.1) {
    const d = Math.hypot(...tail)
    const start = d / tailReach(tail, [w, h])
    const big = Math.max(3, Math.min(16, Math.min(w, h) * 0.1, (d - start) * 0.3))
    for (const [part, size] of [[0.24, 1], [0.66, 0.66], [0.96, 0.4]] as const) {
      const far = start + (d - start) * part
      const x = (tail[0] / d) * far, y = (tail[1] / d) * far, r = big * size
      path.moveTo(x + r, y)
      path.arc(x, y, r, 0, Math.PI * 2)
    }
  }
  return path
}

/** Крик: рваная звезда, ближайший к хвостику луч тянется до его конца. */
function shout(w: number, h: number, tail: Point, seed: number): Path2D {
  const a = w / 2, b = h / 2, path = new Path2D()
  const n = Math.max(11, Math.min(20, Math.round((w + h) / 38)))
  const shown = tailReach(tail, [w, h]) > 1.05
  const start = shown ? Math.atan2(tail[1] / b, tail[0] / a) : 0
  for (let i = 0; i < n; i++) {
    const step = (Math.PI * 2) / n
    const t = start + step * (i + (i ? 0.3 * (random(seed, i * 3) - 0.5) : 0))
    const out = 0.9 + 0.1 * random(seed, i * 3 + 1)
    if (i === 0 && shown) path.lineTo(...tail)
    else path.lineTo(Math.cos(t) * a * out, Math.sin(t) * b * out)
    const u = start + step * (i + 0.5), deep = 0.7 + 0.07 * random(seed, i * 3 + 2)
    path.lineTo(Math.cos(u) * a * deep, Math.sin(u) * b * deep)
  }
  path.closePath()
  return path
}

const shapes = new Map<string, Path2D>()
function shapeOf({ id, kind, box: [w, h], tail }: BubbleData): Path2D {
  const key = `${id}|${kind}|${w},${h}|${tail}`
  let path = shapes.get(key)
  if (!path) {
    if (shapes.size > 500) shapes.clear()
    const seed = parseInt(id.slice(0, 8), 16) >>> 0 || 1
    path = kind === 'speech' ? speech(w, h, tail) : kind === 'thought' ? thought(w, h, tail, seed) : shout(w, h, tail, seed)
    shapes.set(key, path)
  }
  return path
}

/**
 * silent — без текста: его в это время показывает поле ввода.
 * letters — сколько букв уже напечатано в повторе, остальные ещё не видны.
 */
export function drawBubble(ctx: CanvasRenderingContext2D, b: BubbleData, silent = false, letters = Infinity): void {
  ctx.save()
  ctx.translate(...b.at)
  const shape = shapeOf(b)
  ctx.fillStyle = '#FFFFFF'
  ctx.strokeStyle = INK
  ctx.lineWidth = LINE
  ctx.lineJoin = b.kind === 'shout' ? 'miter' : 'round'
  ctx.miterLimit = 6
  ctx.fill(shape)
  ctx.stroke(shape)
  if (!silent && b.text) {
    const { lines, size } = layoutOf(b)
    ctx.fillStyle = INK
    ctx.font = font(b.kind, LETTERS)
    ctx.textRendering = 'geometricPrecision'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    ctx.scale(size / LETTERS, size / LETTERS)
    const step = LEADING * LETTERS
    lines.forEach((line, i) => {
      const y = (i - (lines.length - 1) / 2) * step + LETTERS * 0.35
      const chars = letters === Infinity ? [] : [...line]
      if (letters >= chars.length) ctx.fillText(line, 0, y)
      else if (letters > 0) {
        // Начало строки сразу стоит на своём месте, а не сползает влево.
        ctx.textAlign = 'left'
        ctx.fillText(chars.slice(0, letters).join(''), (-measure(b.kind)(line) * LETTERS) / 2, y)
        ctx.textAlign = 'center'
      }
      letters -= chars.length
    })
  }
  ctx.restore()
}
