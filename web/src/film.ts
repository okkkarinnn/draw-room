import { drawBubble } from './balloon.ts'
import { bounds, cost, frozen, trace } from './brush.ts'
import { paint } from './paint.ts'
import { HEIGHT, PAPER, WIDTH } from './protocol.ts'
import { clipOf, drawFrames } from './sheet.ts'
import { begun, stepAt, type Story, type StoryStroke } from './story.ts'

/** Столько точек за кадр дорисовываем после перемотки и столько готовим впрок. */
const SEEK_POINTS = 40_000
const AHEAD_POINTS = 6_000
/** И не дольше этого: формы штрихов на слабом устройстве строятся медленно. */
const FRAME_MS = 24
/** Для стольких точек храним готовые формы. */
const KEPT_POINTS = 300_000
/** Копии листа для перемотки: не чаще, не больше и не тяжелее. */
const MARK_POINTS = 20_000
const MAX_MARKS = 12
const MARK_BYTES = 96e6

/** Где лежит лист на холсте, в физических пикселях. Дробное место важно: от него зависят края линий. */
export interface Place {
  k: number
  x: number
  y: number
}

interface Layer {
  ctx: CanvasRenderingContext2D
  /** Слой штрихов на бумаге; иначе прозрачный слой кадров и баблов. */
  paper: boolean
  /** Сколько первых шагов сценария уже на слое. */
  count: number
}

/**
 * Показывает сценарий в любой момент. Готовые штрихи лежат на слое paper,
 * линии кадров и готовые баблы — на words, заново чертится только текущий шаг.
 * Для перемотки впрок готовятся копии слоя paper.
 */
export class Film {
  private readonly out: CanvasRenderingContext2D
  private readonly story: Story
  private readonly place: Place
  /** Целые пиксели листа на out. */
  private readonly box: { x: number; y: number; w: number; h: number }
  private readonly paper: Layer
  private readonly words: Layer
  private readonly marks: Layer[] = []
  /** Готовит копии; null — все готовы или не нужны. */
  private ahead: Layer | null = null
  private kept = 0
  /** На каких шагах снимать копии. */
  private readonly stops: number[] = []

  constructor(out: CanvasRenderingContext2D, story: Story, place: Place, seekable: boolean) {
    this.out = out
    this.story = story
    this.place = place
    const x = Math.round(place.x), y = Math.round(place.y)
    this.box = { x, y, w: Math.round(place.x + WIDTH * place.k) - x, h: Math.round(place.y + HEIGHT * place.k) - y }
    this.paper = this.layer(true)
    this.words = this.layer(false)
    if (seekable) this.plan()
  }

  /** Рисует момент time. false — картинка ещё не готова, нужен следующий кадр. */
  draw(time: number): boolean {
    const { out, story, words } = this
    const at = stepAt(story, time)
    const ready = this.reach(at)
    this.speak(at)

    out.setTransform(1, 0, 0, 1, 0, 0)
    out.drawImage(this.paper.ctx.canvas, 0, 0)
    const step = story.steps[at]
    const began = at ? story.steps[at - 1]!.end : 0
    const part = step ? (time - began) / (step.end - began) : 0
    if (ready && step?.stroke) this.within(out, () => this.stroke(out, step.stroke, begun(step.stroke, part)))
    out.setTransform(1, 0, 0, 1, 0, 0)
    out.drawImage(words.ctx.canvas, 0, 0)
    if (step?.bubble) {
      const letters = Math.floor([...step.bubble.text].length * Math.min(1, part * 1.15))
      this.within(out, () => drawBubble(out, step.bubble, false, letters))
    }
    return ready
  }

  /** Готовит впрок одну порцию. false — больше нечего. */
  prepare(): boolean {
    const { ahead } = this
    if (!ahead) return false
    const stop = this.stops[this.marks.length]!
    if (this.bake(ahead, stop, AHEAD_POINTS)) {
      this.marks.push(this.copy(ahead))
      if (this.marks.length === this.stops.length) {
        free(ahead)
        this.ahead = null
      }
    }
    return this.ahead !== null
  }

  /** Сразу отдаёт память. */
  close(): void {
    for (const l of [this.paper, this.words, this.ahead, ...this.marks]) if (l) free(l)
    this.ahead = null
    this.marks.length = 0
  }

