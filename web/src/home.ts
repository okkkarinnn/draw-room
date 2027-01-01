import { random } from './brush.ts'
import { HEIGHT, WIDTH } from './protocol.ts'
import { playScene } from './scene.ts'
import { FRAMES, type Sheet } from './sheet.ts'

const SHEETS: { sheet: Sheet; name: string }[] = [
  { sheet: 'clean', name: 'Чистый' },
  { sheet: 'three', name: '3 кадра' },
  { sheet: 'four', name: '4 кадра' },
  { sheet: 'manga', name: 'Манга' },
]

/** Линия, проведённая тушью: толще к середине, чуть изогнута и заходит за угол. */
function inkLine(ax: number, ay: number, bx: number, by: number, seed: number): string {
  const d = Math.hypot(bx - ax, by - ay)
  const ux = (bx - ax) / d, uy = (by - ay) / d
  const r = (i: number) => random(seed, i) - 0.5
  const p = (along: number, across: number) => `${Math.round(ax + ux * along - uy * across)} ${Math.round(ay + uy * along + ux * across)}`
  const over = 16 + r(1) * 20, bow = r(2) * 24, thick = 30 + r(3) * 10
  return `M${p(-over, -6)}Q${p(d / 2, bow - thick)} ${p(d + over, -3)}L${p(d + over, 3)}Q${p(d / 2, bow + thick)} ${p(-over, 8)}Z`
}

function thumbnail(sheet: Sheet): string {
  // У чистого листа обведён край, у остальных — кадры.
  const edges = sheet === 'clean' ? [[0, 0, WIDTH, 0, WIDTH, HEIGHT, 0, HEIGHT]] : FRAMES[sheet]
  const lines = edges.flatMap((f, n) => f.flatMap((x, i) =>
    i % 2 ? [] : [inkLine(x, f[i + 1]!, f[(i + 2) % f.length]!, f[(i + 3) % f.length]!, n * 16 + i + 5)]))
  return `<svg viewBox="-30 -30 ${WIDTH + 60} ${HEIGHT + 60}" aria-hidden="true"><path class="page" d="M0 0H${WIDTH}V${HEIGHT}H0Z"/><path d="${lines.join('')}"/></svg>`
}

export function showHome(app: HTMLElement): void {
  app.innerHTML = `
    <main class="home">
      <form class="intro">
        <h1>Общий холст</h1>
        <p>Место, где комикс рисуют вместе. Отправь другу ссылку, и линии друг друга видны сразу.</p>
        <fieldset class="sheets">
          <legend>На каком листе рисуем?</legend>
          ${SHEETS.map(({ sheet, name }, i) => `
            <label><input type="radio" name="sheet" value="${sheet}"${i ? '' : ' checked'} />${thumbnail(sheet)}<span>${name}</span></label>`).join('')}
        </fieldset>
        <button class="primary" type="submit">Создать комнату</button>
        <p class="fleeting">Комнаты временные и могут исчезнуть. Закончишь рисовать — сохрани PNG или видео.</p>
        <p class="error" role="alert"></p>
      </form>
      <div class="comic"></div>
    </main>`
  playScene(app.querySelector('.comic')!)
  const form = app.querySelector('form')!
  const button = app.querySelector('button')!
  const error = app.querySelector('.error')!
  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    button.disabled = true
    error.textContent = ''
    try {
      const sheet = new FormData(form).get('sheet')
      const res = await fetch('/api/rooms', { method: 'POST', body: JSON.stringify({ sheet }) })
      if (res.status === 503) throw new Error('Сейчас открыто слишком много комнат. Попробуй через несколько минут.')
      if (!res.ok) throw new Error('Не получилось создать комнату. Попробуй ещё раз.')
      const { code } = (await res.json()) as { code: string }
      location.assign(`/r/${code}`)
    } catch (e) {
      error.textContent = e instanceof TypeError ? 'Сервер не отвечает. Проверь подключение к сети.' : (e as Error).message
      button.disabled = false
    }
  })
  // Возврат кнопкой «Назад»: страница из памяти браузера помнит нажатую кнопку.
  addEventListener('pageshow', () => (button.disabled = false))
}
