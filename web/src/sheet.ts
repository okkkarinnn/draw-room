import type { Rect } from './view.ts'

// Листы из docs/protocol.md, раздел 3. Менять вместе с internal/server.

export type Sheet = 'clean' | 'three' | 'four' | 'manga'

const INK = '#14213D'
const LINE = 5

const block = (x: number, y: number, w: number, h: number) => [x, y, x + w, y, x + w, y + h, x, y + h]

/** Вершины кадров подряд: x1, y1, x2, y2… Все кадры выпуклые, обход по часовой стрелке. */
export const FRAMES: Record<Sheet, readonly (readonly number[])[]> = {
  clean: [],
  three: [block(38, 38, 492, 924), block(554, 38, 492, 924), block(1070, 38, 492, 924)],
  four: [block(38, 38, 750, 450), block(812, 38, 750, 450), block(38, 512, 750, 450), block(812, 512, 750, 450)],
  manga: [
    [38, 38, 988, 38, 868, 386.4, 38, 430],
    [1013, 38, 1562, 38, 1562, 350, 893, 385.1],
    [38, 454, 520, 428.7, 620, 962, 38, 962],
    [545, 427.4, 1120, 397.2, 1010, 962, 645, 962],
    [1145, 395.9, 1562, 374, 1562, 962, 1035, 962],
  ],
}

function inside(frame: readonly number[], x: number, y: number): boolean {
  for (let i = 0; i < frame.length; i += 2) {
    const ax = frame[i]!, ay = frame[i + 1]!
    const bx = frame[(i + 2) % frame.length]!, by = frame[(i + 3) % frame.length]!
    if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) < 0) return false
  }
  return true
}

/** Номер кадра под точкой; 0 — между кадрами. */
export function frameAt(sheet: Sheet, x: number, y: number): number {
  return FRAMES[sheet].findIndex((f) => inside(f, x, y)) + 1
}

/** Прямоугольник вокруг кадра. */
export function frameBox(sheet: Sheet, frame: number): Rect {
  const f = FRAMES[sheet][frame - 1]!
  const xs = f.filter((_, i) => i % 2 === 0), ys = f.filter((_, i) => i % 2 === 1)
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
}

const paths = new Map<readonly number[], Path2D>()
function outline(f: readonly number[]): Path2D {
  let path = paths.get(f)
  if (!path) {
    path = new Path2D()
    for (let i = 0; i < f.length; i += 2) path.lineTo(f[i]!, f[i + 1]!)
    path.closePath()
    paths.set(f, path)
  }
  return path
}

/**
 * Чем обрезать штрих, который занимает место box. null — обрезать нечего.
 * Решение зависит только от данных штриха: обрезка меняет сглаживание
 * краёв, и у всех оно должно быть одинаковым.
 */
export function clipOf(sheet: Sheet, frame: number, box: Rect): Path2D | null {
  const f = FRAMES[sheet][frame - 1]
  if (!f) return null
  const whole = inside(f, box.left, box.top) && inside(f, box.right, box.top) &&
    inside(f, box.right, box.bottom) && inside(f, box.left, box.bottom)
  return whole ? null : outline(f)
}

/** Линии кадров. Лежат поверх штрихов, поэтому стереть их нельзя. */
export function drawFrames(ctx: CanvasRenderingContext2D, sheet: Sheet): void {
  ctx.strokeStyle = INK
  ctx.lineWidth = LINE
  ctx.lineJoin = 'miter'
  for (const f of FRAMES[sheet]) ctx.stroke(outline(f))
}
