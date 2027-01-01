import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Board } from './board.ts'
import { placeLabel } from './cursors.ts'
import { randomName, trimName } from './identity.ts'
import { retryDelay } from './link.ts'
import { HUES, MAX_NAME, type BubbleData, type ClientMsg, type RejectReason, type RoomEvent, type StrokeData } from './protocol.ts'
import { Queue, type EditEnd, type StrokeOp } from './queue.ts'

/** Толщина в тестах равна x точки: так видно, что она не отстала. */
const xs = (pts: number[]) => pts.filter((_, i) => i % 2 === 0)

/** Модель сервера по разделу 6 протокола для одного участника с user = 1. */
class Model {
  strokes: StrokeData[] = []
  bubbles: BubbleData[] = []
  removed: (BubbleData | null)[] = []
  seq = 0
  n = 0
  limit = Infinity
  bubbleLimit = 60
  out: ((q: Queue) => void)[] = []

  private emit(e: Record<string, unknown>): void {
    const event = structuredClone({ ...e, seq: ++this.seq }) as unknown as RoomEvent
    this.out.push((q) => assert.ok(q.apply(event), `не применилось ${event.t}`))
  }
  private refuse(op: string, id: string, reason: RejectReason, user = 1): void {
    if (user !== 1) return
    this.out.push((q) => q.reject({ t: 'reject', op, id, reason }))
  }
  finish(s: StrokeData): void {
    s.done = true
    this.emit({ t: 'end', id: s.id })
  }
  foreign(id: string): void {
    const s: StrokeData = { n: ++this.n, id, user: 2, tool: 'pen', color: 0, size: 0, done: false, pts: [1, 1], w: [1] }
    this.strokes.push(s)
    this.emit({ t: 'begin', ...s })
    this.finish(s)
  }
  unlock(user: number): void {
    const b = this.bubbles.find((o) => o.lock === user)
    if (!b) return
    delete b.lock
    this.emit({ t: 'lock', user: 0, id: b.id })
  }
  /** Баблы по разделу 6. false — сообщение не о бабле. */
  bubble(m: ClientMsg, user = 1): boolean {
    switch (m.t) {
      case 'bubble': case 'restore': {
        const old = this.removed[user]
        if (this.bubbles.some((o) => o.id === m.id)) this.refuse(m.t, m.id, 'id_taken', user)
        else if (m.t === 'restore' && old?.id !== m.id) this.refuse(m.t, m.id, 'not_found', user)
        else if (this.bubbles.length >= this.bubbleLimit) this.refuse(m.t, m.id, 'bubbles_limit', user)
        else {
          const { id } = m
          const made = m.t === 'restore' ? old!
            : { n: ++this.n, id, author: user, kind: m.kind, at: m.at, box: m.box, tail: m.tail, text: m.text, by: user }
          if (m.t === 'restore') this.removed[user] = null
          this.bubbles.push(made)
          this.bubbles.sort((x, y) => x.n - y.n)
          this.emit({ ...made, t: m.t, user })
        }
        return true
      }
      case 'place': case 'lock': case 'unlock': case 'text': case 'remove': case 'undo': break
      default: return false
    }
    const b = this.bubbles.find((o) => o.id === m.id)
    if (!b) {
      if (m.t === 'undo') return false
      if (m.t !== 'unlock') this.refuse(m.t, m.id, 'not_found', user)
      return true
    }
    const touch = () => { if (b.author !== user) b.touched = true }
    const foreign = b.lock !== undefined && b.lock !== user
    switch (m.t) {
      case 'place':
        if (m.at) b.at = m.at
        if (m.tail) b.tail = m.tail
        if (m.box) [b.box, b.fixed] = [m.box, true]
        touch()
        this.emit({ ...m, user })
        break
      case 'lock':
        if (foreign) this.refuse('lock', m.id, 'busy', user)
        else if (b.lock !== user) {
          this.unlock(user)
          b.lock = user
          touch()
          this.emit({ t: 'lock', user, id: m.id })
        }
        break
      case 'unlock':
        if (b.lock === user) this.unlock(user)
        break
      case 'text':
        if (b.lock !== user) this.refuse('text', m.id, 'busy', user)
        else {
          b.text = m.text
          b.by = user
          if (m.box) b.box = m.box
          touch()
          this.emit({ ...m, user })
        }
        break
      case 'remove':
        if (foreign) this.refuse('remove', m.id, 'busy', user)
        else {
          this.bubbles = this.bubbles.filter((o) => o !== b)
          delete b.lock
          touch()
          this.removed[user] = b
          this.emit({ t: 'remove', user, id: m.id })
        }
        break
      case 'undo':
        if (b.touched) this.refuse('undo', m.id, 'changed', user)
        else if ([...this.strokes.filter((o) => o.user === 1), ...this.bubbles.filter((o) => o.author === 1 && !o.touched)].some((o) => o.n > b.n)) {
          this.refuse('undo', m.id, 'not_last', user)
        } else {
          this.bubbles = this.bubbles.filter((o) => o !== b)
          this.emit({ t: 'undo', id: m.id })
        }
    }
    return true
  }
  receive(m: ClientMsg): void {
    if (this.bubble(m)) return
    if (m.t !== 'begin' && m.t !== 'append' && m.t !== 'end' && m.t !== 'undo') return
    const s = this.strokes.find((o) => o.id === m.id)
    if (m.t === 'begin') {
      assert.equal(s, undefined, 'повторный begin: клиент видел снимок и не должен его слать')
      assert.ok(!this.strokes.some((o) => o.user === 1 && !o.done), 'два незаконченных штриха')
      if (this.strokes.length >= this.limit) return this.refuse('begin', m.id, 'strokes_limit')
      const made: StrokeData = { ...m, n: ++this.n, user: 1, done: false, pts: [...m.pts], w: [...m.w!] }
      this.strokes.push(made)
      return this.emit({ ...made, t: 'begin' })
    }
    if (m.t === 'undo') {
      if (!s) return this.refuse('undo', m.id, 'not_found')
      assert.equal(this.strokes.findLast((o) => o.user === 1), s, 'отмена не последнего')
      if (this.bubbles.some((o) => o.author === 1 && !o.touched && o.n > s.n)) return this.refuse('undo', m.id, 'not_last')
      this.strokes = this.strokes.filter((o) => o !== s)
      return this.emit({ t: 'undo', id: m.id })
    }
    if (!s || s.done) return
    if (m.t === 'end') return this.finish(s)
    assert.equal(m.from, s.pts.length / 2, 'точки идут подряд')
    s.pts.push(...m.pts)
    s.w!.push(...m.w!)
    this.emit(m)
  }
}

