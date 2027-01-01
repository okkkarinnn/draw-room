import type { Board, Stroke } from './board.ts'
import { keepInside } from './bubble.ts'
import {
  MAX_BUBBLES, MAX_MESSAGE_POINTS, randomId,
  type BubbleData, type BubbleEvent, type BubbleKind, type ClientMsg, type Placing,
  type RejectMsg, type RoomEvent, type StrokeData, type Tool,
} from './protocol.ts'

/** Свой штрих, который сервер ещё не подтвердил целиком. */
export interface StrokeOp {
  kind: 'stroke'
  /** После долгого обрыва штрих может смениться новым: см. load. */
  stroke: Stroke
  /** Пользователь поднял перо. */
  ended: boolean
  /** Отправлено точек в текущем соединении; 0 — begin ещё не отправлен. */
  sent: number
  endSent: boolean
  /** begin отправляли хотя бы раз: сервер мог его получить. */
  offered: boolean
  /**
   * Не отправлять: палец только что коснулся экрана, и это может оказаться
   * началом жеста двумя пальцами.
   */
  held: boolean
  /** Штрих закончен или отклонён, дорисовывать его нельзя. */
  closed: boolean
}

/** Команда из одного сообщения: отмена или завершение забытого штриха. */
type SimpleOp =
  | { kind: 'undo'; id: string; sent: boolean }
  | { kind: 'end'; id: string; sent: boolean }

/** Действия с баблами. На каждое сервер отвечает событием или отказом. */
interface TextOp {
  kind: 'text'
  id: string
  sent: boolean
  text: string
  box: Pair | undefined
  /** Текст, с которого началась правка: по нему видно, что его менял кто-то ещё. */
  base: string
  /** Бабл на момент правки: пригодится, если его удалят. */
  seen: BubbleData
}
type BubbleOp =
  | { kind: 'bubble'; id: string; sent: boolean; offered: boolean; data: BubbleData }
  | { kind: 'place'; id: string; sent: boolean; change: Placing }
  | TextOp
  | { kind: 'remove'; id: string; sent: boolean }
  | { kind: 'restore'; id: string; sent: boolean; data: BubbleData }

type Pair = [number, number]
type Op = StrokeOp | SimpleOp | BubbleOp
const isBubble = (op: Op): op is BubbleOp => op.kind !== 'stroke' && op.kind !== 'undo' && op.kind !== 'end'

/**
 * Почему закончилась правка текста:
 * busy — печатает другой, idle — долго не было ввода, gone — бабл удалили,
 * stale — текст уже другой, forked — набранное стало новым баблом рядом.
 */
export type EditEnd = 'busy' | 'idle' | 'gone' | 'stale' | 'forked'

/** Меньше серверных 60 в секунду и запаса 120: остаётся место на задержки сети. */
const RATE = 50
const BURST = 60

/**
 * Свои действия по порядку. Каждое хранится, пока сервер его не подтвердит.
 * Правила повтора после обрыва: docs/protocol.md, раздел 8.
 */
export class Queue {
  readonly board: Board
  private ops: Op[] = []
  /** Баблы, какими их знает сервер. */
  private server = new Map<string, BubbleData>()
  private view: BubbleData[] | null = null
  /** Чей текст сейчас правят на этой странице и каким он был вначале. */
  private editing: string | null = null
  private base = ''
  /** Право на правку: просьба и отказ от него, на которые сервер ещё не ответил. */
  private asked: string | null = null
  private unlocking: string | null = null
  /** Последний удалённый здесь бабл. local — сервер о нём и не знал. */
  private removed: { data: BubbleData; local: boolean } | null = null
  /** Правка закончилась не по воле человека. */
  onEditEnd: (why: EditEnd, id: string) => void = () => {}
  private online = false
  private tokens = BURST
  private refilled = 0
  private readonly transmit: (m: ClientMsg) => void
  private readonly now: () => number

  constructor(board: Board, transmit: (m: ClientMsg) => void, now: () => number = () => performance.now()) {
    this.board = board
    this.transmit = transmit
    this.now = now
  }

