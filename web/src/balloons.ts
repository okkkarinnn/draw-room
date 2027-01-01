import { layoutOf, measure, weight } from './balloon.ts'
import { boxFor, cleanText, keepInside, keepTail, LEADING, MIN_SIDE, ROOM, round, tailReach } from './bubble.ts'
import { HEIGHT, HUES, MAX_TEXT, WIDTH, type BubbleData, type BubbleKind, type User } from './protocol.ts'
import type { EditEnd, Queue } from './queue.ts'
import type { Top } from './top.ts'
import type { Point, View } from './view.ts'

/** Наименьшее место под палец, CSS-пиксели. */
const TOUCH = 44
/** Меньше этого буквы в самом бабле не прочитать: поле ввода встаёт сверху экрана. */
const READABLE = 14
const RESTORE_MS = 5000

/** Нажатие, которым распоряжаются баблы, а не кисть. Точки в координатах холста. */
export interface Drag {
  move(p: Point): void
  drop(p: Point): void
  /** Лёг второй палец: всё возвращается как было. */
  cancel(): void
}
const NOTHING: Drag = { move() {}, drop() {}, cancel() {} }

interface Host {
  layer: HTMLElement
  /** Полоса «Бабл удалён». */
  undone: HTMLElement
  queue: Queue
  view: View
  top: Top
  user(id: number): User | undefined
  /** Баблы изменились. */
  changed(): void
  toast(text: string): void
  /** Вид бабла выбран или уже поставлен. */
  placing(kind: BubbleKind | null): void
}

const LAYER = `
  <div class="picked" hidden></div>
  <div class="tray" role="toolbar" aria-label="Бабл" hidden>
    <button type="button" class="write" aria-label="Изменить текст" title="Изменить текст"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6V4.5h14V6M12 4.5v15M9 19.500h6"/></svg></button>
    <button type="button" class="drop" aria-label="Удалить бабл" title="Удалить бабл"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6.500h16M9 6.500V4h6v2.500M6.500 6.500l1 13.500h9l1-13.500M10 10.500v6M14 10.500v6"/></svg></button>
  </div>
  <div class="grip tail" title="Потяни, чтобы направить хвостик" hidden><i></i></div>
  <div class="grip size" title="Потяни, чтобы изменить размер" hidden><i></i></div>
  <div class="editor" hidden><textarea rows="1" enterkeyhint="done" autocomplete="off" aria-label="Текст бабла"></textarea><output></output></div>`

/** Выбор, перетаскивание и правка баблов на экране. Состояние хранит Queue. */
export class Balloons {
  private readonly host: Host
  private readonly picked: HTMLElement
  private readonly tray: HTMLElement
  private readonly tail: HTMLElement
  private readonly size: HTMLElement
  private readonly editor: HTMLElement
  private readonly field: HTMLTextAreaElement
  private readonly count: HTMLOutputElement
  private readonly labels = new Map<string, HTMLElement>()
  private selected: string | null = null
  private editing: string | null = null
  private kind: BubbleKind | null = null
  private timer = 0