/** Клиент и модель с сетью, которую можно оборвать в любой момент. */
class World {
  model = new Model()
  wire: ClientMsg[] = []
  clock = 0
  queue = new Queue(new Board(), (m) => void this.wire.push(structuredClone(m)), () => this.clock)
  connect(): void {
    this.wire = []
    this.model.out = []
    this.model.unlock(1)
    this.model.out = []
    this.queue.load(this.model.seq, 1, structuredClone(this.model.strokes), structuredClone(this.model.bubbles))
  }
  cut(): void {
    this.queue.offline()
    this.wire = []
    this.model.out = []
  }
  /** Доставляет up сообщений на сервер и down событий обратно. */
  deliver(up = Infinity, down = Infinity): void {
    for (; up > 0 && this.wire.length; up--) this.model.receive(this.wire.shift()!)
    for (; down > 0 && this.model.out.length; down--) this.model.out.shift()!(this.queue)
  }
  settle(): void {
    for (let i = 0, quiet = 0; i < 1000 && quiet < 2; i++) {
      this.clock += 100
      this.queue.pump() // после ответа сервера бывает нужно отдать право на правку
      quiet = this.queue.size || this.wire.length || this.model.out.length ? 0 : quiet + 1
      this.deliver()
    }
    assert.equal(this.queue.size, 0, 'очередь не опустела')
  }
  same(): void {
    const mine = this.queue.board.strokes.map(({ n, id, tool, color, size, done, pts, w }) => ({ n, id, tool, color, size, done, pts, w }))
    const theirs = this.model.strokes.map(({ n, id, tool, color, size, done, pts, w }) => ({ n, id, tool, color, size, done, pts, w }))
    assert.deepEqual(mine, theirs)
    for (const s of mine) assert.deepEqual(s.w, xs(s.pts))
    assert.equal(this.queue.board.pending.length, 0)
    assert.deepEqual(this.queue.bubbles, this.model.bubbles)
  }
  draw(...pts: number[]): StrokeOp {
    const op = this.queue.start('pen', 1, 1, pts[0]!, pts[1]!, pts[0]!)
    for (let i = 2; i < pts.length; i += 2) this.queue.board.extend(op.stroke, pts[i]!, pts[i + 1]!, pts[i]!)
    op.ended = true
    return op
  }
}

