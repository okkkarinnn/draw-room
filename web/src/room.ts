import { loadLetters } from './balloon.ts'
import { Balloons } from './balloons.ts'
import { Board, type Full } from './board.ts'
import { Connection } from './connection.ts'
import { Cursors } from './cursors.ts'
import { loadColor, loadName, participantKey, saveColor, saveName } from './identity.ts'
import { Link } from './link.ts'
import { Pen, type PenOptions } from './pen.ts'
import { People } from './people.ts'
import { savePicture } from './picture.ts'
import { COLORS, css, FLUSH_MS, HEIGHT, rgb, WIDTH, WIDTHS, type BubbleKind, type Tool } from './protocol.ts'
import { Queue } from './queue.ts'
import { Renderer } from './render.ts'
import { openReplay } from './replay.ts'
import { shareLink } from './share.ts'
import { FRAMES, frameAt, frameBox } from './sheet.ts'
import { makeStory, MIN_STROKES } from './story.ts'
import { BUBBLES, drawKind, drawSample, drawTool, TOOLS } from './tools.ts'
import { Top } from './top.ts'
import { View, type Placement } from './view.ts'

const FULL: Record<Full, string> = {
  strokes_limit: 'На холсте уже 5000 штрихов. Чтобы рисовать дальше, отмени свой последний штрих.',
  points_limit: 'Холст заполнен. Чтобы рисовать дальше, отмени свой последний штрих.',
}

interface Stop {
  text: string
  button: string
  home?: boolean
}
const STOPS: Record<number, Stop> = {
  1009: { text: 'Сервер не принял сообщение', button: 'Подключиться снова' },
  4400: { text: 'Сервер не принял сообщение', button: 'Подключиться снова' },
  4403: { text: 'В комнате уже 10 человек', button: 'Попробовать ещё раз' },
  4404: { text: 'Такой комнаты нет. Комнаты временные: исчезают через 10 минут без людей или когда сервер засыпает и перезапускается.', button: 'Создать новую комнату', home: true },
  4409: { text: 'Комната открыта в другой вкладке', button: 'Продолжить здесь' },
  4426: { text: 'Вышла новая версия. Обнови страницу', button: 'Обновить' },
}

