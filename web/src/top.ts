import { drawBubble } from './balloon.ts'
import { drawFrames } from './sheet.ts'
import type { Queue } from './queue.ts'
import { HEIGHT, WIDTH } from './protocol.ts'
import type { View } from './view.ts'

/**
 * Верхний слой: линии кадров и баблы. Их немного, поэтому слой чертится
 * заново каждый раз, когда меняется вид или баблы, и всегда остаётся чётким.
 */
export class Top {
  /** Бабл, текст которого сейчас показывает поле ввода. */
  silent: string | null = null
  private readonly ctx: CanvasRenderingContext2D
  private readonly queue: Queue
  private readonly view: View
  private scheduled = false

  constructor(canvas: HTMLCanvasElement, queue: Queue, view: View) {
    this.ctx = canvas.getContext('2d')!
    this.queue = queue
    this.view = view
  }

  resize(): void {
    const { canvas } = this.ctx
    const dpr = Math.min(devicePixelRatio, 2)
    canvas.width = Math.max(1, Math.round(this.view.width * dpr))
    canvas.height = Math.max(1, Math.round(this.view.height * dpr))
    this.draw()
  }

  invalidate(): void {
    if (this.scheduled) return
    this.scheduled = true
    requestAnimationFrame(() => {
      this.scheduled = false
      this.draw()
    })
  }

  private draw(): void {
    const { ctx, view, queue } = this
    // Не ширина холста на ширину сцены: она округлена, и баблы съехали бы относительно штрихов.
    const dpr = Math.min(devicePixelRatio, 2)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
    ctx.save()
    ctx.setTransform(view.k * dpr, 0, 0, view.k * dpr, view.x * dpr, view.y * dpr)
    ctx.beginPath()
    ctx.rect(0, 0, WIDTH, HEIGHT)
    ctx.clip()
    drawFrames(ctx, queue.board.sheet)
    for (const b of queue.bubbles) drawBubble(ctx, b, b.id === this.silent)
    ctx.restore()
  }
}
