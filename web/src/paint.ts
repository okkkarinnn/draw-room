import { trace, type Shape, type Trace } from './brush.ts'
import { css, PAPER, WIDTHS } from './protocol.ts'

const MARKER_ALPHA = 0.6

/**
 * Рисует штрих в координатах холста. Общее для экрана, образца кисти и PNG.
 * clip — кадр, за который штрих не выходит.
 */
export function paint(ctx: CanvasRenderingContext2D, s: Shape, done?: Trace, clip?: Path2D | null): Trace {
  if (!clip) return stroke(ctx, s, done)
  ctx.save()
  ctx.clip(clip)
  done = stroke(ctx, s, done)
  ctx.restore()
  return done
}

function stroke(ctx: CanvasRenderingContext2D, s: Shape, done?: Trace): Trace {
  // Точек стало меньше: сервер принял не все, форму надо строить заново.
  if (!done || done.count > s.pts.length / 2) done = trace(s)
  const path = done.update(s)
  if (s.tool === 'pen' || s.tool === 'hatch') {
    ctx.fillStyle = css(s.color)
    ctx.fill(path)
    return done
  }
  ctx.lineCap = ctx.lineJoin = 'round'
  ctx.lineWidth = WIDTHS[s.tool][s.size]!
  // Ластик рисует цветом бумаги: см. раздел 3 протокола.
  ctx.strokeStyle = s.tool === 'eraser' ? PAPER : css(s.color)
  if (s.tool === 'marker') {
    ctx.globalAlpha = MARKER_ALPHA
    ctx.globalCompositeOperation = 'multiply'
  }
  ctx.stroke(path)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  return done
}