const online = () => {
  const w = new World()
  w.connect()
  return w
}

test('штрихи, нарисованные без связи, уходят один раз и по порядку', () => {
  const w = online()
  w.cut()
  const a = w.draw(1, 1, 2, 2), b = w.draw(3, 3)
  assert.equal(w.queue.pump(), false)
  assert.deepEqual(w.wire, [])
  w.connect()
  w.settle()
  assert.deepEqual(w.model.strokes.map((s) => s.id), [a.stroke.id, b.stroke.id])
  w.same()
  w.cut()
  w.connect()
  w.queue.pump()
  assert.deepEqual(w.wire, [], 'подтверждённое повторно не отправляется')
})

test('обрыв посреди штриха: отправляется только недостающее', () => {
  const w = online()
  const op = w.queue.start('pen', 1, 1, 1, 1, 1)
  w.queue.board.extend(op.stroke, 2, 2, 2)
  w.queue.pump()
  w.deliver(Infinity, 0) // сервер получил, подтверждения пропали
  w.cut()
  w.queue.board.extend(op.stroke, 3, 3, 3)
  w.connect()
  w.queue.pump()
  assert.deepEqual(w.wire, [{ t: 'append', id: op.stroke.id, from: 2, pts: [3, 3], w: [3] }])
  op.ended = true
  w.settle()
  w.same()
})

test('автор вернулся позже минуты: остаток становится новым штрихом', () => {
  const w = online()
  const op = w.queue.start('pen', 1, 1, 1, 1, 1)
  w.queue.board.extend(op.stroke, 2, 2, 2)
  w.queue.pump()
  w.deliver()
  w.cut()
  w.queue.board.extend(op.stroke, 3, 3, 3)
  w.model.finish(w.model.strokes[0]!)
  w.connect()
  w.queue.board.extend(op.stroke, 4, 4, 4) // рисование продолжается
  op.ended = true
  w.settle()
  assert.deepEqual(w.model.strokes.map((s) => s.pts), [[1, 1, 2, 2], [2, 2, 3, 3, 4, 4]])
  w.same()
})

test('после перезагрузки забытый штрих заканчивается и отменяется', () => {
  const w = online()
  w.queue.start('pen', 1, 1, 1, 1, 1)
  w.queue.pump()
  w.deliver()
  w.queue = new Queue(new Board(), (m) => void w.wire.push(m), () => w.clock)
  w.connect()
  assert.ok(w.queue.canUndo())
  w.draw(5, 5)
  w.settle()
  assert.ok(w.model.strokes.every((s) => s.done))
  w.queue.undo()
  w.queue.undo()
  w.settle()
  assert.deepEqual(w.model.strokes, [])
  assert.equal(w.queue.canUndo(), false)
})

