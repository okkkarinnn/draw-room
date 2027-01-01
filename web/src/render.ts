import { Area } from './area.ts'
import type { Board, Stroke } from './board.ts'
import { bounds, cost, frozen, trace, type Trace } from './brush.ts'
import { paint } from './paint.ts'
import { HEIGHT, PAPER, WIDTH } from './protocol.ts'
import { clipOf } from './sheet.ts'
import type { Rect, View } from './view.ts'

/** Больше двух физических пикселей на точку глаз не различает, а память растёт. */
const MAX_DPR = 2
/** Сколько точек готовых штрихов рисуем за кадр, чтобы экран не замирал. */
const FRAME_POINTS = 10_000
const LIGHT_STROKES = 200
/** Для стольких точек пера храним готовые контуры: строить их дольше, чем закрашивать. */
const KEPT_POINTS = 250_000
/** Через столько штрихов сохраняем копию нижнего слоя. */
const MARK_EVERY = 250
/** Жест закончился, если вид не меняется столько времени. */
const SETTLE_MS = 120

interface Placement {
  k: number
  x: number
  y: number
}

/** Копия нижнего слоя, на которой только первые count штрихов. */
interface Mark {
  count: number
  canvas: HTMLCanvasElement
  /** На копии ещё виден отменённый штрих. */
  dirty: boolean
}

/** Перерисовка по частям в запасном слое. */
interface Job {
  ctx: CanvasRenderingContext2D
  at: Placement
  next: number
  /** Перерисовать только эти клетки холста; null — весь слой. */
  area: Area | null
}

/**
 * Два слоя во всю сцену. Нижний хранит готовые штрихи, каждый рисуется на нём
 * один раз. Верхний очищается каждый кадр, на нём только то, что рисуют сейчас.
 *
 * Готовый штрих уходит вниз, когда закончены все штрихи с меньшими n.
 * Так порядок наложения верен, и нижний слой не приходится перестраивать.
 *
 * При отмене перерисовываются только клетки под отменённым штрихом, и не с
 * начала, а с последней копии слоя, на которой его ещё не было. При смене
 * масштаба нижний слой нужен весь: небольшой рисунок чертится заново каждый
 * кадр, а большой растягивается как картинка, пока новый готовится по частям.
 */
export class Renderer {
  private readonly base: CanvasRenderingContext2D
  private readonly live: CanvasRenderingContext2D
  private readonly board: Board
  private readonly view: View
  private readonly traced = new WeakMap<Stroke, Trace>()
  private outlines = new WeakMap<Stroke, Trace>()
  private readonly boxes = new WeakMap<Stroke, Rect>()
  private readonly costs = new WeakMap<Stroke, number>()
  /** Точек в сохранённых контурах пера. */
  private kept = 0
  /** Столько первых штрихов уже на нижнем слое. */
  private baked = 0
  /** Нижний слой показывает прежний список, новый готовит job. */
  private stale = false
  private job: Job | null = null
  /** Не больше двух копий: для отмены недавних штрихов. По возрастанию count. */
  private marks: Mark[] = []
  private epoch = 0
  private dpr = 1
  private drawn: Placement = { k: 0, x: 0, y: 0 }
  private scheduled = false
  private settle = 0

  constructor(base: HTMLCanvasElement, live: HTMLCanvasElement, board: Board, view: View) {
    this.base = base.getContext('2d')!
    this.live = live.getContext('2d')!
    this.board = board
    this.view = view
  }

  /** Подгоняет слои под размер сцены из view. */
  resize(): void {
    this.dpr = Math.min(devicePixelRatio, MAX_DPR)
    for (const { canvas } of [this.base, this.live]) {
      canvas.width = Math.max(1, Math.round(this.view.width * this.dpr))
      canvas.height = Math.max(1, Math.round(this.view.height * this.dpr))
    }
    this.restart()
    this.frame() // смена размера стирает холст, ждать кадра нельзя
  }

  invalidate(): void {
    if (this.scheduled) return
    this.scheduled = true
    requestAnimationFrame(() => {
      this.scheduled = false
      this.frame()
    })
  }

  /** Форма законченного штриха, если она сохранена. Нужна повтору, чтобы не строить её второй раз. */
  shape(s: Stroke): Trace | undefined {
    return s.done ? this.outlines.get(s) : undefined
  }

