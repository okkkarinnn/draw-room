import {
  MAX_ROOM_POINTS, MAX_STROKES, randomId,
  type RoomEvent, type StrokeData, type Tool,
} from './protocol.ts'
import type { Sheet } from './sheet.ts'

export interface Stroke {
  readonly id: string
  readonly tool: Tool
  readonly color: number
  readonly size: number
  /** Кадр, которым обрезан штрих; 0 — не обрезан. */
  readonly frame: number
  /** Автор; 0, пока свой штрих не подтверждён. */
  user: number
  mine: boolean
  /** Номер от сервера; null, пока свой штрих не подтверждён. */
  n: number | null
  /** Сервер закончил штрих: точек больше не будет. */
  done: boolean
  readonly pts: number[]
  /** Толщина пера в каждой точке; у других инструментов пусто. */
  readonly w: number[]
  /** Сколько чисел в pts подтвердил сервер. */
  confirmed: number
}

export type Full = 'strokes_limit' | 'points_limit'

/** Упорядоченный список штрихов. Не знает ни о сети, ни об экране. */
export class Board {
  /** Подтверждённые штрихи по возрастанию n. */
  strokes: Stroke[] = []
  /** Свои штрихи, начало которых сервер ещё не подтвердил. */
  pending: Stroke[] = []
  /** Растёт, когда список заменён целиком. */
  epoch = 0
  /** Убранные из strokes штрихи и их прежние места. Разбирает Renderer. */
  removed: { stroke: Stroke; index: number }[] = []
  you = 0
  sheet: Sheet = 'clean'
  private seq = 0
  /** Точек на холсте вместе с неподтверждёнными. */
  points = 0
  private byId = new Map<string, Stroke>()
  /** Свои отменённые штрихи: с экрана убраны, сервер ещё не ответил. */
  private undone = new Set<Stroke>()

  /**
   * Заменяет состояние снимком. local — свои неподтверждённые штрихи: они
   * остаются теми же объектами. undone — id штрихов, отмена которых не подтверждена.
   */
  load(seq: number, you: number, list: StrokeData[], local: Stroke[] = [], undone: ReadonlySet<string> = new Set()): void {
    this.seq = seq
    this.you = you
    this.strokes = []
    this.removed = []
    this.undone.clear()
    this.byId = new Map(local.map((s) => [s.id, s]))
    for (const s of local) s.n = null
    for (const d of list) {
      let s = this.byId.get(d.id)
      if (s) this.confirm(s, d)
      else {
        s = this.received(d, d.done)
        this.byId.set(s.id, s)
      }
      if (undone.has(d.id)) this.undone.add(s)
      else this.strokes.push(s)
    }
    this.pending = local.filter((s) => s.n === null)
    this.points = [...this.strokes, ...this.pending].reduce((sum, s) => sum + s.pts.length / 2, 0)
    this.epoch++
  }

  get(id: string): Stroke | undefined {
    return this.byId.get(id)
  }

  get empty(): boolean {
    return this.strokes.length + this.pending.length === 0
  }

  /** Почему нельзя добавить ещё точек или штрих. Учитывает и неподтверждённое. */
  full(newStroke: boolean): Full | null {
    if (newStroke && this.strokes.length + this.pending.length >= MAX_STROKES) return 'strokes_limit'
    return this.points >= MAX_ROOM_POINTS ? 'points_limit' : null
  }

  /** Начинает свой штрих. На экране он появляется сразу, до ответа сервера. */
  start(tool: Tool, color: number, size: number, pts: number[], w: number[], frame = 0): Stroke {
    // У ластика цвета нет, протокол требует 0: иначе сервер закроет соединение.
    if (tool === 'eraser') color = 0
    const s: Stroke = {
      id: randomId(), tool, color, size, frame, pts, w: tool === 'pen' ? w : [], user: 0, mine: true, n: null, done: false, confirmed: 0,
    }
    this.pending.push(s)
    this.byId.set(s.id, s)
    this.points += pts.length / 2
    return s
  }

  extend(s: Stroke, x: number, y: number, w: number): void {
    s.pts.push(x, y)
    if (s.tool === 'pen') s.w.push(w)
    this.points++
  }

  /** Убирает штрих с экрана, не дожидаясь сервера. */
  hide(s: Stroke): void {
    this.take(s)
    this.undone.add(s)
  }

  /** Возвращает штрих, если сервер отказал в отмене. */
  restore(id: string): void {
    const s = this.byId.get(id)
    if (!s || s.n === null || !this.undone.delete(s)) return
    this.strokes.push(s)
    this.strokes.sort((a, b) => a.n! - b.n!)
    this.points += s.pts.length / 2
    this.epoch++
  }

  /** Забывает штрих совсем. */
  remove(s: Stroke): void {
    if (!this.undone.delete(s)) this.take(s)
    this.byId.delete(s.id)
  }

  /** Применяет событие. false — номера не сошлись, состояние надо получить заново. */
  apply(e: RoomEvent): boolean {
    if (e.seq !== this.seq + 1) return false
    this.seq = e.seq
    if (e.t === 'begin') {
      let s = this.byId.get(e.id)
      if (s) {
        // Свой штрих получил место в общем порядке. Точки уже есть.
        this.confirm(s, e)
        this.pending = this.pending.filter((p) => p !== s)
      } else {
        s = this.received(e, false)
        this.byId.set(s.id, s)
        this.points += s.pts.length / 2
      }
      if (!this.undone.has(s)) this.strokes.push(s) // n только растёт
      return true
    }
    if (e.t !== 'append' && e.t !== 'end' && e.t !== 'undo') return true
    const s = this.byId.get(e.id)
    if (!s) return false
    switch (e.t) {
      case 'append':
        s.confirmed = e.from * 2 + e.pts.length
        if (s.pts.length < s.confirmed) this.resize(s, () => {
          const known = s.pts.length / 2 - e.from
          for (const v of e.w?.slice(known) ?? []) s.w.push(v)
          for (const v of e.pts.slice(known * 2)) s.pts.push(v)
        })
        break
      case 'end':
        // Сервер мог закончить штрих сам и не принять последние точки.
        this.resize(s, () => {
          s.pts.length = s.confirmed
          if (s.tool === 'pen') s.w.length = s.confirmed / 2
        })
        s.done = true
        break
      case 'undo':
        this.remove(s)
    }
    return true
  }

  private received(d: Omit<StrokeData, 'done'>, done: boolean): Stroke {
    const { n, id, user, tool, color, size, frame = 0, pts, w = [] } = d
    return { n, id, user, tool, color, size, frame, pts, w, done, mine: user === this.you, confirmed: pts.length }
  }

  private confirm(s: Stroke, d: Omit<StrokeData, 'done'> & { done?: boolean }): void {
    s.n = d.n
    s.user = d.user
    s.done = d.done ?? false
    s.confirmed = d.pts.length
  }

  /** Меняет точки и сохраняет верным счётчик комнаты. */
  private resize(s: Stroke, change: () => void): void {
    const before = s.pts.length
    change()
    if (!this.undone.has(s)) this.points += (s.pts.length - before) / 2
  }

  private take(s: Stroke): void {
    const i = this.strokes.lastIndexOf(s)
    if (i >= 0) {
      this.strokes.splice(i, 1)
      this.removed.push({ stroke: s, index: i })
    } else {
      this.pending = this.pending.filter((o) => o !== s)
    }
    this.points -= s.pts.length / 2
  }
}
