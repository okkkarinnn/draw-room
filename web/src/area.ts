import type { Shape } from './brush.ts'
import { reach } from './brush.ts'
import { HEIGHT, WIDTH } from './protocol.ts'
import type { Rect } from './view.ts'

const CELL = 50
const COLUMNS = WIDTH / CELL
const ROWS = HEIGHT / CELL

/** Клетки холста, которых касались штрихи. Точнее прямоугольника вокруг: длинная диагональ занимает мало. */
export class Area {
  private readonly cells = new Uint8Array(COLUMNS * ROWS)

  add({ tool, size, pts }: Shape): void {
    const edge = reach(tool, size)
    // Кривая у точки не выходит за прямоугольник вокруг неё и двух соседних.
    for (let i = 0; i < pts.length; i += 2) {
      const a = Math.max(0, i - 2), b = Math.min(pts.length - 2, i + 2)
      this.each({
        left: Math.min(pts[a]!, pts[i]!, pts[b]!) - edge,
        top: Math.min(pts[a + 1]!, pts[i + 1]!, pts[b + 1]!) - edge,
        right: Math.max(pts[a]!, pts[i]!, pts[b]!) + edge,
        bottom: Math.max(pts[a + 1]!, pts[i + 1]!, pts[b + 1]!) + edge,
      }, (cell) => {
        this.cells[cell] = 1
        return false
      })
    }
  }

  /** Есть ли занятая клетка ближе margin к прямоугольнику. */
  meets({ left, top, right, bottom }: Rect, margin: number): boolean {
    return this.each({ left: left - margin, top: top - margin, right: right + margin, bottom: bottom + margin }, (cell) => this.cells[cell] === 1)
  }

  /** Занятые клетки, соседние в ряду склеены. */
  rects(): Rect[] {
    const list: Rect[] = []
    for (let row = 0; row < ROWS; row++) {
      for (let from = 0; from < COLUMNS; from++) {
        if (!this.cells[row * COLUMNS + from]) continue
        let to = from + 1
        while (to < COLUMNS && this.cells[row * COLUMNS + to]) to++
        list.push({ left: from * CELL, top: row * CELL, right: to * CELL, bottom: (row + 1) * CELL })
        from = to
      }
    }
    return list
  }

  /** Обходит клетки под прямоугольником, пока visit не вернёт true. */
  private each(box: Rect, visit: (cell: number) => boolean): boolean {
    const right = Math.min(COLUMNS - 1, Math.floor(box.right / CELL))
    const bottom = Math.min(ROWS - 1, Math.floor(box.bottom / CELL))
    for (let row = Math.max(0, Math.floor(box.top / CELL)); row <= bottom; row++) {
      for (let column = Math.max(0, Math.floor(box.left / CELL)); column <= right; column++) {
        if (visit(row * COLUMNS + column)) return true
      }
    }
    return false
  }
}