  /** Есть ли действия, о которых сервер ещё не ответил. */
  get size(): number {
    return this.ops.length
  }

  start(tool: Tool, color: number, size: number, x: number, y: number, w: number, frame = 0): StrokeOp {
    const op: StrokeOp = {
      kind: 'stroke', stroke: this.board.start(tool, color, size, [x, y], [w], frame),
      ended: false, sent: 0, endSent: false, offered: false, held: false, closed: false,
    }
    this.ops.push(op)
    return op
  }

  private drawing(): boolean {
    const last = this.ops.at(-1)
    return last?.kind === 'stroke' && !last.ended
  }

  canUndo(): boolean {
    return !this.drawing() && this.last() !== undefined
  }

  /** Последнее, что я добавил: штрих или бабл, который другие не трогали. */
  private last(): Stroke | BubbleData | undefined {
    // Чему сервер ещё не дал номер, то новее всего.
    for (const op of this.ops.toReversed()) {
      if (op.kind === 'stroke' && op.stroke.n === null) return op.stroke
      if (op.kind === 'bubble') {
        const b = this.bubble(op.id)
        if (b) return b
      }
    }
    const s = this.board.strokes.findLast((s) => s.mine)
    const b = this.bubbles.findLast((b) => b.author === this.board.you && !b.touched)
    return s && b ? (s.n! > b.n ? s : b) : s ?? b
  }

  /** Отменяет последнее своё. На экране оно исчезает сразу. */
  undo(): void {
    if (!this.canUndo()) return
    const target = this.last()!
    if ('author' in target) {
      const local = this.forgetLocal(target.id)
      if (!local) {
        this.ops = this.ops.filter((o) => !isBubble(o) || o.id !== target.id || o.sent)
        this.push({ kind: 'undo', id: target.id, sent: false })
      }
      if (this.editing === target.id) this.editing = null
      return
    }
    this.erase(target, this.ops.find((o): o is StrokeOp => o.kind === 'stroke' && o.stroke === target))
  }

  /** Убирает штрих, который ещё рисуют: он оказался случайным. */
  cancel(op: StrokeOp): void {
    if (!op.closed) this.erase(op.stroke, op)
  }

  private erase(s: Stroke, op: StrokeOp | undefined): void {
    if (op) this.drop(op) // остаток точек уже не нужен
    if (op && !op.offered) {
      this.board.remove(s) // сервер о нём не знает
      return
    }
    this.board.hide(s)
    this.ops.push({ kind: 'undo', id: s.id, sent: false })
  }

  offline(): void {
    this.online = false
    this.asked = this.unlocking = null
  }

