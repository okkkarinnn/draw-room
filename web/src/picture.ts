import { drawBubble, loadLetters } from './balloon.ts'
import { bounds, cost } from './brush.ts'
import { deliver } from './deliver.ts'
import { paint } from './paint.ts'
import { HEIGHT, PAPER, WIDTH } from './protocol.ts'
import type { Queue } from './queue.ts'
import { clipOf, drawFrames } from './sheet.ts'

const SCALE = 2
/** Столько точек рисуем без перерыва. */
const FRAME_POINTS = 10_000
/** Дольше toBlob не ждём. */
const ENCODE_MS = 2000

/**
 * toBlob кодирует картинку, когда браузер свободен, и изредка не отвечает
 * много секунд. Тогда кодируем сразу: страница замрёт на миг, но файл будет.
 */
function encode(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((done, fail) => {
    const now = () => {
      try {
        const data = atob(canvas.toDataURL('image/png').split(',')[1]!)
        done(new Blob([Uint8Array.from(data, (c) => c.charCodeAt(0))], { type: 'image/png' }))
      } catch (e) {
        fail(e)
      }
    }
    const timer = setTimeout(now, ENCODE_MS)
    canvas.toBlob((blob) => {
      clearTimeout(timer)
      if (blob) done(blob)
      else fail(new Error('png'))
    }, 'image/png')
  })
}

/** Сохраняет рисунок в PNG 3200x2000. Рисует заново из штрихов, а не с экрана. */
export async function savePicture(queue: Queue): Promise<void> {
  await loadLetters()
  const { board } = queue
  const canvas = document.createElement('canvas')
  canvas.width = WIDTH * SCALE
  canvas.height = HEIGHT * SCALE
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('canvas')
  ctx.scale(SCALE, SCALE)
  ctx.fillStyle = PAPER
  ctx.fillRect(0, 0, WIDTH, HEIGHT)
  const bubbles = [...queue.bubbles]
  // Список копируем: пока картинка готовится, другие продолжают рисовать.
  let points = 0
  for (const s of [...board.strokes, ...board.pending]) {
    paint(ctx, s, undefined, s.frame ? clipOf(board.sheet, s.frame, bounds(s)) : null)
    points += cost(s)
    if (points > FRAME_POINTS) {
      points = 0
      await new Promise((next) => setTimeout(next)) // чтобы страница не замирала
    }
  }
  drawFrames(ctx, board.sheet)
  for (const b of bubbles) drawBubble(ctx, b)
  const blob = await encode(canvas)

  await deliver(blob, 'комикс', 'png')
}