  private frame(): void {
    const { strokes, pending } = this.board
    const light = strokes.length <= LIGHT_STROKES && strokes.reduce((sum, s) => sum + this.cost(s), 0) <= FRAME_POINTS
    for (const { stroke, index } of this.board.removed.splice(0)) this.erase(stroke, index)
    if (this.epoch !== this.board.epoch) {
      this.epoch = this.board.epoch
      this.outlines = new WeakMap()
      this.kept = 0
      if (light || this.baked === 0) this.restart()
      else this.prepare(true)
    }
    if (!same(this.view, this.drawn)) {
      if (light) this.restart()
      else this.stretch()
    }

    let behind = false
    const full = this.job && !this.job.area ? this.job : null
    if (full) {
      full.next = this.bake(full.ctx, full.next, strokes.length, this.within(full.at))
      behind = strokes[full.next]?.done ?? false
      if (!behind) this.swap(full)
    }
    if (!this.stale) {
      // Пока место отменённого штриха не готово, копию снимать нельзя.
      const next = this.job ? Infinity : (this.marks.at(-1)?.count ?? 0) + MARK_EVERY
      this.baked = this.bake(this.base, this.baked, Math.min(strokes.length, Math.max(next, this.baked)), this.within(this.drawn))
      if (this.baked >= next) this.mark()
      behind ||= strokes[this.baked]?.done ?? false
    }
    const patch = this.job?.area ? this.job : null
    if (patch) {
      const area = patch.area!, margin = 2 / (this.drawn.k * this.dpr)
      const mark = this.marks.find((m) => m.dirty)
      const to = mark ? mark.count : this.baked
      patch.next = this.bake(patch.ctx, patch.next, to, (box) => area.meets(box, margin))
      if (patch.next >= to) {
        this.mend(patch, mark ? mark.canvas.getContext('2d')! : this.base)
        if (mark) mark.dirty = false
        else this.cancel()
      }
    }

    place(this.live, this.drawn, this.dpr)
    // Пока слой догоняет список, готовые штрихи появятся на нём сами.
    const fresh = strokes.slice(this.stale ? 0 : this.baked).filter((s) => !behind || !s.done)
    fresh.push(...pending)
    if (fresh.some((s) => s.tool === 'marker')) this.under()
    for (const s of fresh) this.traced.set(s, paint(this.live, s, this.traced.get(s), this.clip(s)))
    if (behind || this.job) this.invalidate()
  }

  /** Маркер умножает цвета, поэтому под ним на верхнем слое нужна копия нижнего. */
  private under(): void {
    this.live.save()
    this.live.setTransform(1, 0, 0, 1, 0, 0)
    this.live.drawImage(this.base.canvas, 0, 0)
    this.live.restore()
  }

  /** Попадает ли место в видимую часть холста с запасом до краёв сцены. */
  private within(at: Placement): (box: Rect) => boolean {
    const seen = {
      left: -at.x / at.k,
      top: -at.y / at.k,
      right: (this.view.width - at.x) / at.k,
      bottom: (this.view.height - at.y) / at.k,
    }
    return (box) => meets(box, seen)
  }

  /** Рисует готовые штрихи подряд от from до to, но не больше, чем успеет за кадр. */
  private bake(ctx: CanvasRenderingContext2D, from: number, to: number, needed: (box: Rect) => boolean): number {
    const { strokes } = this.board
    let i = from
    for (let points = 0; i < to && strokes[i]?.done && points < FRAME_POINTS; i++) {
      const s = strokes[i]!
      if (!needed(this.box(s))) continue
      points += this.cost(s) * (this.outlines.has(s) ? 0.5 : 1)
      paint(ctx, s, this.outline(s) ?? this.traced.get(s), this.clip(s))
      if (ctx === this.base) this.traced.delete(s)
    }
    return i
  }

  /** Сохранённый контур пера. В первый раз строит его и запоминает, пока есть место. */
  private outline(s: Stroke): Trace | undefined {
    if (s.tool !== 'pen') return undefined
    let ready = this.outlines.get(s)
    if (!ready && this.kept < KEPT_POINTS) {
      this.kept += s.pts.length / 2
      ready = frozen(s, (this.traced.get(s) ?? trace(s)).update(s))
      this.outlines.set(s, ready)
    }
    return ready
  }

  /** Начинает нижний слой с чистой бумаги. */
  private restart(): void {
    this.cancel()
    this.forget()
    this.stale = false
    this.baked = 0
    this.drawn = { k: this.view.k, x: this.view.x, y: this.view.y }
    this.base.canvas.style.transform = this.live.canvas.style.transform = ''
    place(this.base, this.drawn, this.dpr)
    paper(this.base)
  }

  /** Сохраняет копию нижнего слоя. Самая старая копия отдаёт свой canvas. */
  private mark(): void {
    const canvas = this.marks.length > 1 ? this.marks.shift()!.canvas : document.createElement('canvas')
    canvas.width = this.base.canvas.width // заодно очищает
    canvas.height = this.base.canvas.height
    canvas.getContext('2d')!.drawImage(this.base.canvas, 0, 0)
    this.marks.push({ count: this.baked, canvas, dirty: false })
  }

  private forget(): void {
    for (const m of this.marks) m.canvas.width = 0
    this.marks = []
  }

  private cancel(): void {
    clearTimeout(this.settle)
    if (this.job) this.job.ctx.canvas.width = 0 // сразу отдаёт память
    this.job = null
  }

  /** Готовит новый нижний слой, не трогая показанный. */
  private prepare(stale: boolean): void {
    this.cancel()
    this.forget()
    this.stale ||= stale
    const at = { k: this.view.k, x: this.view.x, y: this.view.y }
    this.job = { ctx: this.spare(at), at, next: 0, area: null }
    this.invalidate()
  }

