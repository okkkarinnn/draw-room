import type { Drag } from './balloons.ts'
import type { Full } from './board.ts'
import { HEIGHT, MAX_STROKE_POINTS, WIDTH, type Tool } from './protocol.ts'
import type { Queue, StrokeOp } from './queue.ts'
import { FRAMES, frameAt } from './sheet.ts'
import type { Point, View } from './view.ts'

/** Точки ближе этого расстояния (CSS-пиксели) не добавляют формы, только объём. */
const MIN_STEP = 1.5
/** Пока идёт это время, второй палец превращает начатый штрих в жест. */
const HOLD_MS = 250
/** Палец, который почти не сдвинулся, тоже ещё не рисует. */
const HOLD_MOVE = 10
/** Столько ждём второго касания и так близко к первому. */
const DOUBLE_MS = 300
const DOUBLE_NEAR = 28

/** Толщина пера при медленном и быстром движении. */
const SLOW = 0.95
const FAST = 0.28

export interface PenOptions {
  tool: Tool
  color: number
  size: number
  /** «За рамку»: новые штрихи не обрезаются кадром. */
  free: boolean
}

interface Host {
  queue: Queue
  view: View
  options: PenOptions
  /** Можно ли сейчас рисовать. */
  ready(): boolean
  /** Свой штрих изменился. urgent — начат или закончен, ждать пачки не нужно. */
  changed(urgent: boolean): void
  /** Холст сдвинут или изменён масштаб. */
  viewed(): void
  /** Указатель над холстом без рисования; null — ушёл. */
  hover(at: Point | null): void
  full(reason: Full): void
  /** Нажатие попало в бабл или ставит новый. null — рисуем. */
  grab(at: Point, touch: boolean): Drag | null
  /** Снимает выбор с бабла. true — он был. */
  release(): boolean
  /** Двойное касание. false — приближать нечего. */
  double(at: Point): boolean
}

/**
 * Указатели над сценой. Мышь, перо и один палец рисуют, два пальца двигают
 * и масштабируют. Отправкой занимается Queue.
 */
export class Pen {
  private readonly el: HTMLElement
  private readonly host: Host

  // Рисование
  private op: StrokeOp | null = null
  private pointer = -1
  private byTouch = false
  private last: Point = [0, 0]
  private from: Point = [0, 0] // начало штриха на сцене
  private travelled = 0
  private startedAt = 0
  private width = 0 // толщина пера сейчас, 0–1
  private lastAt = 0
  private hold = 0
  private frame = 0
  /** Касание только сняло выбор с бабла: точки от него не нужно. */
  private quiet = false
  /** Точка от первого касания: второе рядом с ней приблизит кадр. */
  private first: { op: StrokeOp; at: Point } | null = null
  private wait = 0
  private drag: Drag | null = null

  // Жесты
  private readonly touches = new Map<number, Point>()
  /** Жест был: оставшийся палец не рисует, пока не подняты все. */
  private gesture = false
  private space = false
  private dragging = -1
  private dragged: Point = [0, 0]

