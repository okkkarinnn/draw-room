import { HEIGHT, MAX_TEXT, WIDTH, type BubbleData, type BubbleKind } from './protocol.ts'
import type { Point } from './view.ts'

// Раскладка текста в бабле. По сети не передаётся: каждый считает её сам
// по одним и тем же данным и шрифту.

/** Размер букв, пока бабл сам подстраивается под текст. */
export const LETTERS = 36
const BIGGEST = 400
export const LEADING = 1.18
/** Часть ширины и высоты бабла, которую может занять текст. */
export const ROOM: Record<BubbleKind, Point> = {
  speech: [0.74, 0.66],
  thought: [0.6, 0.58],
  shout: [0.57, 0.52],
}
const SMALLEST: Point = [110, 70]
export const MIN_SIDE = 40

/** Ширина строки в долях размера букв. */
export type Measure = (text: string) => number

export interface Layout {
  lines: string[]
  size: number
}

/** Разбивает текст на строки не шире width. Слово длиннее строки режется. */
export function wrap(text: string, width: number, measure: Measure): string[] {
  const lines: string[] = []
  let line = ''
  for (let word of text.split(' ').filter(Boolean)) {
    const longer = line ? `${line} ${word}` : word
    if (measure(longer) <= width) {
      line = longer
      continue
    }
    if (line) lines.push(line)
    while (measure(word) > width) {
      const chars = [...word]
      let n = 1
      while (n < chars.length && measure(chars.slice(0, n + 1).join('')) <= width) n++
      if (n === chars.length) break
      lines.push(chars.slice(0, n).join(''))
      word = chars.slice(n).join('')
    }
    line = word
  }
  if (line) lines.push(line)
  return lines
}

/** Размер бабла под текст обычными буквами. */
export function boxFor(kind: BubbleKind, text: string, measure: Measure): Point {
  const [fx, fy] = ROOM[kind]
  let best: Point = SMALLEST, score = Infinity
  for (let width = 4; width <= 12; width++) {
    const lines = wrap(text, width, measure)
    if (!lines.length) break
    const wide = Math.max(...lines.map(measure))
    const w = (wide * LETTERS) / fx + 14, h = (lines.length * LEADING * LETTERS) / fy + 10
    // Лежачий овал с примерно такими сторонами читается лучше всего.
    const off = Math.abs(Math.log(w / h / 1.55))
    if (off < score) [best, score] = [[w, h], off]
  }
  const up = (v: number, min: number, max: number) => Math.min(max, Math.ceil(Math.max(v, min) * 10) / 10)
  return [up(best[0], SMALLEST[0], WIDTH), up(best[1], SMALLEST[1], HEIGHT)]
}

/** Строки и самый крупный размер букв, при котором текст помещается. */
export function layout(b: Pick<BubbleData, 'kind' | 'box' | 'text' | 'fixed'>, measure: Measure): Layout {
  const w = b.box[0] * ROOM[b.kind][0], h = b.box[1] * ROOM[b.kind][1]
  const fits = (size: number): string[] | null => {
    const lines = wrap(b.text, w / size, measure)
    if (lines.length * size * LEADING > h) return null
    return lines.every((l) => measure(l) * size <= w) ? lines : null
  }
  let size = b.fixed ? BIGGEST : LETTERS
  let lines = fits(size)
  if (lines) return { lines, size }
  let low = 1
  lines = fits(low) ?? wrap(b.text, w, measure)
  for (let i = 0; i < 14; i++) {
    const middle = (low + size) / 2
    const next = fits(middle)
    if (next) [low, lines] = [middle, next]
    else size = middle
  }
  return { lines, size: low }
}

/** 1 — конец хвостика на краю бабла, больше — снаружи. */
export function tailReach(tail: Point, box: Point): number {
  return Math.hypot(tail[0] / (box[0] / 2), tail[1] / (box[1] / 2))
}

/** Хвостик, который новый размер не накрыл. */
export function keepTail(kind: BubbleKind, tail: Point, before: Point, after: Point): Point {
  const now = tailReach(tail, after)
  const want = kind === 'thought' ? 1.7 : 1.4 // цепочке кружков нужно больше места
  if (now >= want || tailReach(tail, before) <= 1.05) return tail
  return [round(tail[0] * want / now, -WIDTH, WIDTH), round(tail[1] * want / now, -HEIGHT, HEIGHT)]
}

/** Центр, при котором бабл не выходит за лист. */
export function keepInside([x, y]: Point, [w, h]: Point): Point {
  const side = (at: number, size: number, max: number) =>
    size >= max ? max / 2 : Math.min(max - size / 2, Math.max(size / 2, at))
  return [round(side(x, w + 8, WIDTH), 0, WIDTH), round(side(y, h + 8, HEIGHT), 0, HEIGHT)]
}

export function round(v: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, v)) * 10) / 10
}

/** Чистит текст так же, как сервер. */
export function cleanText(text: string): string {
  const clean = text
    .replace(/[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g, '')
    .replace(/[\p{Cc}\u2028\u2029]/gu, ' ')
  const chars = [...clean]
  return chars.length > MAX_TEXT ? chars.slice(0, MAX_TEXT).join('') : clean
}
