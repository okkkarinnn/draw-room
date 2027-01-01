import { ARROW } from './cursors.ts'

/** Кто чертит: 0 — Аня, контур тушью; 1 — Боря, цвет. */
type Hand = 0 | 1
interface Line {
  hand: Hand
  d: string
  color: string
  width: number
  /** Длительность, мс. */
  time: number
  /** Сдвиг и масштаб: один и тот же герой стоит в разных кадрах. */
  at?: string
}

const INK = '#14213D', TEAL = '#1FA6A0', ORANGE = '#FF7A2F', YELLOW = '#FFC93C', BLUE = '#2F6FDE', RED = '#D7263D'

const ink = (d: string, time: number, width = 6, at?: string): Line => ({ hand: 0, color: INK, d, time, width, at })
const paint = (color: string, d: string, time: number, width = 26, at?: string): Line => ({ hand: 1, color, d, time, width, at })

const CAT = 'M62 112C36 106 28 84 39 60L32 14L63 37C77 32 93 32 106 37L136 13L130 62C140 86 130 107 107 113C124 132 135 162 133 197H35C32 162 44 130 62 112'
const FUR = 'M54 46C80 42 112 44 118 58C96 64 52 62 52 78C78 84 116 78 114 94C90 102 74 110 66 126C86 130 106 130 112 144C88 146 58 148 52 162C80 164 116 160 120 176C94 184 66 182 50 184'
const TAIL = 'M133 190C166 196 184 172 172 148C164 134 148 144 158 156'
const cat = (at: string, happy: boolean): Line[] => [
  ink(CAT, 1100, 6, at),
  ink(happy ? 'M58 76C62 68 72 68 76 76' : 'M66 72C67 72 68 74 67 76', 130, happy ? 6 : 10, at),
  ink(happy ? 'M94 76C98 68 108 68 112 76' : 'M103 72C104 72 105 74 104 76', 130, happy ? 6 : 10, at),
  ink(happy ? 'M72 88C76 98 84 96 85 88C87 97 95 97 98 88' : 'M74 98C80 90 90 90 96 98', 200, 5, at),
  ink(TAIL, 350, 6, at),
]
const BIRD = 'M8 52C10 24 40 14 58 26C68 14 90 20 90 38L106 45L89 52C84 78 44 88 24 72L2 78Z'
const bird = (at: string): Line[] => [
  ink(BIRD, 700, 5, at),
  ink('M76 34C77 34 78 35 77 37', 100, 8, at),
  ink('M30 48C40 66 58 62 62 46', 250, 5, at),
]
const DOME = 'M0 78C6 10 194 10 200 78C184 62 164 62 150 78C136 62 114 62 100 78C86 62 64 62 50 78C36 62 16 62 0 78'
const SHADE = 'M20 62C40 26 160 26 180 62C150 44 130 46 124 58C100 40 82 46 74 58C60 46 40 48 30 60'

// Порядок в массиве — порядок рисования каждой руки. Цвет лежит под тушью.
const LINES: Line[] = [
  // 1. Кот мокнет под дождём.
  paint('#8FA3C7', 'M470 58C500 40 560 40 590 58S680 78 716 58', 500, 34),
  paint(ORANGE, FUR, 1000, 24, 'translate(120 68)'),
  paint(BLUE, 'M66 60L52 100M330 50L312 104M388 122L372 170M452 116L436 164M520 108L502 162M590 112L574 160M660 106L642 160M722 116L708 162M420 196L408 234M560 192L546 234M690 194L676 236M84 150L72 192M336 160L322 206', 1700, 6),
  ink('M452 78C430 74 432 44 460 46C466 24 506 24 516 40C536 20 580 24 588 42C612 26 652 32 656 52C692 40 736 58 718 80C640 84 540 84 452 78', 900),
  ...cat('translate(120 68)', false),
  ink('M44 265H756', 450, 6),
  // 2. Летит друг с зонтом.
  paint(RED, SHADE, 800, 22, 'translate(92 312) rotate(-14 100 60)'),
  paint(TEAL, 'M22 42C40 30 60 40 78 34C60 50 30 48 22 62C44 60 66 62 74 58', 500, 18, 'translate(166 464)'),
  ink(DOME, 900, 6, 'translate(92 312) rotate(-14 100 60)'),
  ink('M100 22V160', 250, 6, 'translate(92 312) rotate(-14 100 60)'),
  ...bird('translate(166 464)'),
  ink('M44 404H76M40 448H92M52 492H112M44 534H88', 300, 5),
  // 3. Под одним зонтом.
  paint(RED, SHADE, 800, 22, 'translate(416 306)'),
  paint(ORANGE, FUR, 900, 24, 'translate(529 388) scale(-.88 .88)'),
  paint(TEAL, 'M22 42C40 30 60 40 78 34C60 50 30 48 22 62C44 60 66 62 74 58', 500, 18, 'translate(634 484) scale(-.9 .9) translate(-106 0)'),
  paint(YELLOW, 'M560 566H744', 350, 12),
  ink(DOME, 900, 6, 'translate(416 306)'),
  ...cat('translate(529 388) scale(-.88 .88)', true),
  ink('M516 330V552C516 566 534 566 534 552', 350, 6),
  ...bird('translate(634 484) scale(-.9 .9) translate(-106 0)'),
  // Бабл
  ink('M640 442C622 438 610 420 612 398C614 366 646 346 690 346C736 346 764 368 764 400C764 432 734 448 692 448C682 448 672 447 664 445L654 478Z', 800),
]
/** Кадры листа: линии ровные, их не чертят от руки. */
const FRAMES = 'M22 22H778V276H22ZM22 296H352L330 578H22ZM374 296H778V578H352Z'
const WORDS = ['Вдвоём', 'суше!']
const TYPE_MS = 90