  private plan(): void {
    const costs = this.story.steps.map((s) => (s.stroke ? cost(s.stroke) : 0))
    const all = costs.reduce((a, b) => a + b, 0)
    const bytes = this.out.canvas.width * this.out.canvas.height * 4
    const count = Math.min(MAX_MARKS, Math.floor(all / MARK_POINTS), Math.floor(MARK_BYTES / bytes))
    let sum = 0
    costs.forEach((c, i) => {
      sum += c
      if (this.stops.length < count && sum >= (all * (this.stops.length + 1)) / count) this.stops.push(i + 1)
    })
    if (this.stops.length) this.ahead = this.layer(true)
  }

  /** Доводит слой paper до шага at. false — за один кадр не успел. */
  private reach(at: number): boolean {
    const { paper } = this
    const mark = this.marks.findLast((m) => m.count <= at)
    if (paper.count > at || (mark && mark.count > paper.count)) {
      this.blank(paper)
      if (mark) {
        paper.ctx.save()
        paper.ctx.setTransform(1, 0, 0, 1, 0, 0)
        paper.ctx.drawImage(mark.ctx.canvas, 0, 0)
        paper.ctx.restore()
        paper.count = mark.count
      }
    }
    return this.bake(paper, at, SEEK_POINTS)
  }

  private bake(layer: Layer, to: number, budget: number): boolean {
    const until = performance.now() + FRAME_MS
    for (let points = 0; layer.count < to && points < budget && performance.now() < until; layer.count++) {
      const { stroke } = this.story.steps[layer.count]!
      if (!stroke) continue
      points += cost(stroke)
      this.keep(stroke)
      this.stroke(layer.ctx, stroke, stroke)
    }
    return layer.count >= to
  }

  /** Запоминает форму пера и штриховки: строить их дольше, чем закрашивать. */
  private keep(s: StoryStroke): void {
    if (s.ready || !this.stops.length || (s.tool !== 'pen' && s.tool !== 'hatch') || this.kept > KEPT_POINTS) return
    this.kept += s.pts.length / 2
    s.ready = frozen(s, trace(s).update(s))
  }

  private speak(at: number): void {
    const { words } = this
    if (words.count > at) this.blank(words)
    for (; words.count < at; words.count++) {
      const { bubble } = this.story.steps[words.count]!
      if (bubble) drawBubble(words.ctx, bubble)
    }
  }

  /** part — начало штриха whole. Обрезку решает целый штрих, иначе края на ходу менялись бы. */
  private stroke(ctx: CanvasRenderingContext2D, whole: StoryStroke, part: StoryStroke): void {
    paint(ctx, part, whole === part ? whole.ready : undefined, whole.frame ? clipOf(this.story.sheet, whole.frame, bounds(whole)) : null)
  }

  /** Рисует в координатах листа и не выходит за него. */
  private within(ctx: CanvasRenderingContext2D, draw: () => void): void {
    ctx.save()
    this.aim(ctx)
    draw()
    ctx.restore()
  }

  private aim(ctx: CanvasRenderingContext2D): void {
    const { x, y, w, h } = this.box
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.beginPath()
    ctx.rect(x, y, w, h)
    ctx.clip()
    ctx.setTransform(this.place.k, 0, 0, this.place.k, this.place.x, this.place.y)
  }

  /** Слой размером с весь холст: в том же месте линии сглаживаются так же. */
  private layer(paper: boolean): Layer {
    const layer: Layer = { ctx: this.blankCanvas(), paper, count: 0 }
    this.aim(layer.ctx)
    this.blank(layer)
    return layer
  }

  private blankCanvas(): CanvasRenderingContext2D {
    const canvas = document.createElement('canvas')
    canvas.width = this.out.canvas.width
    canvas.height = this.out.canvas.height
    return canvas.getContext('2d')!
  }

  private blank(layer: Layer): void {
    const { ctx } = layer
    layer.count = 0
    if (!layer.paper) {
      ctx.save()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
      ctx.restore()
      drawFrames(ctx, this.story.sheet)
    } else {
      ctx.fillStyle = PAPER
      ctx.fillRect(-9, -9, WIDTH + 18, HEIGHT + 18)
    }
  }

  private copy({ ctx, count }: Layer): Layer {
    const copy = this.blankCanvas()
    copy.drawImage(ctx.canvas, 0, 0)
    return { ctx: copy, paper: true, count }
  }
}

function free({ ctx }: Layer): void {
  ctx.canvas.width = 0
}
