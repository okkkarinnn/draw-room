import type { Stroke } from './board.ts'
import type { Shape, Trace } from './brush.ts'
import type { BubbleData } from './protocol.ts'
import type { Sheet } from './sheet.ts'

// Сценарий повтора: что за чем появляется и сколько это длится. Без экрана.

/** Меньше показывать нечего. */
export const MIN_STROKES = 3
/** Столько стоит готовый рисунок в конце. */
export const HOLD_MS = 2000
const SHORTEST = 10_000
const LONGEST = 20_000

export interface StoryStroke extends Shape {
  readonly frame: number
  /** Готовая форма целого штриха, если её уже построили. */
  ready?: Trace
}

export type Step = { end: number } & ({ stroke: StoryStroke; bubble?: undefined } | { bubble: BubbleData; stroke?: undefined })

export interface Story {
  readonly sheet: Sheet
  /** По порядку создания. Шаг длится от конца предыдущего до end, мс. */
  readonly steps: readonly Step[]
  /** Когда рисунок готов. */
  readonly drawn: number
  readonly total: number
}

type Source = Pick<Stroke, 'id' | 'tool' | 'color' | 'size' | 'frame' | 'n' | 'pts' | 'w'> & { ready?: Trace }

/**
 * Снимок листа и порядок повтора. Данные копируются: пока идёт повтор,
 * настоящий лист меняется дальше.
 */
export function makeStory(sheet: Sheet, strokes: readonly Source[], bubbles: readonly BubbleData[]): Story {
  const items: { n: number; time: number; step: Step }[] = []
  strokes.forEach((s, i) => {
    // Неподтверждённый штрих номера ещё не имеет: он лежит поверх остальных.
    const stroke = { id: s.id, tool: s.tool, color: s.color, size: s.size, frame: s.frame, pts: [...s.pts], w: [...s.w], ...(s.ready && { ready: s.ready }) }
    items.push({ n: s.n ?? 1e8 + i, time: 200 + length(stroke.pts) / 1.4, step: { end: 0, stroke } })
  })
  for (const b of bubbles) {
    items.push({ n: b.n, time: 400 + b.text.length * 45, step: { end: 0, bubble: { ...b } } })
  }
  items.sort((a, b) => a.n - b.n)

  // Паузы между штрихами не в счёт. Чем больше рисовали, тем ближе к 20 секундам.
  const work = items.reduce((sum, i) => sum + i.time, 0)
  const total = Math.round(SHORTEST + (LONGEST - SHORTEST) * (1 - Math.exp(-work / 40_000)))
  const drawn = total - HOLD_MS
  let at = 0
  for (const { time, step } of items) {
    at += time
    step.end = (at / work) * drawn
  }
  if (items.length) items.at(-1)!.step.end = drawn
  return { sheet, steps: items.map((i) => i.step), drawn, total }
}

/** Номер шага, который идёт в момент time; после последнего — их число. */
export function stepAt({ steps, drawn }: Story, time: number): number {
  if (time >= drawn) return steps.length
  let low = 0, high = steps.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (steps[middle]!.end > time) high = middle
    else low = middle + 1
  }
  return low
}

/** Начало штриха: part от его длины, последняя точка — между соседними. */
export function begun(s: StoryStroke, part: number): StoryStroke {
  const { pts, w } = s
  let left = length(pts) * part
  for (let i = 2; i < pts.length; i += 2) {
    const x = pts[i - 2]!, y = pts[i - 1]!, dx = pts[i]! - x, dy = pts[i + 1]! - y
    const d = Math.hypot(dx, dy)
    if (d <= left) {
      left -= d
      continue
    }
    const at = d ? left / d : 0
    const from = w[i / 2 - 1], to = w[i / 2]
    return {
      ...s,
      pts: [...pts.slice(0, i), x + dx * at, y + dy * at],
      w: from === undefined || to === undefined ? w : [...w.slice(0, i / 2), from + (to - from) * at],
    }
  }
  return s
}

function length(pts: readonly number[]): number {
  let sum = 0
  for (let i = 2; i < pts.length; i += 2) sum += Math.hypot(pts[i]! - pts[i - 2]!, pts[i + 1]! - pts[i - 1]!)
  return sum
}