  constructor(el: HTMLElement, host: Host) {
    this.el = el
    this.host = host
    el.addEventListener('pointerdown', (e) => this.down(e))
    el.addEventListener('pointermove', (e) => this.move(e))
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      el.addEventListener(name, (e) => this.up(e))
    }
    el.addEventListener('pointerleave', () => this.host.hover(null))
    el.addEventListener('contextmenu', (e) => e.preventDefault())
    el.addEventListener('wheel', (e) => this.wheel(e), { passive: false })
    addEventListener('keydown', (e) => this.key(e, true))
    addEventListener('keyup', (e) => this.key(e, false))
    addEventListener('blur', () => this.setSpace(false))
  }

  /** Заканчивает штрих, если рисовать больше нельзя. */
  stop(): void {
    this.pointer = -1
    this.drag = null
    this.finish()
  }

  private down(e: PointerEvent): void {
    const at = this.local(e)
    if (e.pointerType === 'touch') {
      if (this.op && !this.byTouch) return // ладонь рядом с пером
      this.touches.set(e.pointerId, at)
      if (this.touches.size === 2) this.beginGesture()
      if (this.touches.size > 1 || this.gesture) return
    }
    if (this.op || this.drag || this.dragging >= 0 || !e.isPrimary || e.button !== 0) return
    e.preventDefault()
    if (this.space) {
      this.dragging = e.pointerId
      this.dragged = at
      this.el.setPointerCapture(e.pointerId)
      this.el.classList.add('dragging')
      return
    }
    const [bx, by] = this.host.view.toBoard(at)
    if (!this.host.ready()) return
    if (bx < 0 || by < 0 || bx > WIDTH || by > HEIGHT) {
      this.host.release()
      return
    }
    const touch = e.pointerType === 'touch'
    this.drag = this.host.grab([bx, by], touch)
    if (this.drag) {
      this.pointer = e.pointerId
      this.el.setPointerCapture(e.pointerId)
      return
    }
    this.quiet = this.host.release()
    if (this.first && (!touch || distance(this.first.at, at) > DOUBLE_NEAR)) this.settle()
    clearTimeout(this.wait)
    this.width = e.pointerType === 'pen' ? pressed(e.pressure) : SLOW
    this.lastAt = e.timeStamp
    this.frame = this.host.options.free ? 0 : frameAt(this.host.queue.board.sheet, bx, by)
    if (!this.begin(snap(bx, WIDTH), snap(by, HEIGHT))) {
      this.settle()
      return
    }
    this.pointer = e.pointerId
    this.byTouch = touch
    this.from = at
    this.travelled = 0
    this.startedAt = performance.now()
    if (this.byTouch || this.quiet) {
      const op = this.op!
      op.held = true
      this.hold = setTimeout(() => this.release(op), HOLD_MS)
    }
    this.el.setPointerCapture(e.pointerId)
    this.host.changed(true)
  }

  private move(e: PointerEvent): void {
    const at = this.local(e)
    if (this.touches.has(e.pointerId)) this.pinch(e.pointerId, at)
    if (e.pointerId === this.dragging) {
      this.host.view.pan(at[0] - this.dragged[0], at[1] - this.dragged[1])
      this.dragged = at
      this.host.viewed()
      return
    }
    if (this.drag && e.pointerId === this.pointer) {
      const [x, y] = this.position(e)
      this.drag.move(this.host.view.toBoard(at))
      this.host.hover([x, y])
      return
    }
    if (e.pointerId !== this.pointer) {
      // У пальца положения без касания нет.
      if (!e.isPrimary || e.pointerType === 'touch' || this.op) return
      const [x, y] = this.host.view.toBoard(at)
      this.host.hover(x < 0 || y < 0 || x > WIDTH || y > HEIGHT ? null : [snap(x, WIDTH), snap(y, HEIGHT)])
      return
    }
    this.travelled = Math.max(this.travelled, Math.hypot(at[0] - this.from[0], at[1] - this.from[1]))
    const step = Math.min(MIN_STEP, MIN_STEP / this.host.view.k)
    // Браузер объединяет частые движения в одно событие. Промежуточные точки
    // доступны не везде: по HTTP в локальной сети этого метода нет.
    const events = e.getCoalescedEvents?.() ?? []
    for (const p of events.length ? events : [e]) {
      const [x, y] = this.position(p)
      const path = Math.hypot(x - this.last[0], y - this.last[1])
      if (path < step) continue
      this.press(p, path)
      this.add(x, y)
    }
    this.host.changed(false)
  }

  private up(e: PointerEvent): void {
    if (this.touches.delete(e.pointerId) && this.touches.size === 0) this.gesture = false
    if (e.pointerId === this.dragging) {
      this.dragging = -1
      this.el.classList.remove('dragging')
    }
    if (e.pointerId !== this.pointer) return
    if (this.drag) {
      const drag = this.drag
      this.drag = null
      this.pointer = -1
      if (e.type === 'pointerup') drag.drop(this.host.view.toBoard(this.local(e)))
      else drag.cancel()
      return
    }
    const tap = this.op && e.type === 'pointerup' &&
      performance.now() - this.startedAt < HOLD_MS && this.travelled < HOLD_MOVE
    if (tap && (this.quiet || (this.byTouch && FRAMES[this.host.queue.board.sheet].length))) {
      this.pointer = -1
      this.tap(this.op!)
      return
    }
    if (e.type === 'pointerup') {
      const [x, y] = this.position(e)
      if (x !== this.last[0] || y !== this.last[1]) this.add(x, y)
    }
    this.pointer = -1
    this.finish()
  }

  // Жесты

  /** Короткое касание: возможно, половина двойного. */
  private tap(op: StrokeOp): void {
    const { queue, view } = this.host
    clearTimeout(this.hold)
    const { first } = this
    this.op = null
    if (this.quiet) queue.cancel(op)
    else if (first && this.host.double(view.toBoard(this.from))) {
      this.first = null
      queue.cancel(op)
      queue.cancel(first.op)
    } else {
      this.settle()
      op.ended = true // пока не отправляем: held снимет settle
      this.first = { op, at: this.from }
      this.wait = setTimeout(() => this.settle(), DOUBLE_MS)
    }
    this.host.changed(true)
  }

  /** Двойного касания не вышло: точка остаётся точкой. */
  private settle(): void {
    clearTimeout(this.wait)
    const { first } = this
    this.first = null
    if (first) this.release(first.op)
  }

  private beginGesture(): void {
    this.gesture = true
    this.settle()
    if (this.drag) {
      this.drag.cancel()
      this.drag = null
      this.pointer = -1
    }
    if (!this.op) return
    const accidental = performance.now() - this.startedAt < HOLD_MS || this.travelled < HOLD_MOVE
    this.pointer = -1
    if (accidental) {
      clearTimeout(this.hold)
      this.host.queue.cancel(this.op)
      this.op = null
      this.host.changed(true)
    } else {
      this.finish() // настоящий штрих остаётся
    }
  }

  private pinch(id: number, at: Point): void {
    const [first, second] = [...this.touches.keys()]
    if (!this.gesture || this.touches.size < 2 || (id !== first && id !== second)) {
      this.touches.set(id, at)
      return
    }
    const other = this.touches.get(id === first ? second! : first!)!
    const before = this.touches.get(id)!
    const spread = (p: Point) => Math.max(1, Math.hypot(p[0] - other[0], p[1] - other[1]))
    const middle: Point = [(at[0] + other[0]) / 2, (at[1] + other[1]) / 2]
    this.touches.set(id, at)
    this.host.view.pan((at[0] - before[0]) / 2, (at[1] - before[1]) / 2)
    this.host.view.zoom(middle, spread(at) / spread(before))
    this.host.viewed()
  }

  private wheel(e: WheelEvent): void {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault() // иначе браузер увеличит всю страницу
    if (this.op) return
    const lines = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
    const delta = Math.max(-120, Math.min(120, e.deltaY * lines))
    this.host.view.zoom(this.local(e), Math.exp(-delta / 400))
    this.host.viewed()
  }

  private key(e: KeyboardEvent, pressed: boolean): void {
    if (e.code !== 'Space') return
    // На кнопке и в поле ввода пробел работает как обычно.
    if (pressed && (e.target as Element).closest?.('button, input, textarea, dialog')) return
    if (pressed) e.preventDefault()
    this.setSpace(pressed)
  }

  private setSpace(pressed: boolean): void {
    this.space = pressed
    this.el.classList.toggle('grab', pressed)
  }

  // Штрих

  private begin(x: number, y: number): boolean {
    const { queue, options, full } = this.host
    const reason = queue.board.full(true)
    if (reason) {
      full(reason)
      return false
    }
    this.op = queue.start(options.tool, options.color, options.size, x, y, this.percent(), this.frame)
    this.last = [x, y]
    return true
  }

  private add(x: number, y: number): void {
    if (!this.op) return
    if (this.op.closed) {
      this.stop() // сервер отказал или сам закончил штрих
      return
    }
    const { board } = this.host.queue
    const reason = board.full(false)
    if (reason) {
      this.stop()
      this.host.full(reason)
      return
    }
    if (this.op.stroke.pts.length / 2 >= MAX_STROKE_POINTS) {
      // Очень длинный штрих продолжается новым с той же точки.
      const [lx, ly] = this.last
      this.finish()
      if (!this.begin(lx, ly)) {
        this.pointer = -1
        return
      }
    }
    board.extend(this.op.stroke, x, y, this.percent())
    this.last = [x, y]
  }

  /** Толщина пера: у стилуса от нажима, у пальца и мыши от скорости. */
  private press(e: PointerEvent, path: number): void {
    const time = e.timeStamp - this.lastAt
    this.lastAt = e.timeStamp
    if (e.pointerType === 'pen') {
      this.width += (pressed(e.pressure) - this.width) * 0.5
    } else if (time > 0) {
      const speed = (path * this.host.view.k) / time // CSS-пикселей в мс
      this.width += (FAST + (SLOW - FAST) * Math.exp(-speed / 1.2) - this.width) * 0.3
    }
  }

  private percent(): number {
    return Math.round(this.width * 100)
  }

  private finish(): void {
    if (!this.op) return
    clearTimeout(this.hold)
    this.op.held = false
    this.op.ended = true
    this.op = null
    this.settle()
    this.host.changed(true)
  }

  private release(op: StrokeOp): void {
    op.held = false
    this.host.changed(true)
  }

  /** Координаты указателя от угла сцены. */
  private local(e: MouseEvent): Point {
    const box = this.el.getBoundingClientRect()
    return [e.clientX - box.left, e.clientY - box.top]
  }

  /** Координаты на холсте 1600x1000, прижатые к краям, с точностью 0.1. */
  private position(e: MouseEvent): Point {
    const [x, y] = this.host.view.toBoard(this.local(e))
    return [snap(x, WIDTH), snap(y, HEIGHT)]
  }
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1])
}

/** Нажим 0–1 в толщину: самое лёгкое касание тоже оставляет линию. */
function pressed(pressure: number): number {
  return 0.12 + 0.88 * pressure
}

function snap(v: number, max: number): number {
  return Math.round(Math.min(max, Math.max(0, v)) * 10) / 10
}