test('отмена убирает только свой штрих и не ждёт сервера', () => {
  const w = online()
  const a = w.draw(1, 1)
  w.settle()
  w.model.foreign('other')
  w.deliver()
  w.queue.undo()
  assert.deepEqual(w.queue.board.strokes.map((s) => s.id), ['other'])
  assert.equal(w.queue.canUndo(), false)
  w.settle()
  assert.ok(!w.model.strokes.some((s) => s.id === a.stroke.id))
  w.same()
})

test('отмена без связи: отправленный штрих отменяется на сервере, неотправленный не уходит', () => {
  const w = online()
  w.draw(1, 1)
  w.queue.pump()
  w.deliver(Infinity, 0)
  w.cut()
  w.draw(2, 2)
  w.queue.undo()
  w.queue.undo()
  const last = w.draw(3, 3)
  w.connect()
  assert.deepEqual(w.queue.board.strokes, [])
  w.settle()
  assert.deepEqual(w.model.strokes.map((s) => s.id), [last.stroke.id])
  w.same()
})

test('во время рисования отменять нельзя', () => {
  const w = online()
  w.draw(1, 1)
  const op = w.queue.start('pen', 0, 0, 2, 2, 2)
  assert.equal(w.queue.canUndo(), false)
  op.ended = true
  assert.equal(w.queue.canUndo(), true)
})

test('случайный штрих перед жестом не доходит до сервера', () => {
  const w = online()
  const op = w.queue.start('pen', 1, 1, 1, 1, 1)
  op.held = true
  w.queue.pump()
  assert.deepEqual(w.wire, [])
  w.queue.cancel(op)
  assert.equal(w.queue.pump(), false)
  assert.deepEqual(w.wire, [])
  w.same()
  // Если штрих успел уйти, он отменяется у всех.
  const late = w.queue.start('pen', 1, 1, 1, 1, 1)
  w.queue.pump()
  w.queue.cancel(late)
  w.settle()
  assert.deepEqual(w.model.strokes, [])
  w.same()
})

test('непринятый штрих исчезает, в том числе если его успели отменить', () => {
  const w = online()
  w.model.limit = 1
  w.draw(1, 1)
  w.settle()
  const op = w.draw(2, 2)
  w.settle()
  assert.ok(op.closed)
  w.same()
  w.draw(3, 3)
  w.queue.pump()
  w.queue.undo()
  w.settle()
  w.same()
})

test('после долгого рисования без связи частота не превышает серверную', () => {
  const w = online()
  w.cut()
  for (let i = 0; i < 300; i++) w.draw(i, i)
  w.connect()
  let tokens = 120
  let sent = 0
  for (let i = 0; i < 2000 && w.queue.size; i++) {
    w.clock += 33
    tokens = Math.min(120, tokens + 0.033 * 60)
    w.queue.pump()
    tokens -= w.wire.length
    sent += w.wire.length
    assert.ok(tokens >= 0, 'сервер закрыл бы соединение с 4429')
    w.deliver()
  }
  assert.equal(sent, 600)
  w.same()
})

test('случайные обрывы: списки всегда сходятся', () => {
  for (let seed = 1; seed <= 400; seed++) {
    let state = seed
    const random = (n: number) => {
      state = (state * 1103515245 + 12345) & 0x7fffffff
      return (state >> 8) % n
    }
    const w = online()
    let up = true
    let op: StrokeOp | null = null
    let foreign = 0
    for (let step = 0; step < 150; step++) {
      w.clock += 33
      if (op?.closed) op = null
      switch (random(10)) {
        case 0: case 1:
          if (!op) {
            const x = random(1600)
            op = w.queue.start('pen', random(8), random(3), x, random(1000), x)
          }
          break
        case 2: case 3: case 4:
          if (op) {
            const x = random(1600)
            w.queue.board.extend(op.stroke, x, random(1000), x)
          }
          break
        case 5:
          if (op) op.ended = true
          op = null
          break
        case 6:
          w.queue.undo()
          break
        case 7:
          w.model.foreign(`f${foreign++}`)
          if (!up) w.model.out = []
          break
        case 8:
          if (up) w.cut()
          else {
            const open = w.model.strokes.find((s) => s.user === 1 && !s.done)
            if (open && random(2)) w.model.finish(open) // прошла минута
            w.connect()
          }
          up = !up
          break
      }
      if (up) {
        w.queue.pump()
        w.deliver(random(4), random(6))
      }
    }
    if (op) op.ended = true
    if (!up) w.connect()
    w.settle()
    w.same()
  }
})