  /** Сверяет очередь со снимком и готовит к отправке то, чего на сервере нет. */
  load(seq: number, you: number, list: StrokeData[], bubbles: BubbleData[] = []): void {
    const known = new Map(list.map((d) => [d.id, d]))
    const keep: Op[] = []
    const local: Stroke[] = []
    const undone = new Set<string>()
    this.server = new Map(bubbles.map((b) => [b.id, b]))
    for (const b of bubbles) this.numbered(b)
    this.asked = this.unlocking = null
    const alive = new Set(this.server.keys())
    const forks: TextOp[] = []
    for (const [i, op] of this.ops.entries()) {
      if (op.kind === 'end') continue // добавится ниже, если ещё нужен
      if (isBubble(op)) {
        const later = this.ops.slice(i + 1)
        if (later.some((o) => o.kind === 'undo' && o.id === op.id)) continue
        op.sent = false
        const here = alive.has(op.id)
        if (op.kind === 'bubble' || op.kind === 'restore') {
          if (here) continue
          if (op.kind === 'bubble') op.data.author = you
          alive.add(op.id)
        } else if (op.kind === 'text') {
          const next = later.find((o): o is TextOp => o.kind === 'text' && o.id === op.id)
          if (next) {
            next.base = op.base // нужен только последний текст
            continue
          }
          if (!here && later.some((o) => o.kind === 'remove' && o.id === op.id)) continue // удалил я сам
          if (!here || this.lost(op)) {
            forks.push(op)
            continue
          }
        } else if (!here) continue
        else if (op.kind === 'remove') alive.delete(op.id)
        keep.push(op)
        continue
      }
      if (op.kind === 'undo') {
        if (!known.has(op.id) && !this.server.has(op.id)) continue
        undone.add(op.id)
        op.sent = false
        keep.push(op)
        continue
      }
      const server = known.get(op.stroke.id)
      const count = server ? server.pts.length / 2 : 0
      op.sent = count
      op.endSent = false
      if (server?.done) {
        const s = op.stroke
        if (op.ended && s.pts.length <= server.pts.length) {
          op.closed = true
          continue
        }
        // Сервер закончил штрих без нас. Остаток, начиная с последней
        // подтверждённой точки, становится новым штрихом.
        op.stroke = this.board.start(s.tool, s.color, s.size, s.pts.slice((count - 1) * 2), s.w.slice(count - 1), s.frame)
        op.sent = 0
        op.offered = false
      }
      local.push(op.stroke)
      keep.push(op)
    }
    const mine = new Set([...local.map((s) => s.id), ...undone])
    // Свой незаконченный штрих, о котором страница не помнит: её перезагрузили.
    const forgotten = list
      .filter((d) => d.user === you && !d.done && !mine.has(d.id))
      .map((d): SimpleOp => ({ kind: 'end', id: d.id, sent: false }))
    this.ops = [...forgotten, ...keep]
    this.board.load(seq, you, list, local, undone)
    this.view = null
    this.online = true
    for (const op of forks) this.fork(op)
    const id = this.editing
    if (id && !this.bubble(id)) this.stopEdit('gone')
    else if (id && !this.unsent(id)) {
      const b = this.server.get(id)
      if (b?.lock) this.stopEdit('busy')
      else if (b && b.by !== you && b.text !== this.base) this.stopEdit('stale')
    }
  }

  apply(e: RoomEvent): boolean {
    if (e.t === 'undo' && this.server.has(e.id)) {
      // Для списка штрихов это событие не о нём.
      if (!this.board.apply({ t: 'remove', seq: e.seq, user: 0, id: e.id })) return false
      this.forgetServer(e.id)
      if (this.editing === e.id) this.stopEdit('gone')
      const op = this.ops.find((o) => o.kind === 'undo' && o.id === e.id)
      if (op) this.drop(op)
      return true
    }
    if (!this.board.apply(e)) return false
    switch (e.t) {
      case 'bubble': case 'restore': case 'place': case 'text': case 'lock': case 'remove':
        return this.applyBubble(e)
    }
    if (e.t === 'end' || e.t === 'undo') {
      const op = this.ops.find((o) => (o.kind === 'stroke' ? o.stroke.id === e.id && e.t === 'end' : o.id === e.id && o.kind === e.t))
      if (op) this.drop(op)
    }
    return true
  }

  /** Отказ сервера. true — с экрана исчез штрих, который не был принят. */
  reject(m: RejectMsg): boolean {
    if (m.op === 'lock') {
      this.asked = null
      const op = this.unsent(m.id)
      if (op) this.fork(op)
      else if (this.editing === m.id) this.stopEdit(m.reason === 'busy' ? 'busy' : 'gone')
      return false
    }
    const refused = this.ops.find((o): o is BubbleOp => isBubble(o) && o.kind === m.op && o.id === m.id && o.sent)
    if (refused) {
      this.view = null
      if (refused.kind === 'text' && m.reason === 'busy') {
        // Право сняли раньше, чем текст дошёл. Попросим снова, если нет текста новее.
        const newer = this.ops.findLast((o): o is TextOp => o.kind === 'text' && o.id === m.id)!
        if (newer === refused) refused.sent = false
        else {
          newer.base = refused.base
          this.drop(refused)
        }
      } else if (refused.kind === 'text') this.fork(refused)
      else this.drop(refused)
      if (refused.kind === 'bubble') {
        this.ops = this.ops.filter((o) => !isBubble(o) || o.id !== m.id || o.sent)
        if (this.editing === m.id) this.stopEdit('gone')
      }
      return false
    }
    if (m.op === 'undo' || m.op === 'end') {
      const op = this.ops.find((o) => o.kind !== 'stroke' && o.kind === m.op && o.id === m.id)
      if (op) this.drop(op)
      const s = this.board.get(m.id)
      if (m.op === 'undo' && m.reason === 'not_found') {
        if (s) this.board.remove(s)
      } else if (m.op === 'undo') this.board.restore(m.id)
      return false
    }
    const s = this.board.get(m.id)
    if (m.op !== 'begin' || !s || s.n !== null) return false
    const op = this.ops.find((o) => o.kind === 'stroke' && o.stroke === s)
    if (!op) return false // уже отменён, отказ на undo придёт следом
    this.drop(op)
    this.board.remove(s)
    return true
  }