const PAUSE = 130 // перелёт руки между линиями
const HOLD = 4200 // готовый рисунок
const FADE = 500
const NAMES = ['Аня', 'Боря']
const HANDS = [ORANGE, YELLOW]

/** Комикс на главной, который по кругу чертят два курсора. Сети тут нет. */
export function playScene(root: HTMLElement): void {
  root.innerHTML = `
    <svg class="scene" viewBox="0 0 800 600" role="img" aria-label="Комикс: кот мокнет под дождём, друг прилетает с зонтом, вдвоём суше">
      <path class="page" d="M0 0H800V600H0Z"/>
      <g class="strokes">${LINES.map((l) =>
        `<path d="${l.d}" stroke="${l.color}" stroke-width="${l.width}" pathLength="1"${l.at ? ` transform="${l.at}"` : ''}/>`).join('')}
        ${WORDS.map((_, i) => `<text x="689" y="${392 + i * 30}"></text>`).join('')}
      </g>
      <path class="frames" d="${FRAMES}"/>
    </svg>
    ${NAMES.map((name, i) => `<div class="cursor hand" data-hand="${i}">${ARROW}<span>${name}</span></div>`).join('')}`
  const svg = root.querySelector('svg')!
  const drawing = svg.querySelector<SVGGElement>('.strokes')!
  const paths = [...drawing.querySelectorAll('path')]
  const texts = [...svg.querySelectorAll('text')]
  const hands = [...root.querySelectorAll<HTMLElement>('.hand')]
  hands.forEach((h, i) => h.style.setProperty('--hue', HANDS[i]!))

  // Когда начинается каждая линия: руки работают одновременно и независимо.
  const free = [400, 0]
  const lines = LINES.map((l, i) => {
    const start = free[l.hand]!
    free[l.hand] = start + l.time + PAUSE
    const path = paths[i]!
    return { ...l, start, path, length: path.getTotalLength() }
  })
  const spoken = Math.max(...free)
  const drawn = spoken + WORDS.join('').length * TYPE_MS

  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let began = 0
  let frame = 0

  const show = (t: number) => {
    for (const l of lines) {
      const part = ease((t - l.start) / l.time)
      l.path.style.strokeDasharray = `${part} 2`
      l.path.style.visibility = part > 0 ? 'visible' : 'hidden'
    }
    let letters = Math.floor((t - spoken) / TYPE_MS)
    WORDS.forEach((word, i) => {
      const text = word.slice(0, Math.max(0, letters))
      if (texts[i]!.textContent !== text) texts[i]!.textContent = text
      letters -= word.length
    })
    drawing.style.opacity = String(1 - Math.max(0, Math.min(1, (t - drawn - HOLD) / FADE)))
    const box = root.getBoundingClientRect()
    hands.forEach((el, hand) => {
      const p = position(hand as Hand, t)
      if (p) el.style.transform = `translate(${p.x - box.left}px,${p.y - box.top}px)`
    })
  }

  type Drawn = (typeof lines)[number]
  /** Точка линии на экране: у линий разные сдвиг и масштаб. */
  const point = (l: Drawn, part: number): DOMPoint | null => {
    const matrix = l.path.getScreenCTM()
    return matrix && l.path.getPointAtLength(l.length * part).matrixTransform(matrix)
  }
  const position = (hand: Hand, t: number): DOMPoint | null => {
    const own = lines.filter((l) => l.hand === hand)
    const next = own.findIndex((l) => t < l.start + l.time)
    if (next < 0) return point(own.at(-1)!, 1)
    const at = own[next]!
    if (t >= at.start || next === 0) return point(at, ease((t - at.start) / at.time))
    const from = own[next - 1]!, a = point(from, 1), b = point(at, 0)
    if (!a || !b) return null
    const part = ease((t - from.start - from.time) / PAUSE)
    return new DOMPoint(a.x + (b.x - a.x) * part, a.y + (b.y - a.y) * part)
  }

  const step = (now: number) => {
    began ||= now
    const total = drawn + HOLD + FADE + 300
    show((now - began) % total)
    frame = requestAnimationFrame(step)
  }

  const start = () => {
    cancelAnimationFrame(frame)
    root.classList.toggle('still', reduced.matches)
    began = 0
    if (reduced.matches) show(drawn)
    else frame = requestAnimationFrame(step)
  }
  reduced.addEventListener('change', start)
  start()
}

function ease(t: number): number {
  const x = Math.max(0, Math.min(1, t))
  return x * x * (3 - 2 * x)
}