/** Бабл в тестах: место и размер значения не имеют. */
const put = (w: World, text = '') => w.queue.addBubble('speech', [100, 100], [110, 70], [0, 90], text)
/** Действие другого человека. */
const other = (w: World, m: ClientMsg) => void w.model.bubble(m, 2)
const ends = (w: World) => {
  const list: EditEnd[] = []
  w.queue.onEditEnd = (why) => void list.push(why)
  return list
}

test('бабл ставится, печатается и двигается без ожидания сервера', () => {
  const w = online()
  const id = put(w)
  w.queue.edit(id)
  w.queue.write(id, 'Сә')
  w.queue.write(id, 'Сәлем', [150, 70])
  w.queue.place(id, { at: [200, 200] })
  assert.deepEqual(w.queue.bubble(id)?.text, 'Сәлем')
  assert.deepEqual(w.queue.bubble(id)?.at, [200, 200])
  w.queue.pump()
  assert.deepEqual(w.wire.map((m) => m.t), ['bubble', 'lock'], 'текст ждёт права на правку')
  w.settle()
  assert.equal(w.model.bubbles[0]!.lock, 1)
  w.queue.endEdit()
  w.queue.pump()
  w.settle()
  assert.equal(w.model.bubbles[0]!.lock, undefined)
  assert.equal(w.model.bubbles[0]!.fixed, undefined)
  w.same()
})

test('пока бабл тянут, уходит только последнее место', () => {
  const w = online()
  const id = put(w)
  w.settle()
  for (let i = 0; i < 50; i++) w.queue.place(id, { at: [i, i] })
  w.queue.place(id, { box: [300, 200] })
  w.queue.pump()
  assert.deepEqual(w.wire, [{ t: 'place', id, at: [49, 49], box: [300, 200] }])
  w.settle()
  w.same()
})

test('без связи один двигает, другой печатает: сходится и то, и другое', () => {
  const w = online()
  const id = put(w, 'было')
  w.settle()
  w.cut()
  w.queue.place(id, { at: [500, 500] })
  other(w, { t: 'lock', id })
  other(w, { t: 'text', id, text: 'стало' })
  other(w, { t: 'place', id, at: [1, 1] })
  w.connect()
  w.settle()
  assert.deepEqual([w.model.bubbles[0]!.text, w.model.bubbles[0]!.at], ['стало', [500, 500]])
  w.same()
})

test('текст, набранный без связи, доходит', () => {
  const w = online()
  const id = put(w, 'было')
  w.settle()
  w.queue.edit(id)
  w.queue.write(id, 'печ')
  w.settle()
  w.cut()
  w.queue.write(id, 'печатаю')
  w.connect()
  w.settle()
  assert.equal(w.model.bubbles[0]!.text, 'печатаю')
  assert.equal(w.model.bubbles[0]!.lock, 1, 'правка продолжается')
  w.same()
})

test('текст изменил и другой: мой вариант ложится рядом', () => {
  for (const still of [false, true]) {
    const w = online()
    const end = ends(w)
    const id = put(w, 'было')
    w.settle()
    w.cut()
    w.queue.edit(id)
    w.queue.write(id, 'моё')
    other(w, { t: 'lock', id })
    other(w, { t: 'text', id, text: 'чужое' })
    if (!still) w.model.unlock(2)
    w.connect()
    w.settle()
    assert.deepEqual(w.model.bubbles.map((b) => b.text), ['чужое', 'моё'])
    assert.deepEqual(end, ['forked'])
    w.same()
  }
})