  /** Отправляет накопленное в порядке очереди. true — осталось ещё. */
  pump(): boolean {
    if (!this.online) return false
    for (const op of this.ops) {
      if (isBubble(op)) {
        if (op.sent) continue
        if (op.kind === 'text' && this.server.get(op.id)?.lock !== this.board.you) {
          return this.ask(op.id) // продолжим, когда придёт ответ
        }
        if (!this.send(message(op))) return true
        op.sent = true
        if (op.kind === 'bubble') op.offered = true
        continue
      }
      if (op.kind !== 'stroke') {
        if (op.sent) continue
        if (!this.send({ t: op.kind, id: op.id })) return true
        op.sent = true
        continue
      }
      if (op.held) return false
      const { id, tool, color, size, frame, pts, w } = op.stroke
      const count = pts.length / 2
      while (op.sent < count) {
        const to = Math.min(count, op.sent + MAX_MESSAGE_POINTS)
        const part = pts.slice(op.sent * 2, to * 2)
        const m: ClientMsg = op.sent === 0
          ? { t: 'begin', id, tool, color, size, pts: part }
          : { t: 'append', id, from: op.sent, pts: part }
        if (m.t === 'begin' && frame) m.frame = frame
        if (tool === 'pen') m.w = w.slice(op.sent, to)
        if (!this.send(m)) return true
        op.offered = true
        op.sent = to
      }
      if (op.ended && !op.endSent) {
        if (!this.send({ t: 'end', id })) return true
        op.endSent = true
      }
    }
    return this.settleLock()
  }

  // Баблы

  /** Баблы, какими их видит человек: поверх сервера лежат ещё не подтверждённые действия. */
  get bubbles(): readonly BubbleData[] {
    if (this.view) return this.view
    const all = new Map([...this.server].map(([id, b]) => [id, { ...b }]))
    let fresh = 1e9
    for (const op of this.ops) {
      if (op.kind === 'bubble' || op.kind === 'restore') {
        if (!all.has(op.id)) all.set(op.id, { ...op.data, n: op.kind === 'bubble' ? fresh++ : op.data.n })
        continue
      }
      if (op.kind === 'undo' || op.kind === 'remove') {
        all.delete(op.id)
        continue
      }
      const b = isBubble(op) && all.get(op.id)
      if (!b) continue
      if (op.kind === 'place') merge(b, op.change)
      if (op.kind === 'text') {
        b.text = op.text
        if (op.box) b.box = op.box
      }
    }
    return (this.view = [...all.values()].sort((a, b) => a.n - b.n))
  }

  bubble(id: string): BubbleData | undefined {
    return this.bubbles.find((b) => b.id === id)
  }

  bubblesFull(): boolean {
    return this.bubbles.length >= MAX_BUBBLES
  }

  addBubble(kind: BubbleKind, at: Pair, box: Pair, tail: Pair, text = ''): string {
    const id = randomId()
    const data: BubbleData = { n: 0, id, author: this.board.you, kind, at, box, tail, text }
    this.push({ kind: 'bubble', id, sent: false, offered: false, data })
    return id
  }

  /** Двигает бабл, меняет размер или хвостик. */
  place(id: string, change: Placing): void {
    if (!this.bubble(id)) return
    const last = this.newest(id)
    if (last?.kind === 'place' && !last.sent) {
      Object.assign(last.change, change) // пока бабл тянут, важно только последнее место
      this.view = null
    } else this.push({ kind: 'place', id, sent: false, change: { ...change } })
  }

