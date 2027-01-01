import { Film } from './film.ts'
import { HEIGHT, WIDTH } from './protocol.ts'
import type { Story } from './story.ts'
import { withDuration } from './webm.ts'

const TEAL = '#1FA6A0', INK = '#14213D'
const TITLE = 'Общий холст'
const BITS = 8_000_000
/** Вкладка замерла дольше — в записи был бы провал. */
const STUCK_MS = 1500

// Сначала H.264: такой файл открывается везде, в том числе на айфоне.
const TYPES = [
  'video/mp4;codecs=avc1.640028',
  'video/mp4;codecs=avc1.4D0028',
  'video/mp4;codecs=avc1.42E028',
  'video/mp4',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
]

export type Format = 'wide' | 'tall'
export const SIZES: Record<Format, readonly [number, number]> = { wide: [1600, 1000], tall: [1080, 1920] }

/** Почему записи нет. message — текст для человека. */
export class RecordError extends Error {}

const broken = new Set<string>()
/** Форматы, которые браузер умеет писать, лучшие впереди. */
export function videoTypes(): string[] {
  if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) return []
  return TYPES.filter((t) => MediaRecorder.isTypeSupported(t) && !broken.has(t))
}

export interface Video {
  blob: Blob
  extension: 'mp4' | 'webm'
}

/** Готовит холст для записи и рисует на нём всё, кроме листа. */
async function stage(format: Format): Promise<{ ctx: CanvasRenderingContext2D; place: { k: number; x: number; y: number } }> {
  const canvas = document.createElement('canvas')
  const [width, height] = ([canvas.width, canvas.height] = SIZES[format])
  const ctx = canvas.getContext('2d', { alpha: false })!
  if (format === 'wide') return { ctx, place: { k: 1, x: 0, y: 0 } }
  const k = 0.625 // лист 1000x625, поля по 40
  const place = { k, x: (width - WIDTH * k) / 2, y: Math.round((height - HEIGHT * k) / 2) }
  ctx.fillStyle = TEAL
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = INK
  ctx.fillRect(place.x - 4, place.y - 4, WIDTH * k + 8, HEIGHT * k + 8)
  await document.fonts.load("400 100px 'Dela Gothic One'", TITLE)
  ctx.font = "400 100px 'Dela Gothic One', sans-serif"
  ctx.font = `400 ${Math.floor((WIDTH * k * 100) / ctx.measureText(TITLE).width)}px 'Dela Gothic One', sans-serif`
  ctx.textAlign = 'center'
  ctx.fillText(TITLE, width / 2, place.y - 130)
  return { ctx, place }
}

/**
 * Записывает повтор в настоящем времени. show получает холст, tick — сколько
 * осталось, мс. При отмене и при сбое файла нет, есть только ошибка.
 */
export async function record(
  story: Story, format: Format, signal: AbortSignal,
  show: (canvas: HTMLCanvasElement) => void, tick: (left: number) => void,
): Promise<Video> {
  const { ctx, place } = await stage(format)
  show(ctx.canvas)
  for (const type of videoTypes()) {
    const film = new Film(ctx, story, place, false)
    try {
      const { blob, ms } = await capture(ctx.canvas, film, story, type, signal, tick)
      const webm = type.startsWith('video/webm')
      const fixed = webm ? new Blob([withDuration(new Uint8Array(await blob.arrayBuffer()), ms)], { type: 'video/webm' }) : blob
      await verify(fixed, format, ms)
      return { blob: fixed, extension: webm ? 'webm' : 'mp4' }
    } catch (e) {
      signal.throwIfAborted()
      if (e instanceof RecordError) throw e
      broken.add(type) // браузер обещал этот формат, но не справился: пробуем следующий
    } finally {
      film.close()
    }
  }
  throw new RecordError('Браузер не смог записать видео.')
}

function capture(
  canvas: HTMLCanvasElement, film: Film, story: Story, type: string, signal: AbortSignal, tick: (left: number) => void,
): Promise<{ blob: Blob; ms: number }> {
  return new Promise((done, fail) => {
    signal.throwIfAborted()
    film.draw(0)
    const stream = canvas.captureStream(30)
    const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: BITS })
    const parts: Blob[] = []
    let frame = 0, began = 0, last = 0, ms = 0
    const finish = (error?: unknown) => {
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', hidden)
      signal.removeEventListener('abort', aborted)
      recorder.ondataavailable = recorder.onstop = recorder.onerror = null
      if (recorder.state !== 'inactive') recorder.stop()
      for (const t of stream.getTracks()) t.stop()
      if (error) fail(error)
      else done({ blob: new Blob(parts, { type: type.split(';')[0]! }), ms })
    }
    const asleep = () => finish(new RecordError('Запись прервалась: вкладка была свёрнута. Начни запись заново и не сворачивай её до конца.'))
    const hidden = () => document.hidden && asleep()
    const aborted = () => finish(signal.reason)
    const step = (now: number) => {
      began ||= now
      if (last && now - last > STUCK_MS) return asleep()
      last = now
      ms = now - began
      film.draw(Math.min(ms, story.total))
      tick(Math.max(0, story.total - ms))
      if (ms < story.total) frame = requestAnimationFrame(step)
      else if (recorder.state === 'recording') recorder.stop()
    }
    recorder.ondataavailable = (e) => e.data.size && parts.push(e.data)
    recorder.onerror = () => finish(new Error('recorder'))
    recorder.onstop = () => (ms >= story.total ? finish() : finish(new Error('stopped')))
    document.addEventListener('visibilitychange', hidden)
    signal.addEventListener('abort', aborted)
    if (document.hidden) return asleep()
    try {
      recorder.start(1000)
      // Событие start приходит лишь после первого готового кадра, ждать его нельзя.
      frame = requestAnimationFrame(step)
    } catch (e) {
      finish(e)
    }
  })
}

/** Открывает готовый файл: отдаём только то, что точно играет. */
async function verify(blob: Blob, format: Format, ms: number): Promise<void> {
  const video = document.createElement('video')
  video.muted = true
  video.preload = 'auto'
  const url = URL.createObjectURL(blob)
  try {
    await new Promise<void>((done, fail) => {
      setTimeout(() => fail(new Error('timeout')), 8000)
      video.onloadeddata = () => done()
      video.onerror = () => fail(new Error('broken'))
      video.src = url
    })
    const [width, height] = SIZES[format]
    const long = !Number.isFinite(video.duration) || Math.abs(video.duration * 1000 - ms) < 1500
    if (video.videoWidth !== width || video.videoHeight !== height || !long) throw new Error('wrong')
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}
