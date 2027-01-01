import { HUES, type User } from './protocol.ts'
import type { Point, Rect, View } from './view.ts'

const IDLE_MS = 3000
/** За это время курсор проходит около двух третей пути до новой точки. */
const EASE_MS = 55
const GAP = 14
const EDGE = 3

export const ARROW = '<svg viewBox="0 0 20 20"><path d="M2 2l5.5 15 3-6.5 6.5-3z"/></svg>'

interface Cursor {
  el: HTMLElement
  tip: SVGElement
  label: HTMLElement
  size: [number, number] // подпись, CSS-пиксели
  at: [number, number]
  target: [number, number]
  visible: boolean
  idle: number
}

/** Место подписи: справа снизу от курсора, у края — с другой стороны. */
export function placeLabel(
  [x, y]: Point, [w, h]: Point, edge: Rect,
): Point {
  const side = (at: number, size: number, from: number, to: number) => {
    const after = at + GAP
    const place = after + size > to - EDGE ? at - GAP - size : after
    return Math.max(from + EDGE, Math.min(place, to - EDGE - size))
  }
  return [side(x, w, edge.left, edge.right), side(y, h, edge.top, edge.bottom)]
}

/** Чужие курсоры поверх холста. Указатель их не замечает. */
export class Cursors {
  private readonly layer: HTMLElement
  private readonly view: View
  private readonly all = new Map<number, Cursor>()
  private frame = 0
  private previous = 0

  constructor(layer: HTMLElement, view: View) {
    this.layer = layer
    this.view = view
  }

  move(user: User, x: number, y: number): void {
    const c = this.all.get(user.user) ?? this.create(user)
    if (c.visible && c.target[0] === x && c.target[1] === y) return
    c.target = [x, y]
    if (!c.visible) {
      c.at = [x, y] // появляется сразу на месте, а не прилетает издалека
      c.visible = true
      c.el.classList.add('shown')
    }
    clearTimeout(c.idle)
    c.idle = setTimeout(() => this.hide(user.user), IDLE_MS)
    this.schedule()
  }

  hide(user: number): void {
    const c = this.all.get(user)
    if (!c) return
    clearTimeout(c.idle)
    c.visible = false
    c.el.classList.remove('shown')
  }

  remove(user: number): void {
    this.hide(user)
    this.all.get(user)?.el.remove()
    this.all.delete(user)
  }

  clear(): void {
    for (const user of [...this.all.keys()]) this.remove(user)
  }

  rename(user: User): void {
    const c = this.all.get(user.user)
    if (c) this.setName(c, user.name)
  }

  /** Вид изменился: курсоры надо переставить. */
  refresh(): void {
    if (this.all.size) this.schedule()
  }

  private create(user: User): Cursor {
    const el = document.createElement('div')
    el.className = 'cursor'
    el.innerHTML = `${ARROW}<span></span>`
    const hue = HUES[user.hue % HUES.length]!
    el.style.setProperty('--hue', hue.hex)
    el.classList.toggle('dark', !hue.ink)
    this.layer.append(el)
    const c: Cursor = {
      el, tip: el.querySelector('svg')!, label: el.querySelector('span')!, size: [0, 0], at: [0, 0], target: [0, 0], visible: false, idle: 0,
    }
    this.setName(c, user.name)
    this.all.set(user.user, c)
    return c
  }

  private setName(c: Cursor, name: string): void {
    c.label.textContent = name
    c.size = [c.label.offsetWidth, c.label.offsetHeight]
    this.schedule()
  }

  private schedule(): void {
    if (this.frame) return
    this.previous = performance.now()
    this.frame = requestAnimationFrame((now) => this.step(now))
  }

  private step(now: number): void {
    const part = 1 - Math.exp(-Math.max(0, now - this.previous) / EASE_MS)
    this.previous = now
    const edge = this.view.visible()
    let moving = false
    for (const c of this.all.values()) {
      if (!c.visible) continue
      const dx = c.target[0] - c.at[0], dy = c.target[1] - c.at[1]
      if (Math.hypot(dx, dy) < 0.5) c.at = [...c.target]
      else {
        c.at = [c.at[0] + dx * part, c.at[1] + dy * part]
        moving = true
      }
      const [x, y] = this.view.toScreen(c.at)
      // При увеличении чужой курсор может быть за пределами видимого.
      const away = x < edge.left - 1 || y < edge.top - 1 || x > edge.right + 1 || y > edge.bottom + 1
      c.el.classList.toggle('away', away)
      const [lx, ly] = placeLabel([x, y], c.size, edge)
      c.tip.style.transform = `translate(${x}px,${y}px)`
      c.label.style.transform = `translate(${lx}px,${ly}px)`
    }
    this.frame = moving ? requestAnimationFrame((t) => this.step(t)) : 0
  }
}