  /** Начинает правку текста: сервер разрешает её одному человеку. */
  edit(id: string): void {
    this.editing = id
    this.base = this.bubble(id)?.text ?? ''
  }

  /** Заканчивает правку. Право вернётся, когда уйдёт весь текст. */
  endEdit(): void {
    this.editing = null
  }

  write(id: string, text: string, box?: Pair): void {
    const seen = this.bubble(id)
    if (!seen) return
    const last = this.newest(id)
    if (last?.kind === 'text' && !last.sent) {
      last.text = text
      last.box = box
      this.view = null
    } else this.push({ kind: 'text', id, sent: false, text, box, base: this.base, seen })
  }

  removeBubble(id: string): void {
    const data = this.bubble(id)
    if (!data) return
    if (this.editing === id) this.editing = null
    const local = this.forgetLocal(id)
    delete data.lock
    this.removed = { data, local }
    if (!local) this.push({ kind: 'remove', id, sent: false })
  }

  /** Возвращает бабл, удалённый последним. */
  restoreBubble(): void {
    const gone = this.removed
    this.removed = null
    if (!gone || this.bubble(gone.data.id)) return
    const { data } = gone
    if (!gone.local) {
      this.push({ kind: 'restore', id: data.id, sent: false, data })
      return
    }
    this.push({ kind: 'bubble', id: data.id, sent: false, offered: false, data })
    if (data.fixed) this.place(data.id, { box: data.box })
  }

  private push(op: Op): void {
    this.ops.push(op)
    this.view = null
  }

  private newest(id: string): BubbleOp | undefined {
    return this.ops.findLast((o): o is BubbleOp => o.kind !== 'stroke' && o.id === id && isBubble(o))
  }

  /** Неотправленный текст бабла. */
  private unsent(id: string): TextOp | undefined {
    return this.ops.find((o): o is TextOp => o.kind === 'text' && o.id === id && !o.sent)
  }

  /** Убирает бабл, о котором сервер не знает. false — знает. */
  private forgetLocal(id: string): boolean {
    const made = this.ops.find((o) => o.kind === 'bubble' && o.id === id)
    if (made?.kind !== 'bubble' || made.offered) return false
    this.ops = this.ops.filter((o) => !isBubble(o) || o.id !== id)
    this.view = null
    return true
  }

  private numbered({ id, n }: BubbleData): void {
    for (const o of this.ops) if (o.kind === 'restore' && o.id === id) o.data.n = n
    if (this.removed?.data.id === id) this.removed.data.n = n
  }

  private forgetServer(id: string): void {
    this.server.delete(id)
    this.view = null
    if (this.unlocking === id) this.unlocking = null // право исчезло вместе с баблом
  }

  private applyBubble(e: BubbleEvent): boolean {
    this.view = null
    const { you } = this.board
    if (e.t === 'bubble' || e.t === 'restore') {
      const { t: _, seq: _seq, user: _user, ...data } = e
      this.server.set(e.id, data)
      // Бабл могли удалить и вернуть раньше, чем узнали его номер.
      this.numbered(e)
    } else {
      const b = this.server.get(e.id)
      if (!b) return false
      if (e.user && e.user !== b.author) b.touched = true
      switch (e.t) {
        case 'place':
          merge(b, e)
          break
        case 'text':
          b.text = e.text
          b.by = e.user
          if (e.box) b.box = e.box
          break
        case 'lock':
          if (e.user) b.lock = e.user
          else delete b.lock
          break
        case 'remove':
          this.forgetServer(e.id)
      }
    }
    if (e.user === you) {
      const op = this.ops.find((o) => o.kind === e.t && isBubble(o) && o.id === e.id && o.sent)
      if (op) this.drop(op)
    }
    if (e.t === 'lock') this.locked(e.id, e.user)
    else if (e.t === 'remove' && this.editing === e.id) this.stopEdit('gone')
    return true
  }