  private swap(job: Job): void {
    this.drawn = job.at
    this.baked = job.next
    this.stale = false
    place(this.base, job.at, this.dpr, job.ctx.canvas)
    this.base.canvas.style.transform = this.live.canvas.style.transform = ''
    this.cancel()
  }

  /** Показывает уже нарисованное в новом положении, пока идёт жест. */
  private stretch(): void {
    const s = this.view.k / this.drawn.k
    const x = this.view.x - this.drawn.x * s
    const y = this.view.y - this.drawn.y * s
    this.base.canvas.style.transform = this.live.canvas.style.transform = `translate(${x}px,${y}px) scale(${s})`
    if (this.job && !this.job.area) {
      if (same(this.view, this.job.at)) return
      this.cancel()
    }
    clearTimeout(this.settle)
    this.settle = setTimeout(() => this.prepare(false), SETTLE_MS)
  }

  /**
   * Убирает штрих с нижнего слоя: перерисовывает только занятые им клетки.
   * Если под ним много штрихов, работа растянется на несколько кадров.
   */
  private erase(s: Stroke, index: number): void {
    if (this.outlines.delete(s)) this.kept -= s.pts.length / 2
    const shown = index < this.baked
    if (shown) this.baked--
    if (this.job && !this.job.area) {
      if (index < this.job.next) this.prepare(false) // уже попал в новый слой
      return
    }
    if (!shown || this.stale) return
    const area = this.job?.area ?? new Area()
    area.add(s)
    let from: Mark | undefined
    for (const m of this.marks) {
      if (m.count > index) {
        m.count--
        m.dirty = true
      } else if (!m.dirty) from = m
    }
    if (this.job) this.job.ctx.canvas.width = 0
    this.job = { ctx: this.spare(this.drawn, from?.canvas), at: this.drawn, next: from?.count ?? 0, area }
  }

  /**
   * Переносит перерисованные клетки готовыми пикселями: под обрезкой
   * браузер сглаживает края линий иначе, и остался бы их след.
   */
  private mend({ ctx, area }: Job, to: CanvasRenderingContext2D): void {
    const { k, x, y } = this.drawn
    const { width: w, height: h } = this.base.canvas
    to.save()
    to.setTransform(1, 0, 0, 1, 0, 0)
    for (const r of area!.rects()) {
      const left = Math.max(0, Math.floor((x + r.left * k) * this.dpr))
      const top = Math.max(0, Math.floor((y + r.top * k) * this.dpr))
      const width = Math.min(w, Math.ceil((x + r.right * k) * this.dpr)) - left
      const height = Math.min(h, Math.ceil((y + r.bottom * k) * this.dpr)) - top
      if (width > 0 && height > 0) to.drawImage(ctx.canvas, left, top, width, height, left, top, width, height)
    }
    to.restore()
  }

  /** Лист того же размера, что и нижний слой: чистый или копия image. */
  private spare(at: Placement, image?: HTMLCanvasElement): CanvasRenderingContext2D {
    const canvas = document.createElement('canvas')
    canvas.width = this.base.canvas.width
    canvas.height = this.base.canvas.height
    const ctx = canvas.getContext('2d')!
    place(ctx, at, this.dpr, image)
    if (!image) paper(ctx)
    return ctx
  }

  private cost(s: Stroke): number {
    let sum = this.costs.get(s)
    if (sum === undefined) {
      sum = cost(s)
      if (s.done) this.costs.set(s, sum)
    }
    return sum
  }

  private clip(s: Stroke): Path2D | null {
    return s.frame ? clipOf(this.board.sheet, s.frame, this.box(s)) : null
  }

  /** Место законченного штриха на холсте с учётом толщины. */
  private box(s: Stroke): Rect {
    let box = this.boxes.get(s)
    if (!box) {
      box = bounds(s)
      if (s.done) this.boxes.set(s, box)
    }
    return box
  }
}

function same(a: Placement, b: Placement): boolean {
  return a.k === b.k && a.x === b.x && a.y === b.y
}

function meets(a: Rect, b: Rect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
}

function paper(ctx: CanvasRenderingContext2D): void {
  ctx.fillStyle = PAPER
  ctx.fillRect(-9, -9, WIDTH + 18, HEIGHT + 18) // лишнее отрезано в place
}

/** Очищает слой, ставит координаты холста и ограничивает рисование бумагой. */
function place(ctx: CanvasRenderingContext2D, at: Placement, dpr: number, image?: HTMLCanvasElement): void {
  ctx.restore() // снимает прежнее ограничение; первый раз ничего не делает
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  if (image) ctx.drawImage(image, 0, 0)
  ctx.save()
  const x = at.x * dpr, y = at.y * dpr, k = at.k * dpr
  const left = Math.round(x), top = Math.round(y)
  ctx.beginPath()
  ctx.rect(left, top, Math.round(x + WIDTH * k) - left, Math.round(y + HEIGHT * k) - top)
  ctx.clip()
  ctx.setTransform(k, 0, 0, k, x, y)
}
