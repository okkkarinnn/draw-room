/** Часть Path2D, которая нужна кривой. */
export interface PathSink {
  moveTo(x: number, y: number): void
  lineTo(x: number, y: number): void
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void
}

/**
 * Дописывает в path гладкую кривую по точкам, начиная с точки from.
 * Кривая идёт через середины отрезков, а сами точки служат управляющими:
 * соседние куски имеют общую касательную, поэтому углов на стыках нет.
 * Кусок зависит только от трёх соседних точек, и дописывание новых точек
 * не меняет уже построенное.
 *
 * Возвращает, сколько точек учтено. Хвост от последней середины
 * до последней точки рисуется отдельно, см. tail.
 */
export function extendCurve(path: PathSink, pts: readonly number[], from: number): number {
  const count = pts.length / 2
  for (let i = from; i < count; i++) {
    const x = pts[i * 2]!, y = pts[i * 2 + 1]!
    if (i === 0) {
      // Отрезок нулевой длины canvas не рисует, а точка должна быть видна.
      path.moveTo(x - 0.01, y)
      path.lineTo(x, y)
      continue
    }
    const px = pts[i * 2 - 2]!, py = pts[i * 2 - 1]!
    const mx = (px + x) / 2, my = (py + y) / 2
    if (i === 1) path.lineTo(mx, my)
    else path.quadraticCurveTo(px, py, mx, my)
  }
  return count
}

/** Отрезок от конца построенной кривой до последней точки. */
export function tail(pts: readonly number[]): [number, number, number, number] | null {
  const n = pts.length
  if (n < 4) return null
  const x = pts[n - 2]!, y = pts[n - 1]!
  return [(pts[n - 4]! + x) / 2, (pts[n - 3]! + y) / 2, x, y]
}