  /** Право на правку досталось user; 0 — свободно. */
  private locked(id: string, user: number): void {
    if (user === this.board.you) {
      this.asked = null
      const op = this.unsent(id)
      if (op) {
        if (this.lost(op)) this.fork(op)
      } else if (id === this.editing) {
        const b = this.server.get(id)!
        if (b.by !== user && b.text !== this.base) this.stopEdit('stale')
      }
      return
    }
    if (this.unlocking === id) {
      this.unlocking = null
      return
    }
    // Недописанное само попросит право ещё раз.
    if (this.editing === id && this.asked !== id) this.stopEdit(user ? 'busy' : 'idle')
  }

  /** Пока текст ждал отправки, его изменил или правит другой. */
  private lost(op: TextOp): boolean {
    const b = this.server.get(op.id)
    if (!b) return false
    const { you } = this.board
    return (b.lock !== undefined && b.lock !== you) || (b.by !== you && b.text !== op.base)
  }

  /** Набранное не пропадает: становится новым баблом рядом или на месте удалённого. */
  private fork(op: TextOp): void {
    const now = this.server.get(op.id)
    this.ops = this.ops.filter((o) => o.kind !== 'text' || o.id !== op.id)
    this.view = null
    if (this.editing === op.id) this.editing = null
    if (op.text.trim() && op.text !== now?.text) {
      const { kind, at, box, tail, fixed } = { ...op.seen, ...now, box: op.box ?? op.seen.box }
      const shift = now ? 48 : 0
      const id = this.addBubble(kind, keepInside([at[0] + shift, at[1] + shift], box), box, tail, op.text)
      if (fixed) this.place(id, { box })
      this.onEditEnd('forked', op.id)
    } else this.onEditEnd('gone', op.id)
  }

  private stopEdit(why: EditEnd): void {
    const id = this.editing!
    this.editing = null
    this.onEditEnd(why, id)
  }

  /** Просит право на правку. true — не вышло из-за частоты. */
  private ask(id: string): boolean {
    if (this.asked) return false // сначала дождёмся ответа на прошлую просьбу
    if (!this.send({ t: 'lock', id })) return true
    this.asked = id
    return false
  }

  /** Держит право только на тот бабл, который сейчас правят. */
  private settleLock(): boolean {
    const { you } = this.board
    const held = [...this.server.values()].find((b) => b.lock === you)?.id
    if (this.editing) {
      return held === this.editing && this.unlocking !== held ? false : this.unlocking ? false : this.ask(this.editing)
    }
    if (!held || this.unlocking || this.asked || this.ops.some((o) => o.kind === 'text' && o.id === held)) return false
    if (!this.send({ t: 'unlock', id: held })) return true
    this.unlocking = held
    return false
  }

  /** Отправляет сообщение, если позволяет частота. */
  send(m: ClientMsg): boolean {
    if (!this.online) return false
    const now = this.now()
    this.tokens = Math.min(BURST, this.tokens + ((now - this.refilled) / 1000) * RATE)
    this.refilled = now
    if (this.tokens < 1) return false
    this.tokens--
    this.transmit(m)
    return true
  }

  private drop(op: Op): void {
    if (op.kind === 'stroke') op.closed = true
    this.ops = this.ops.filter((o) => o !== op)
    this.view = null
  }
}

/** Принимает новое место. Размер, заданный так, выбран вручную. */
function merge(b: BubbleData, { at, box, tail }: Placing): void {
  if (at) b.at = at
  if (tail) b.tail = tail
  if (box) {
    b.box = box
    b.fixed = true
  }
}

function message(op: BubbleOp): ClientMsg {
  const { id } = op
  switch (op.kind) {
    case 'bubble': {
      const { kind, at, box, tail, text } = op.data
      return { t: 'bubble', id, kind, at, box, tail, text }
    }
    case 'place':
      return { t: 'place', id, ...op.change }
    case 'text':
      return op.box ? { t: 'text', id, text: op.text, box: op.box } : { t: 'text', id, text: op.text }
    default:
      return { t: op.kind, id }
  }
}