test('бабл удалили, пока я печатал без связи: текст остаётся', () => {
  const w = online()
  const id = put(w, 'было')
  w.settle()
  w.cut()
  w.queue.edit(id)
  w.queue.write(id, 'моё')
  other(w, { t: 'remove', id })
  w.connect()
  w.settle()
  assert.deepEqual(w.model.bubbles.map((b) => [b.text, b.at]), [['моё', [100, 100]]])
  w.same()
})

test('право занято или снято по времени: правка заканчивается, текст остаётся', () => {
  const w = online()
  const end = ends(w)
  const id = put(w)
  w.settle()
  other(w, { t: 'lock', id })
  w.queue.edit(id) // событие ещё не дошло
  w.queue.pump()
  w.settle()
  assert.deepEqual(end, ['busy'])
  w.model.unlock(2)
  w.settle()
  w.queue.edit(id)
  w.queue.write(id, 'текст')
  w.settle()
  w.model.unlock(1) // 30 секунд без ввода
  w.settle()
  assert.deepEqual(end, ['busy', 'idle'])
  // Текст, который был в пути, просит право снова и доходит.
  w.queue.edit(id)
  w.queue.pump()
  w.deliver()
  w.queue.write(id, 'текст и ещё')
  w.queue.pump()
  w.model.unlock(1)
  w.settle()
  assert.equal(w.model.bubbles[0]!.text, 'текст и ещё')
  assert.equal(w.model.bubbles[0]!.lock, undefined)
  w.same()
})

test('отмена чередует штрихи и баблы, но чужое изменение бабла не трогает', () => {
  const w = online()
  w.draw(1, 1)
  const first = put(w)
  w.draw(2, 2)
  const second = put(w)
  w.queue.undo() // ещё не отправлен
  assert.deepEqual(w.queue.bubbles.map((b) => b.id), [first])
  w.settle()
  w.queue.undo()
  w.queue.undo()
  assert.equal(w.queue.board.strokes.length, 1)
  assert.equal(w.queue.bubbles.length, 0)
  w.settle()
  w.same()
  assert.ok(!w.model.bubbles.some((b) => b.id === second))

  const third = put(w)
  w.settle()
  other(w, { t: 'place', id: third, at: [9, 9] })
  w.queue.undo() // о чужом действии ещё не знаем
  assert.equal(w.queue.bubbles.length, 0)
  w.settle()
  assert.deepEqual(w.queue.bubbles.map((b) => b.id), [third], 'сервер отказал, бабл вернулся')
  w.queue.undo()
  w.settle()
  assert.equal(w.model.strokes.length, 0)
  assert.equal(w.model.bubbles.length, 1)
  w.same()
})

test('удалённый бабл возвращается вместе с текстом, в том числе без связи', () => {
  for (const cut of [false, true]) {
    const w = online()
    const id = put(w)
    w.settle()
    w.queue.edit(id)
    w.queue.write(id, 'текст')
    if (cut) w.cut()
    w.queue.removeBubble(id)
    assert.equal(w.queue.bubbles.length, 0)
    if (!cut) w.settle()
    w.queue.restoreBubble()
    assert.equal(w.queue.bubble(id)?.text, 'текст')
    if (cut) w.connect()
    w.settle()
    assert.equal(w.model.bubbles[0]!.text, 'текст')
    w.same()
    w.queue.restoreBubble()
    assert.equal(w.queue.size, 0, 'второй раз возвращать нечего')
  }
})

test('61-й бабл не принят и исчезает', () => {
  const w = online()
  w.model.bubbleLimit = 1
  put(w)
  w.settle()
  const id = put(w)
  w.queue.edit(id)
  w.queue.write(id, 'лишний')
  w.settle()
  assert.equal(w.queue.bubbles.length, 1)
  w.same()
})