  constructor(host: Host) {
    this.host = host
    const { layer, queue } = host
    layer.innerHTML = LAYER
    const find = <T extends HTMLElement>(s: string) => layer.querySelector<T>(s)!
    this.picked = find('.picked')
    this.tray = find('.tray')
    this.tail = find('.tail')
    this.size = find('.size')
    this.editor = find('.editor')
    this.field = find('textarea')
    this.count = find('output')
    queue.onEditEnd = (why, id) => this.ended(why, id)

    find('.write').addEventListener('click', () => this.selected && this.edit(this.selected))
    find('.drop').addEventListener('click', () => this.remove())
    host.undone.querySelector('button')!.addEventListener('click', () => {
      if (queue.bubblesFull()) {
        host.toast('Вернуть бабл некуда: в комнате уже 60 баблов.')
        return
      }
      host.undone.hidden = true
      queue.restoreBubble()
      host.changed()
    })
    this.grip(this.tail, (b, [x, y]) => queue.place(b.id, {
      tail: [round(x - b.at[0], -WIDTH, WIDTH), round(y - b.at[1], -HEIGHT, HEIGHT)],
    }))
    this.grip(this.size, (b, [x, y]) => queue.place(b.id, {
      box: [round((x - b.at[0]) * 2, MIN_SIDE, WIDTH), round((y - b.at[1]) * 2, MIN_SIDE, HEIGHT)],
    }))
    const { field } = this
    field.addEventListener('input', (e) => this.typed((e as InputEvent).isComposing))
    field.addEventListener('compositionend', () => this.typed(false))
    field.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return
      e.preventDefault()
      this.finish()
    })
    // Окно могло просто потерять фокус: тогда поле остаётся активным.
    field.addEventListener('blur', () => document.activeElement !== field && this.finish())
    addEventListener('keydown', (e) => {
      if ((e.target as Element).closest?.('input, textarea, dialog')) return
      if (e.key === 'Escape') this.arm(null)
      if (e.key === 'Escape') this.release()
      if (e.key === 'Delete' && this.selected) this.remove()
    })
  }

  /** Следующее касание листа поставит бабл этого вида. */
  arm(kind: BubbleKind | null): void {
    this.kind = kind
    if (kind) this.release()
    this.host.placing(kind)
  }

  /** Снимает выбор. true — было что снимать. */
  release(): boolean {
    const had = this.selected !== null
    this.finish()
    this.select(null)
    return had
  }

  /** Ставят бабл или правят его: подсказка на пустом листе не нужна. */
  get busy(): boolean {
    return this.kind !== null
  }

  /** Есть ли бабл под точкой. */
  over(p: Point): boolean {
    return this.kind === null && this.hit(p, 0) !== undefined
  }

  /** Забирает нажатие себе. null — здесь рисует кисть. */
  grab(p: Point, touch: boolean): Drag | null {
    const { queue, view } = this.host
    if (this.kind) {
      const kind = this.kind
      return { ...NOTHING, drop: (at) => this.put(kind, at) }
    }
    const b = this.hit(p, touch ? TOUCH / 2 / view.k : 0)
    if (this.editing && b?.id !== this.editing) {
      this.finish()
      if (!b) return NOTHING // это касание только закончило правку
    }
    if (!b) return null
    const { id, at } = b
    const slack = (touch ? 8 : 4) / view.k
    let moved = false
    return {
      move: ([x, y]) => {
        if (!moved && Math.hypot(x - p[0], y - p[1]) < slack) return
        if (!moved) this.select(id)
        moved = true
        queue.place(id, { at: [round(at[0] + x - p[0], 0, WIDTH), round(at[1] + y - p[1], 0, HEIGHT)] })
        this.host.changed()
      },
      drop: () => {
        if (moved || this.editing === id) return
        if (this.selected === id) this.edit(id)
        else this.select(id)
      },
      cancel: () => {
        if (!moved) return
        queue.place(id, { at })
        this.host.changed()
      },
    }
  }

  /** Ставит всё на места после изменения вида или баблов. */
  refresh(): void {
    const { queue, view, top } = this.host
    const b = this.selected === null ? undefined : queue.bubble(this.selected)
    if (!b) this.selected = null
    const typing = this.editing !== null
    const pinned = typing && this.pinned
    top.silent = typing && !pinned ? this.editing : null
    this.picked.hidden = this.tail.hidden = this.size.hidden = !b
    this.tray.hidden = !b || typing
    this.editor.hidden = !typing
    this.label()
    if (!b) return
    const [x, y] = view.toScreen(b.at)
    const w = b.box[0] * view.k, h = b.box[1] * view.k
    put(this.picked, x - w / 2, y - h / 2)
    this.picked.style.width = `${w}px`
    this.picked.style.height = `${h}px`
    // Точка хвостика стоит за его концом, а точка размера за углом: палец не закрывает бабл.
    const [tx, ty] = b.tail
    const d = Math.hypot(tx, ty) || 1
    const out = tailReach(b.tail, b.box) > 1.05 ? 14 : TOUCH / 2
    const tail: Point = [x + tx * view.k + (tx / d) * out, y + ty * view.k + (ty / d) * out]
    let size: Point = [x + w / 2 + 12, y + h / 2 + 12]
    // Если точки сошлись, размер уступает место вбок.
    if (Math.abs(size[0] - tail[0]) < TOUCH && Math.abs(size[1] - tail[1]) < TOUCH) size = [tail[0] + TOUCH, size[1]]
    put(this.tail, ...this.onStage(tail))
    put(this.size, ...this.onStage(size))
    const above = y - h / 2 - (this.labels.has(b.id) ? 80 : 58) // над подписью «печатает»
    const below = Math.max(y + h / 2, tail[1], size[1]) + 28
    put(this.tray, Math.min(view.width - 100, Math.max(4, x - 48)), above >= 4 ? above : Math.min(view.height - 52, below))
    if (typing) this.arrange(b, x, y)
  }

  /** Связи с комнатой больше нет. */
  stop(): void {
    this.arm(null)
    this.release()
  }

  private onStage([x, y]: Point): Point {
    const { width, height } = this.host.view
    return [Math.min(width - 14, Math.max(14, x)), Math.min(height - 14, Math.max(14, y))]
  }

  private hit([x, y]: Point, slack: number): BubbleData | undefined {
    const inside = (b: BubbleData, a: number, c: number) => ((x - b.at[0]) / a) ** 2 + ((y - b.at[1]) / c) ** 2 <= 1.05
    const { bubbles } = this.host.queue
    return bubbles.findLast((b) => inside(b, b.box[0] / 2, b.box[1] / 2)) ??
      bubbles.findLast((b) => inside(b, Math.max(slack, b.box[0] / 2), Math.max(slack, b.box[1] / 2)))
  }

  private select(id: string | null): void {
    if (this.selected === id) return
    this.selected = id
    this.refresh()
  }

  private put(kind: BubbleKind, [x, y]: Point): void {
    const { queue, toast, changed } = this.host
    this.arm(null)
    if (queue.bubblesFull()) {
      toast('В комнате уже 60 баблов. Удали лишний, чтобы поставить новый.')
      return
    }
    const box = boxFor(kind, '', measure(kind))
    const at = keepInside([x, y], box)
    // Хвостик смотрит туда, где больше места.
    const tail: Point = [at[0] > WIDTH / 2 ? 40 : -40, at[1] > HEIGHT * 0.8 ? -84 : 84]
    const id = queue.addBubble(kind, at, box, tail)
    this.select(id)
    this.edit(id)
    changed()
  }

  private edit(id: string): void {
    const { queue, toast, user, view } = this.host
    const b = queue.bubble(id)
    if (!b) return
    if (b.lock && b.lock !== queue.board.you) {
      toast(`Здесь печатает ${user(b.lock)?.name ?? 'другой участник'}. Подвинуть бабл можно и сейчас.`)
      return
    }
    this.select(id)
    this.editing = id
    queue.edit(id)
    this.pinned = matchMedia('(pointer: coarse)').matches || layoutOf(b).size * view.k < READABLE
    this.editor.classList.toggle('pinned', this.pinned)
    this.field.value = b.text
    this.refresh()
    // Телефон показывает клавиатуру, только если фокус поставлен прямо в обработчике касания.
    this.field.focus({ preventScroll: true })
    this.field.setSelectionRange(b.text.length, b.text.length)
    this.host.changed()
  }
  private pinned = false

  private typed(composing: boolean): void {
    const { queue, changed } = this.host
    const id = this.editing
    const b = id && queue.bubble(id)
    if (!b) return
    const text = cleanText(this.field.value)
    // Пока слово набирают через подсказки, поле трогать нельзя.
    if (!composing && text !== this.field.value) {
      const at = this.field.selectionStart
      this.field.value = text
      this.field.setSelectionRange(at, at)
    }
    if (text === b.text) return
    if (b.fixed) queue.write(id, text)
    else {
      const box = boxFor(b.kind, text, measure(b.kind))
      const at = keepInside(b.at, box), tail = keepTail(b.kind, b.tail, b.box, box)
      queue.write(id, text, box)
      if (at[0] !== b.at[0] || at[1] !== b.at[1]) queue.place(id, { at })
      if (tail !== b.tail) queue.place(id, { tail })
    }
    changed()
  }

  /** Заканчивает правку по воле человека. */
  private finish(): void {
    if (this.editing === null) return
    this.editing = null
    this.host.queue.endEdit()
    this.closed()
  }

  private closed(): void {
    this.field.blur()
    this.refresh()
    this.host.changed()
  }

  private ended(why: EditEnd, id: string): void {
    const { toast, queue, user } = this.host
    const mine = this.editing === id
    if (mine) this.editing = null
    if (why === 'forked') toast('Пока текст отправлялся, бабл изменил другой. Твой вариант лежит рядом.')
    else if (why === 'busy' && mine) {
      const lock = queue.bubble(id)?.lock
      toast(`Здесь печатает ${(lock && user(lock)?.name) || 'другой участник'}.`)
    } else if (why === 'idle' && mine) toast('30 секунд без ввода: править текст снова может любой. Набранное сохранено.')
    if (mine) this.closed()
  }

  private remove(): void {
    const { queue, undone, changed } = this.host
    if (!this.selected) return
    const b = queue.bubble(this.selected)
    if (b?.lock && b.lock !== queue.board.you) {
      this.host.toast('Пока в бабле печатают, удалить его нельзя.')
      return
    }
    this.finish()
    queue.removeBubble(this.selected)
    this.select(null)
    undone.hidden = false
    clearTimeout(this.timer)
    this.timer = setTimeout(() => (undone.hidden = true), RESTORE_MS)
    changed()
  }

  /** Точка захвата: тянется сама по себе, холст об этом не знает. */
  private grip(el: HTMLElement, apply: (b: BubbleData, p: Point) => void): void {
    const { view, queue, changed } = this.host
    let pointer = -1
    let shift: Point = [0, 0]
    const at = (e: PointerEvent): Point => {
      const box = this.host.layer.getBoundingClientRect()
      return view.toBoard([e.clientX - box.left, e.clientY - box.top])
    }
    const target = (b: BubbleData): Point => el === this.tail
      ? [b.at[0] + b.tail[0], b.at[1] + b.tail[1]] : [b.at[0] + b.box[0] / 2, b.at[1] + b.box[1] / 2]
    const current = () => (this.selected ? queue.bubble(this.selected) : undefined)
    el.addEventListener('pointerdown', (e) => {
      const b = current()
      if (pointer >= 0 || e.button !== 0 || !b) return
      e.preventDefault() // поле ввода не теряет фокус
      pointer = e.pointerId
      el.setPointerCapture(pointer)
      const p = at(e), t = target(b)
      shift = [t[0] - p[0], t[1] - p[1]]
    })
    el.addEventListener('pointermove', (e) => {
      const b = current()
      if (e.pointerId !== pointer || !b) return
      const p = at(e)
      apply(b, [p[0] + shift[0], p[1] + shift[1]])
      changed()
    })
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      el.addEventListener(name, (e) => {
        if (e.pointerId === pointer) pointer = -1
      })
    }
  }

  /** Поле ввода: прямо в бабле или полосой сверху. */
  private arrange(b: BubbleData, x: number, y: number): void {
    const length = [...b.text].length
    this.count.textContent = length > MAX_TEXT - 30 ? `${length} из ${MAX_TEXT}` : ''
    const { style } = this.field
    if (this.pinned) {
      this.editor.style.transform = style.width = style.height = style.font = ''
      style.height = `${this.field.scrollHeight + 4}px`
      return
    }
    const { k } = this.host.view
    const { lines, size } = layoutOf(b)
    style.font = `${weight(b.kind)} ${size * k}px/${LEADING} 'Golos Text', system-ui, sans-serif`
    // Чуть шире, чем считает раскладка: перенос в поле не должен случиться раньше.
    style.width = `${b.box[0] * ROOM[b.kind][0] * k + 3}px`
    style.height = `${Math.max(1, lines.length) * size * LEADING * k}px`
    put(this.editor, x, y)
  }

  /** Подписи «Боря печатает» у чужих баблов. */
  private label(): void {
    const { queue, view, user, layer } = this.host
    const busy = new Set<string>()
    for (const b of queue.bubbles) {
      if (!b.lock || b.lock === queue.board.you) continue
      busy.add(b.id)
      let el = this.labels.get(b.id)
      if (!el) {
        el = document.createElement('div')
        el.className = 'typing'
        layer.prepend(el)
        this.labels.set(b.id, el)
      }
      const who = user(b.lock)
      const hue = HUES[(who?.hue ?? 0) % HUES.length]!
      const text = `${who?.name ?? 'Кто-то'} печатает`
      if (el.textContent !== text) el.textContent = text
      el.style.setProperty('--hue', hue.hex)
      el.classList.toggle('dark', !hue.ink)
      const [x, y] = view.toScreen([b.at[0], b.at[1] - b.box[1] / 2])
      put(el, x, Math.max(24, y))
    }
    for (const [id, el] of this.labels) {
      if (busy.has(id)) continue
      el.remove()
      this.labels.delete(id)
    }
  }
}

function put(el: HTMLElement, x: number, y: number): void {
  el.style.transform = `translate(${x}px,${y}px)`
}
