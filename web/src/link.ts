import { Connection, type ConnectionHandlers } from './connection.ts'

/** Коды, после которых повтор ничего не изменит: раздел 9 протокола. */
const FINAL = new Set([1009, 4400, 4403, 4404, 4409, 4426])
/** Столько соединение должно продержаться, чтобы паузы начались сначала. */
const STABLE_MS = 10_000
/** Короткий обрыв не показываем, чтобы статус не мигал. */
const QUIET_MS = 1000

/**
 * Пауза перед попыткой: случайная от 0.5–0.8 до 5–10 секунд. Первая короче
 * QUIET_MS, поэтому мгновенный обрыв проходит незаметно.
 */
export function retryDelay(attempt: number, random: () => number = Math.random): number {
  const max = Math.min(10_000, 800 * 2 ** attempt)
  const min = Math.max(500, max / 2)
  return min + (max - min) * random()
}

export interface LinkHandlers extends Omit<ConnectionHandlers, 'closed'> {
  /** Соединение пропало, дальше оно восстановится само. */
  lost(): void
  /** Обрыв длится дольше секунды. */
  waiting(): void
  /** Повторять бесполезно. */
  stopped(code: number): void
}

/** Держит связь с комнатой: переподключается, пока это имеет смысл. */
export class Link {
  private current: Connection | null = null
  private attempt = 0
  private retry = 0
  private stable = 0
  private quiet = 0
  private stopped = false
  /** Сервер ушёл, пока вкладка была скрыта: подключимся, когда её откроют. */
  private resting = false
  /** Проверяем связь после сна: если она мертва, подключаемся без паузы. */
  private waking = false
  private readonly open: (on: ConnectionHandlers) => Connection
  private readonly on: LinkHandlers

  constructor(open: (on: ConnectionHandlers) => Connection, on: LinkHandlers) {
    this.open = open
    this.on = on
    // После блокировки телефона или смены сети соединение часто мертво.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.wake()
    })
    for (const name of ['online', 'offline', 'pageshow']) addEventListener(name, () => this.wake())
  }

  get connection(): Connection | null {
    return this.current?.ready ? this.current : null
  }

  /** Подключается сейчас: первый раз, по кнопке или после остановки. */
  connect(): void {
    this.stopped = this.resting = false
    clearTimeout(this.retry)
    this.retry = 0
    const old = this.current
    this.current = null // closed старого соединения будет не от текущего
    old?.finish(1000)
    const c: Connection = this.open({
      ...this.on,
      ready: (welcome, strokes, bubbles) => {
        clearTimeout(this.quiet)
        this.quiet = 0
        this.stable = setTimeout(() => (this.attempt = 0), STABLE_MS)
        this.on.ready(welcome, strokes, bubbles)
      },
      closed: (code) => {
        if (this.current === c) this.closed(code)
      },
    })
    this.current = c
  }

  private closed(code: number): void {
    this.current = null
    clearTimeout(this.stable)
    this.on.lost()
    if (FINAL.has(code)) {
      this.stopped = true
      clearTimeout(this.quiet)
      this.quiet = 0
      this.on.stopped(code)
      return
    }
    this.quiet ||= setTimeout(() => this.on.waiting(), QUIET_MS)
    if (code === 1001 && document.visibilityState === 'hidden') {
      // Сервер засыпает или перезапускается. Попытка тут же разбудила бы его зря.
      this.resting = true
      return
    }
    this.retry = setTimeout(() => this.connect(), this.waking ? 0 : retryDelay(this.attempt++))
    this.waking = false
  }

  private wake(): void {
    if (this.stopped) return
    if (this.resting && document.visibilityState === 'hidden') return
    if (this.retry || this.resting) this.connect()
    else if (this.current?.ready) {
      this.waking = true
      this.current.check(() => (this.waking = false))
    }
    // Попытка, начатая до сна, могла зависнуть.
    else if (this.current && Date.now() - this.current.startedAt > 2000) this.connect()
  }
}
