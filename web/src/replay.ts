import { loadLetters } from './balloon.ts'
import { deliver } from './deliver.ts'
import { Film } from './film.ts'
import { HEIGHT, WIDTH } from './protocol.ts'
import { record, RecordError, videoTypes, type Format, type Video } from './record.ts'
import type { Story } from './story.ts'
import { View } from './view.ts'

/** Кадр дольше этого время повтора не двигает: рисунок не проскочит. */
const MAX_STEP = 100
const KEY_STEP = 1000

const svg = (d: string) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`
const PLAY = svg('M7 4.500v15l12-7.500z')
const PAUSE = svg('M8 5v14M16 5v14')
const AGAIN = svg('M5 12a7 7 0 1 0 2.500-5.300M5 4v4.500h4.500')

const LAYOUT = `
  <div class="screen"></div>
  <div class="bar player">
    <button type="button" class="key toggle"></button>
    <input type="range" min="0" step="1" value="0" aria-label="Место в повторе" />
    <output></output>
    <div class="formats" role="group" aria-label="Сохранить видео">
      <span aria-hidden="true">Видео</span>
      <button type="button" class="key" data-format="wide">${svg('M3 7h18v10H3z')}Горизонтально</button>
      <button type="button" class="key" data-format="tall">${svg('M7.500 3h9v18h-9z')}Вертикально</button>
    </div>
    <button type="button" class="key close" aria-label="Закрыть" title="Закрыть (Esc)">${svg('M6 6l12 12M18 6 6 18')}</button>
  </div>
  <div class="bar taping" hidden>
    <p role="status"></p>
    <progress max="1" value="0"></progress>
    <button type="button" class="key save" hidden>Сохранить файл</button>
    <button type="button" class="key retry" hidden>Начать заново</button>
    <button type="button" class="key cancel"></button>
  </div>`

const seconds = (ms: number) => Math.round(ms / 1000)
const clock = (ms: number) => `0:${String(seconds(ms)).padStart(2, '0')}`
const words = (n: number) => {
  const ten = n % 10, teen = n % 100 > 10 && n % 100 < 15
  return `${n} ${!teen && ten === 1 ? 'секунда' : !teen && ten > 1 && ten < 5 ? 'секунды' : 'секунд'}`
}

/**
 * Повтор поверх комнаты. Комната под ним живёт дальше: чужие изменения
 * попадают на лист и видны сразу после закрытия.
 */
export function openReplay(story: Story): void {
  const dialog = document.createElement('dialog')
  dialog.className = 'replay'
  dialog.tabIndex = -1 // иначе после щелчка мимо кнопок клавиши уйдут в комнату
  dialog.setAttribute('aria-label', 'Как это рисовали')
  dialog.innerHTML = LAYOUT
  const find = <T extends HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!
  const screen = find('.screen')
  const range = find<HTMLInputElement>('input')
  const output = find<HTMLOutputElement>('output')
  const toggle = find<HTMLButtonElement>('.toggle')
  const player = find('.player'), taping = find('.taping')
  range.max = String(story.total)
  find('.formats').hidden = videoTypes().length === 0

  const canvas = document.createElement('canvas')
  canvas.className = 'full'
  const edge = document.createElement('i') // контур листа
  screen.append(edge, canvas)
  const view = new View()
  let film: Film | null = null
  let time = 0
  let playing = true
  let dragging = false
  let frame = 0
  let last = 0
  let letters = false

  const label = () => {
    const over = time >= story.total
    toggle.innerHTML = playing ? PAUSE : over ? AGAIN : PLAY
    toggle.setAttribute('aria-label', playing ? 'Пауза' : over ? 'Показать ещё раз' : 'Продолжить')
  }
  const shown = () => {
    range.value = String(time)
    range.style.setProperty('--done', `${(time / story.total) * 100}%`)
    range.setAttribute('aria-valuetext', `${words(seconds(time))} из ${seconds(story.total)}`)
    const text = `${clock(time)} / ${clock(story.total)}`
    if (output.textContent !== text) output.textContent = text
  }
  const play = (yes: boolean) => {
    playing = yes
    if (yes && time >= story.total) time = 0
    label()
    wake()
  }
  const seek = (to: number) => {
    const over = time >= story.total
    time = Math.min(story.total, Math.max(0, to))
    if (over !== time >= story.total) label()
    wake()
  }

  const step = (now: number) => {
    frame = 0
    if (!film) return
    if (playing && !dragging) {
      time = Math.min(story.total, time + Math.min(MAX_STEP, last ? now - last : 0))
      if (time >= story.total) {
        playing = false
        label()
      }
    }
    last = now
    shown()
    const ready = film.draw(time)
    const more = ready ? film.prepare() : true // сначала то, что ждёт человек
    if ((playing && !dragging) || !ready || more) wake()
    else last = 0
  }
  const wake = () => {
    if (film && !frame) frame = requestAnimationFrame(step)
  }

  /** Лист целиком, как в комнате без приближения. */
  const fit = () => {
    if (!letters || !dialog.open || player.hidden) return
    const dpr = Math.min(devicePixelRatio, 2)
    view.resize(screen.clientWidth, screen.clientHeight)
    const place = { k: view.k * dpr, x: view.x * dpr, y: view.y * dpr }
    canvas.width = Math.round(screen.clientWidth * dpr)
    canvas.height = Math.round(screen.clientHeight * dpr)
    edge.style.cssText = `left:${view.x}px;top:${view.y}px;width:${WIDTH * view.k}px;height:${HEIGHT * view.k}px`
    film?.close()
    film = new Film(canvas.getContext('2d')!, story, place, true)
    film.draw(time) // смена размера стирает холст, ждать кадра нельзя
    wake()
  }

  toggle.addEventListener('click', () => play(!playing))
  range.addEventListener('pointerdown', () => (dragging = true))
  for (const name of ['pointerup', 'pointercancel', 'change']) {
    range.addEventListener(name, () => {
      dragging = false
      last = 0
      wake()
    })
  }
  range.addEventListener('input', () => seek(Number(range.value)))
  document.addEventListener('visibilitychange', pauseHidden)
  function pauseHidden() {
    if (document.hidden && playing) play(false)
  }

  // Видео
  let abort: AbortController | null = null
  let video: Video | null = null
  let format: Format = 'wide'
  const message = find('.taping p')
  const progress = find<HTMLProgressElement>('progress')
  const saveButton = find<HTMLButtonElement>('.save')
  const retry = find<HTMLButtonElement>('.retry')
  const cancel = find<HTMLButtonElement>('.cancel')
  const settle = (text: string, ready: Video | null) => {
    abort = null
    video = ready
    message.textContent = text
    progress.hidden = true
    saveButton.hidden = !ready
    retry.hidden = ready !== null
    cancel.textContent = 'К повтору'
    ;(ready ? saveButton : retry).focus()
  }
  const back = () => {
    abort?.abort()
    abort = null
    video = null
    taping.hidden = true
    player.hidden = false
    screen.replaceChildren(edge, canvas)
    find('.formats').hidden = videoTypes().length === 0
    fit()
    toggle.focus()
  }
  const tape = async () => {
    play(false)
    film?.close()
    film = null
    video = null
    const own = (abort = new AbortController())
    player.hidden = true
    taping.hidden = false
    progress.hidden = false
    progress.value = 0
    saveButton.hidden = retry.hidden = true
    cancel.textContent = 'Отменить'
    cancel.focus()
    let left = -1
    const tick = (ms: number) => {
      progress.value = 1 - ms / story.total
      const now = Math.ceil(ms / 1000)
      if (now !== left) message.textContent = now ? `Записываю видео. Осталось ${now} с, не сворачивай вкладку` : 'Проверяю файл'
      left = now
    }
    tick(story.total)
    try {
      const made = await record(story, format, own.signal, (c) => screen.replaceChildren(c), tick)
      if (own.signal.aborted) return
      settle(`Видео готово: ${made.extension.toUpperCase()}, ${seconds(story.total)} с`, made)
    } catch (e) {
      if (own.signal.aborted) return
      settle(e instanceof RecordError ? e.message : 'Браузер не смог записать видео.', null)
    }
  }
  for (const b of dialog.querySelectorAll<HTMLButtonElement>('[data-format]')) {
    b.addEventListener('click', () => {
      format = b.dataset.format as Format
      void tape()
    })
  }
  retry.addEventListener('click', () => void tape())
  cancel.addEventListener('click', back)
  saveButton.addEventListener('click', () => {
    if (video) void deliver(video.blob, format === 'wide' ? 'комикс' : 'комикс-вертикально', video.extension)
  })

  // Клавиши повтора не должны рисовать, отменять и двигать лист в комнате.
  for (const name of ['keydown', 'keyup'] as const) {
    dialog.addEventListener(name, (e) => {
      e.stopPropagation()
      if (name === 'keyup' || player.hidden || e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) play(!playing)
      else if (e.key === 'ArrowLeft') seek(time - KEY_STEP)
      else if (e.key === 'ArrowRight') seek(time + KEY_STEP)
      else return
      e.preventDefault()
    })
  }
  find('.close').addEventListener('click', () => dialog.close())
  dialog.addEventListener('cancel', (e) => {
    if (!abort) return
    e.preventDefault() // первый Esc отменяет запись, следующий закрывает повтор
    back()
  })
  const watcher = new ResizeObserver(fit)
  dialog.addEventListener('close', () => {
    abort?.abort()
    cancelAnimationFrame(frame)
    watcher.disconnect()
    document.removeEventListener('visibilitychange', pauseHidden)
    film?.close()
    film = null
    dialog.remove()
  })

  document.body.append(dialog)
  dialog.showModal()
  label()
  shown()
  toggle.focus()
  void loadLetters().then(() => {
    letters = true
    watcher.observe(screen)
  })
}