const ICONS = {
  undo: '<path d="M9 5 4 10l5 5M4.5 10H14a5.5 5.5 0 0 1 0 11H9"/>',
  save: '<path d="M12 3.5v11m-4.5-4 4.5 4.5 4.5-4.5M4 20h16"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.3 1.3M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.3-1.3"/>',
  frame: '<path d="M4 8h12v12H4zM11 13l9-9M14.500 4H20v5.500"/>',
  story: '<path d="M7 4.500v15l12-7.500z"/>',
  more: '<path d="M5 15l7-7 7 7"/>',
}
const icon = (name: keyof typeof ICONS) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`

const LAYOUT = `
  <div class="room">
    <div class="people"></div>
    <div class="dock" role="toolbar" aria-label="Инструменты">
      <div class="now">
        <button type="button" class="current" aria-label="Выбрать кисть"><span class="held"></span><canvas class="sample"></canvas></button>
        <button type="button" class="ink" aria-label="Выбрать цвет"><i></i></button>
        <button type="button" class="undo" aria-label="Отменить мой последний штрих" title="Отменить мой последний штрих (Ctrl+Z)" disabled>${icon('undo')}</button>
        <button type="button" class="more" aria-label="Все инструменты" aria-expanded="false">${icon('more')}</button>
      </div>
      <div class="kit">
        <div class="box">
          <div class="tools">
            ${TOOLS.map(({ tool, name }) =>
              `<button type="button" data-tool="${tool}" aria-label="${name}" title="${name}">${drawTool(tool)}</button>`).join('')}
          </div>
          <p class="pocket" aria-hidden="true"></p>
        </div>
        <div class="sizes">
          ${['Тонкая', 'Средняя', 'Толстая'].map((label, i) =>
            `<button type="button" data-size="${i}" aria-label="${label} линия" title="${label} линия"><i></i></button>`).join('')}
        </div>
        <div class="colors">
          ${COLORS.map((c, i) =>
            `<button type="button" data-color="${i}" aria-label="Цвет: ${c.name}" title="${c.name}"><i></i></button>`).join('')}
          <label class="own" title="Свой цвет"><input type="color" aria-label="Свой цвет" /><i></i></label>
        </div>
        <div class="words">
          ${BUBBLES.map(({ kind, name, shape }) =>
            `<button type="button" data-kind="${kind}" aria-label="Бабл: ${name.toLowerCase()}" title="${name}" aria-pressed="false">${drawKind(shape)}</button>`).join('')}
        </div>
        <button type="button" class="free" aria-pressed="false" title="Новые штрихи не обрезаются кадром" hidden>${icon('frame')}За рамку</button>
        <div class="actions">
          <button type="button" class="link">${icon('link')}Ссылка</button>
          <button type="button" class="save">${icon('save')}PNG</button>
        </div>
        <button type="button" class="story" disabled>${icon('story')}<span>Как это рисовали</span></button>
      </div>
    </div>
    <div class="end">
      <p class="status" role="status"></p>
      <button type="button" class="retry" hidden>Подключиться сейчас</button>
    </div>
    <div class="stage">
      <canvas class="base"></canvas>
      <canvas class="live" role="img" aria-label="Общий холст"></canvas>
      <div class="sheet"><p class="hint" hidden>Отправь ссылку другу и рисуйте комикс вместе</p></div>
      <canvas class="top"></canvas>
      <div class="bubbles"></div>
      <div class="cursors" aria-hidden="true"></div>
      <div class="tip" aria-hidden="true" hidden></div>
      <button type="button" class="whole" hidden>Весь холст</button>
      <div class="notice" hidden><p></p><button class="keep" type="button" hidden>${icon('save')}Скачать PNG</button><button class="primary" type="button"></button></div>
      <div class="undone" role="status" hidden>Бабл удалён <button type="button">Вернуть</button></div>
      <div class="toast" role="status"></div>
    </div>
  </div>`

/** Комната пропала, но рисунок ещё на экране. */
const GONE = 'Комната пропала: сервер заснул или перезапустился, а комнаты он хранит только в памяти. Твой рисунок пока на экране, скачай его, прежде чем закрыть вкладку.'

/** Чаще слать курсор незачем: у остальных он движется плавно сам. */
const CURSOR_MS = 50

export function showRoom(app: HTMLElement, code: string): void {
  app.innerHTML = LAYOUT
  const find = <T extends HTMLElement>(selector: string) => app.querySelector<T>(selector)!
  const stage = find('.stage')
  const sheet = find('.sheet')
  const hint = find('.hint')
  const whole = find<HTMLButtonElement>('.whole')
  const statusEl = find('.status')
  const retry = find<HTMLButtonElement>('.retry')
  const notice = find('.notice')
  const toastEl = find('.toast')
  const storyButton = find<HTMLButtonElement>('.story')
  const undoButton = find<HTMLButtonElement>('.undo')

  const board = new Board()
  const queue = new Queue(board, (m) => link.connection?.send(m))
  const view = new View()
  const renderer = new Renderer(find<HTMLCanvasElement>('.base'), find<HTMLCanvasElement>('.live'), board, view)
  const cursors = new Cursors(find('.cursors'), view)
  const top = new Top(find<HTMLCanvasElement>('.top'), queue, view)
  const options: PenOptions = { tool: 'pen', color: rgb(COLORS[0].hex), size: 1, free: false }
  /** Рисовать можно и без связи, но только если комната точно есть. */
  let drawable = false

  let name = loadName()
  let nameSent = true
  const people = new People(find('.people'), name, (next) => {
    name = next
    saveName(next)
    nameSent = false
    later()
  })

  let toastTimer = 0
  const toast = (text: string) => {
    toastEl.textContent = text
    toastEl.classList.add('shown')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => toastEl.classList.remove('shown'), 6000)
  }

  const status = (text: string, online: boolean) => {
    statusEl.textContent = text
    statusEl.classList.toggle('online', online)
    find('.end').classList.toggle('quiet', online)
    retry.hidden = true
  }
  const allow = (yes: boolean) => {
    drawable = yes
    stage.classList.toggle('waiting', !yes)
  }

  // Отправка: штрихи пачками раз в FLUSH_MS, курсор — когда очередь пуста.
  let timer = 0
  let hover: [number, number] | null = null
  let hoverSent = true
  let hoverAt = 0
  const pump = () => {
    clearTimeout(timer)
    timer = 0
    let more = queue.pump()
    if (!more && !nameSent && link.connection) {
      nameSent = queue.send({ t: 'rename', name })
      more = !nameSent
    }
    if (!more && !hoverSent && link.connection) {
      if (performance.now() - hoverAt >= CURSOR_MS && queue.send({ t: 'cursor', at: hover })) {
        hoverSent = true
        hoverAt = performance.now()
      } else more = true
    }
    if (more) later()
  }
  const later = () => {
    timer ||= setTimeout(pump, FLUSH_MS)
  }

  const refresh = () => {
    renderer.invalidate()
    undoButton.disabled = !drawable || !queue.canUndo()
    storyButton.disabled = !drawable || board.strokes.length + board.pending.length < MIN_STROKES
    storyButton.title = storyButton.disabled ? `Нужно хотя бы ${MIN_STROKES} штриха` : ''
    hint.hidden = !drawable || !board.empty || queue.bubbles.length > 0 || balloons.busy
  }
  /** Изменились баблы: штрихи при этом перерисовывать незачем. */
  const rebubble = () => {
    top.invalidate()
    balloons.refresh()
    refresh()
  }
  const balloons = new Balloons({
    layer: find('.bubbles'),
    undone: find('.undone'),
    queue,
    view,
    top,
    user: (id) => people.get(id),
    toast,
    changed() {
      rebubble()
      later()
    },
    placing(kind) {
      stage.classList.toggle('placing', kind !== null)
      for (const b of app.querySelectorAll<HTMLElement>('[data-kind]')) b.setAttribute('aria-pressed', String(b.dataset.kind === kind))
    },
  })

  /** Масштаб, в котором нарисован образец; 0 — надо обновить. */
  let sampled = 0
  const showSample = () => {
    if (sampled === view.k) return
    sampled = view.k
    drawSample(find<HTMLCanvasElement>('.sample'), options.tool, options.color, options.size, view.k)
  }

  // Положение холста: только у себя, остальным оно не отправляется.
  const viewed = () => {
    whole.hidden = view.scale === 1
    stage.classList.toggle('zoomed', view.scale > 1)
    showSample()
    sheet.style.transform = `translate(${view.x}px,${view.y}px)`
    sheet.style.width = `${WIDTH * view.k}px`
    sheet.style.height = `${HEIGHT * view.k}px`
    cursors.refresh()
    renderer.invalidate()
    top.invalidate()
    balloons.refresh()
  }
  let flight = 0
  /** Плавно переводит вид в новое положение. */
  const fly = (to: Placement) => {
    cancelAnimationFrame(flight)
    const from = { scale: view.scale, x: view.x, y: view.y }
    const time = matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 240
    const began = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - began) / time))
      const e = 1 - (1 - t) ** 3
      const scale = from.scale * (to.scale / from.scale) ** e
      // Сдвиг идёт вместе с масштабом: тогда лист не раскачивается.
      const part = to.scale === from.scale ? e : (scale - from.scale) / (to.scale - from.scale)
      view.set(t === 1 ? to : { scale, x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part })
      viewed()
      if (t < 1) flight = requestAnimationFrame(step)
    }
    flight = requestAnimationFrame(step)
  }
  whole.addEventListener('click', () => {
    fly(view.around({ left: 0, top: 0, right: WIDTH, bottom: HEIGHT }))
  })

  const pen = new Pen(find('.live'), {
    queue,
    view,
    viewed() {
      cancelAnimationFrame(flight)
      viewed()
    },
    options,
    ready: () => drawable,
    changed: (urgent) => {
      hoverSent = true // во время рисования положение видно по штриху
      refresh()
      if (urgent) pump()
      else later()
    },
    hover: (at) => {
      hover = at
      hoverSent = false
      later()
    },
    full: (reason) => toast(FULL[reason]),
    grab: (at, touch) => balloons.grab(at, touch),
    release: () => balloons.release(),
    double(at) {
      const frame = frameAt(board.sheet, ...at)
      if (view.scale === 1 && !frame) return false
      fly(view.around(view.scale > 1 ? { left: 0, top: 0, right: WIDTH, bottom: HEIGHT } : frameBox(board.sheet, frame)))
      return true
    },
  })

  const undo = () => {
    if (!drawable) return
    balloons.release()
    queue.undo()
    rebubble()
    pump()
  }

  const link = new Link((on) => {
    nameSent = true // уходит в hello
    return new Connection(code, participantKey(), name, on)
  }, {
    ready(welcome, strokes, bubbles) {
      board.sheet = welcome.sheet
      const first = FRAMES[board.sheet][0]
      find('.free').hidden = !first
      // Подсказка стоит в первом кадре, иначе её пересекают линии. Берём верхний
      // левый и нижний правый углы: диагональная сторона остаётся снаружи.
      const [left, top, , , right, bottom] = first ?? [0, 0, WIDTH, 0, WIDTH, HEIGHT]
      hint.style.left = `${(left! / WIDTH) * 100}%`
      hint.style.top = `${(top! / HEIGHT) * 100}%`
      hint.style.width = `${((right! - left!) / WIDTH) * 100}%`
      hint.style.height = `${((bottom! - top!) / HEIGHT) * 100}%`
      people.load(welcome.you, welcome.users)
      queue.load(welcome.seq, welcome.you, strokes, bubbles)
      cursors.clear()
      allow(true)
      status('На связи', true)
      rebubble()
      pump()
    },
    event(e) {
      if (!queue.apply(e)) return false
      switch (e.t) {
        case 'begin':
        case 'append': {
          const s = board.get(e.id)
          const user = s && !s.mine && people.get(s.user)
          if (user) cursors.move(user, s.pts.at(-2)!, s.pts.at(-1)!)
          break
        }
        case 'join':
          people.set({ user: e.user, name: e.name, hue: e.hue })
          break
        case 'leave':
          people.delete(e.user)
          cursors.remove(e.user)
          break
        case 'rename': {
          const user = { ...people.get(e.user)!, name: e.name }
          people.set(user)
          cursors.rename(user)
        }
      }
      if (e.t !== 'begin' && e.t !== 'append' && e.t !== 'end') {
        rebubble()
        later() // ответ сервера мог разрешить следующий шаг
      }
      refresh()
      return true
    },
    cursor(m) {
      const user = people.get(m.user)
      if (user && m.at) cursors.move(user, m.at[0], m.at[1])
      else cursors.hide(m.user)
    },
    reject(m) {
      const lost = queue.reject(m)
      rebubble()
      later()
      if (m.reason === 'bubbles_limit') toast('В комнате уже 60 баблов. Удали лишний, чтобы поставить новый.')
      if (m.reason === 'changed') toast('Этот бабл уже менял другой человек, отмена его не убирает. Удали его кнопкой.')
      if (m.reason === 'strokes_limit' || m.reason === 'points_limit') {
        toast((lost ? 'Последний штрих не сохранился. ' : '') + FULL[m.reason])
      } else if (lost) {
        toast('Последний штрих не сохранился. Нарисуй его ещё раз.')
      }
    },
    lost: () => queue.offline(),
    waiting() {
      status(drawable ? 'Переподключаюсь, рисовать можно' : 'Подключаюсь', false)
      retry.hidden = false
    },
    stopped(closeCode) {
      pen.stop()
      balloons.stop()
      allow(false)
      refresh()
      cursors.clear()
      status('Нет связи', false)
      const stop = STOPS[closeCode]!
      const rescue = closeCode === 4404 && !(board.empty && queue.bubbles.length === 0)
      notice.querySelector('p')!.textContent = rescue ? GONE : stop.text
      notice.querySelector<HTMLElement>('.keep')!.hidden = !rescue
      const button = notice.querySelector<HTMLButtonElement>('.primary')!
      button.textContent = stop.button
      button.onclick = () => {
        if (stop.home) location.assign('/')
        else if (closeCode === 4426) location.reload()
        else {
          notice.hidden = true
          status('Подключаюсь', false)
          link.connect()
        }
      }
      notice.hidden = false
    },
  })
  retry.addEventListener('click', () => link.connect())

  // Неотправленные штрихи живут только в памяти страницы.
  addEventListener('beforeunload', (e) => {
    if (drawable && !link.connection && queue.size > 0) e.preventDefault()
  })
  addEventListener('keydown', (e) => {
    // code, а не key: в русской раскладке на этой клавише «я».
    if (e.code !== 'KeyZ' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
    e.preventDefault()
    undo()
  })

  // Инструменты.
  const dock = find('.dock')
  const more = find('.more')
  const own = find<HTMLInputElement>('.own input')
  own.value = loadColor()
  const open = (yes: boolean) => {
    dock.classList.toggle('open', yes)
    more.setAttribute('aria-expanded', String(yes))
  }
  const press = () => {
    const { tool, size, color } = options
    const swatch = COLORS.findIndex((c) => rgb(c.hex) === color)
    for (const b of dock.querySelectorAll<HTMLButtonElement>('button[data-tool], button[data-size], button[data-color]')) {
      const on = b.dataset.tool ? b.dataset.tool === tool
        : b.dataset.size ? Number(b.dataset.size) === size
        : tool !== 'eraser' && Number(b.dataset.color) === swatch
      b.setAttribute('aria-pressed', String(on))
    }
    find('.own').classList.toggle('on', tool !== 'eraser' && swatch < 0)
    find('.own').style.setProperty('--own', own.value)
    dock.style.setProperty('--pen', css(color))
    find('.pocket').textContent = TOOLS.find((t) => t.tool === tool)!.name
    find('.held').innerHTML = drawTool(tool)
    sampled = 0
    showSample()
  }
  COLORS.forEach((c, i) => (find(`[data-color="${i}"] i`).style.backgroundColor = c.hex))
  const pick = (color: number) => {
    options.color = color
    if (options.tool === 'eraser') options.tool = 'pen' // у ластика цвета нет
    press()
  }
  dock.addEventListener('click', (e) => {
    const b = (e.target as Element).closest('button')
    if (!b) return
    if (b.matches('.current, .ink, .more')) open(!dock.classList.contains('open'))
    if (b.classList.contains('undo')) undo()
    if (b.dataset.kind && drawable) {
      const kind = b.dataset.kind as BubbleKind
      const armed = b.getAttribute('aria-pressed') === 'true'
      balloons.arm(armed ? null : kind)
      if (!armed && dock.classList.contains('open')) {
        open(false)
        toast('Коснись листа там, где нужен бабл')
      }
    } else if (!b.matches('.link, .save, .more, .undo, .story')) balloons.arm(null)
    if (b.classList.contains('free')) {
      options.free = !options.free
      b.setAttribute('aria-pressed', String(options.free))
    }
    if (b.dataset.color) pick(rgb(COLORS[Number(b.dataset.color)]!.hex))
    if (b.dataset.tool) options.tool = b.dataset.tool as Tool
    if (b.dataset.size) options.size = Number(b.dataset.size)
    if (b.dataset.tool || b.dataset.size) press()
  })
  // Нажатие сразу берёт прежний свой цвет, в палитре системы его можно сменить.
  own.addEventListener('click', () => pick(rgb(own.value)))
  own.addEventListener('input', () => {
    saveColor(own.value)
    pick(rgb(own.value))
  })
  press()
  // Панель на телефоне закрывает часть листа: касание листа её убирает.
  stage.addEventListener('pointerdown', () => open(false), { capture: true })

  // Кружок настоящей толщины у курсора мыши.
  const tip = find('.tip')
  stage.addEventListener('pointermove', (e) => {
    const box = stage.getBoundingClientRect()
    const x = e.clientX - box.left, y = e.clientY - box.top
    const d = WIDTHS[options.tool][options.size]! * view.k
    const [bx, by] = view.toBoard([x, y])
    const over = drawable && e.pointerType !== 'touch' && balloons.over([bx, by])
    stage.classList.toggle('over', over)
    tip.hidden = e.pointerType === 'touch' || !drawable || over || stage.classList.contains('placing') || d < 6 || bx < 0 || by < 0 || bx > WIDTH || by > HEIGHT
    tip.style.width = tip.style.height = `${d}px`
    tip.style.transform = `translate(${x - d / 2}px,${y - d / 2}px)`
  })
  stage.addEventListener('pointerleave', () => (tip.hidden = true))
  find('.link').addEventListener('click', () => void shareLink(toast))
  storyButton.addEventListener('click', () => {
    balloons.stop() // набранный текст попадёт в повтор
    openReplay(makeStory(board.sheet, [...board.strokes, ...board.pending].map((s) => {
      const ready = renderer.shape(s)
      return ready ? { ...s, ready } : s
    }), queue.bubbles))
  })
  const save = find<HTMLButtonElement>('.save'), keep = find<HTMLButtonElement>('.keep')
  const download = async () => {
    save.disabled = keep.disabled = true
    try {
      await savePicture(queue)
    } catch {
      toast('Не получилось сохранить картинку. Попробуй ещё раз.')
    }
    save.disabled = keep.disabled = false
  }
  for (const b of [save, keep]) b.addEventListener('click', () => void download())
  // После нажатия мышью фокус на кнопке не нужен: пробел должен двигать холст.
  app.addEventListener('click', (e) => {
    if (e.detail > 0) (e.target as Element).closest('button')?.blur()
  })
  // Safari увеличивает страницу щипком, даже когда жест обрабатываем мы.
  document.addEventListener('gesturestart', (e) => e.preventDefault())

  new ResizeObserver(() => {
    view.resize(stage.clientWidth, stage.clientHeight)
    renderer.resize()
    top.resize()
    sampled = 0
    viewed()
  }).observe(stage)
  allow(false)
  status('Подключаюсь', false)
  link.connect()
  // Пока буквы грузятся, баблы видны запасным шрифтом, потом перерисовываются.
  void loadLetters().then(viewed)
}
