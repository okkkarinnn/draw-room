import { HEIGHT, WIDTH } from './protocol.ts'

export const MAX_SCALE = 4
/** Поле вокруг холста, когда он виден целиком. */
const PAD = 12

export type Point = [number, number]

export interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface Placement {
  scale: number
  x: number
  y: number
}

/**
 * Где на экране лежит холст. Известно только этому участнику: по сети
 * уходят координаты холста. Все размеры в CSS-пикселях от угла сцены.
 */
export class View {
  width = 1
  height = 1
  /** 1 — холст виден целиком. */
  scale = 1
  x = 0
  y = 0

  /** CSS-пикселей в единице холста. */
  get k(): number {
    const fit = Math.min((this.width - PAD * 2) / WIDTH, (this.height - PAD * 2) / HEIGHT)
    return Math.max(fit, 0.01) * this.scale
  }

  /** Меняет размер сцены, например при повороте телефона. Центр остаётся на месте. */
  resize(width: number, height: number): void {
    const [cx, cy] = this.toBoard([this.width / 2, this.height / 2])
    this.width = width
    this.height = height
    this.x = width / 2 - cx * this.k
    this.y = height / 2 - cy * this.k
    this.clamp()
  }

  /** Масштабирует так, чтобы точка холста под at осталась под ней. */
  zoom(at: Point, factor: number): void {
    const [bx, by] = this.toBoard(at)
    this.scale = Math.min(MAX_SCALE, Math.max(1, this.scale * factor))
    if (this.scale < 1.01) this.scale = 1
    this.x = at[0] - bx * this.k
    this.y = at[1] - by * this.k
    this.clamp()
  }

  pan(dx: number, dy: number): void {
    this.x += dx
    this.y += dy
    this.clamp()
  }

  reset(): void {
    this.scale = 1
    this.clamp()
  }

  /** Положение, в котором место box занимает весь экран. */
  around(box: Rect): Placement {
    const now = { scale: this.scale, x: this.x, y: this.y }
    const fit = Math.min((this.width - PAD * 2) / (box.right - box.left), (this.height - PAD * 2) / (box.bottom - box.top))
    this.scale = Math.min(MAX_SCALE, Math.max(1, (fit / this.k) * this.scale))
    this.x = this.width / 2 - ((box.left + box.right) / 2) * this.k
    this.y = this.height / 2 - ((box.top + box.bottom) / 2) * this.k
    this.clamp()
    const target = { scale: this.scale, x: this.x, y: this.y }
    this.set(now)
    return target
  }

  set({ scale, x, y }: Placement): void {
    this.scale = scale
    this.x = x
    this.y = y
    this.clamp()
  }

  toBoard([sx, sy]: Point): Point {
    return [(sx - this.x) / this.k, (sy - this.y) / this.k]
  }

  toScreen([bx, by]: Point): Point {
    return [this.x + bx * this.k, this.y + by * this.k]
  }

  /** Видимая часть холста. */
  visible(): Rect {
    return {
      left: Math.max(0, this.x),
      top: Math.max(0, this.y),
      right: Math.min(this.width, this.x + WIDTH * this.k),
      bottom: Math.min(this.height, this.y + HEIGHT * this.k),
    }
  }

  /** Холст меньше сцены стоит по центру, больше — не отрывается от краёв. */
  private clamp(): void {
    const side = (at: number, size: number, stage: number) =>
      size <= stage - PAD * 2 + 0.001 ? (stage - size) / 2 : Math.min(PAD, Math.max(stage - PAD - size, at))
    this.x = side(this.x, WIDTH * this.k, this.width)
    this.y = side(this.y, HEIGHT * this.k, this.height)
  }
}