test('случайные обрывы и чужие действия: баблы и штрихи сходятся', () => {
  for (let seed = 1; seed <= 1500; seed++) {
    let state = seed
    const random = (n: number) => {
      state = (state * 1103515245 + 12345) & 0x7fffffff
      return (state >> 8) % n
    }
    const w = online()
    w.model.bubbleLimit = 6
    let editing: string | null = null
    w.queue.onEditEnd = () => (editing = null)
    let up = true
    let typed = 0
    for (let step = 0; step < 120; step++) {
      w.clock += 33
      const mine = w.queue.bubbles, all = w.model.bubbles
      const id = mine[random(mine.length || 1)]?.id
      const target = all[random(all.length || 1)]?.id
      switch (random(16)) {
        case 0: put(w); break
        case 1: w.draw(random(1600), random(1000)); break
        case 2: case 3: if (id) w.queue.place(id, { at: [step, 1] }); break
        case 4: if (id) w.queue.place(id, { box: [50 + step, 50] }); break
        case 5:
          if (id && !editing) w.queue.edit((editing = id))
          break
        case 6: case 7: if (editing) w.queue.write(editing, `я${typed++}`, [60 + step, 60]); break
        case 8: w.queue.endEdit(); editing = null; break
        case 9:
          if (id && random(2)) {
            if (id === editing) editing = null
            w.queue.removeBubble(id)
          }
          break
        case 10: w.queue.restoreBubble(); break
        case 11: w.queue.undo(); if (editing && !w.queue.bubble(editing)) editing = null; break
        case 12: case 13:
          if (target) {
            const kind = random(8)
            if (kind < 2) other(w, { t: 'place', id: target, at: [step, 2] })
            else if (kind < 4) other(w, { t: 'lock', id: target })
            else if (kind < 6) other(w, { t: 'text', id: target, text: `он${step}` })
            else if (kind === 6) w.model.unlock(1 + random(2))
            else other(w, { t: 'remove', id: target })
          } else if (w.model.removed[2]) other(w, { t: 'restore', id: w.model.removed[2].id })
          if (!up) w.model.out = []
          break
        case 14:
          if (up) w.cut()
          else w.connect()
          up = !up
          break
      }
      if (up) {
        w.queue.pump()
        w.deliver(random(4), random(6))
      }
    }
    w.queue.endEdit()
    w.model.unlock(2)
    if (!up) w.connect()
    w.settle()
    w.same()
    assert.ok(w.model.bubbles.every((b) => !b.lock), `seed ${seed}: право не отдано`)
  }
})

test('пауза растёт от половины секунды до десяти', () => {
  assert.equal(retryDelay(0, () => 0), 500)
  assert.equal(retryDelay(0, () => 1), 800)
  assert.equal(retryDelay(3, () => 0), 3200)
  assert.equal(retryDelay(50, () => 0), 5000)
  assert.equal(retryDelay(50, () => 1), 10_000)
})

test('подпись курсора не выходит за край', () => {
  const [w, h] = [120, 20]
  const edge = { left: 0, top: 0, right: 374, bottom: 234 }
  for (const x of [0, 1, 200, 370, 374]) {
    for (const y of [0, 100, 230, 234]) {
      const [lx, ly] = placeLabel([x, y], [w, h], edge)
      assert.ok(lx >= 0 && ly >= 0 && lx + w <= 374 && ly + h <= 234, `${x},${y}`)
    }
  }
})

test('имена и цвета курсоров', () => {
  for (let i = 0; i < 500; i++) assert.ok([...randomName()].length <= MAX_NAME)
  assert.equal(trimName('  Аня  '), 'Аня')
  assert.equal([...trimName('🙂'.repeat(30))].length, MAX_NAME)
  assert.equal(new Set(HUES.map((h) => h.hex)).size, 10)
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    }) as [number, number, number]
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  for (const { hex, ink } of HUES) {
    const [a, b] = [light(hex), light(ink ? '#14213D' : '#FFFFFF')].sort((x, y) => y - x) as [number, number]
    assert.ok((a + 0.05) / (b + 0.05) >= 4.5, `подпись на ${hex} плохо читается`)
  }
})
