import {
  VERSION, type BubbleData, type ClientMsg, type CursorMsg, type RejectMsg, type RoomEvent, type ServerMsg, type StrokeData, type WelcomeMsg,
} from './protocol.ts'

export interface ConnectionHandlers {
  /** Снимок комнаты загружен целиком. */
  ready(welcome: WelcomeMsg, strokes: StrokeData[], bubbles: BubbleData[]): void
  /** false — номера не сошлись, соединение закроется. */
  event(e: RoomEvent): boolean
  cursor(m: CursorMsg): void
  reject(m: RejectMsg): void
  /** Код закрытия из раздела 9 протокола. Вызывается один раз. */
  closed(code: number): void
}

/** Сервер присылает tick каждые 10 секунд, значит тишина дольше — обрыв. */
const SILENCE_MS = 25_000
const CONNECT_SILENCE_MS = 10_000
const PING_MS = 2_000
/** Бесплатный хостинг усыпляет сервер через 15 минут тишины, и комнаты пропадают. */
const KEEP_MS = 5 * 60_000

/** Одно соединение с комнатой: от hello до закрытия. */
export class Connection {
  readonly startedAt = Date.now()
  ready = false
  private readonly ws: WebSocket
  private readonly on: ConnectionHandlers
  private welcome: WelcomeMsg | null = null
  private list: StrokeData[] = []
  private bubbles: BubbleData[] = []
  private seq = 0
  private over = false
  private heard = Date.now()
  private readonly watch: number
  private readonly keep: number
  private ping = 0
  private alive = () => {}

  constructor(code: string, key: string, name: string, on: ConnectionHandlers) {
    this.on = on
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
    this.ws = new WebSocket(`${scheme}://${location.host}/ws/${encodeURIComponent(code)}`)
    this.ws.onopen = () => this.ws.send(JSON.stringify({ t: 'hello', v: VERSION, key, name }))
    this.ws.onmessage = (e) => this.receive(JSON.parse(e.data as string) as ServerMsg)
    this.ws.onclose = (e) => this.finish(e.code)
    this.watch = setInterval(() => {
      if (Date.now() - this.heard > (this.ready ? SILENCE_MS : CONNECT_SILENCE_MS)) this.finish(1006)
    }, 1000)
    // Скрытая вкладка молчит: пусть сервер спит, если на рисунок никто не смотрит.
    this.keep = setInterval(() => {
      if (this.ready && document.visibilityState === 'visible') this.send({ t: 'ping' })
    }, KEEP_MS)
  }

  send(m: ClientMsg): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m))
  }

  /** Браузер может не знать, что соединение мертво: спрашиваем сервер сами. */
  check(alive: () => void): void {
    if (this.over || this.ping) return
    this.alive = alive
    this.send({ t: 'ping' })
    this.ping = setTimeout(() => this.finish(1006), PING_MS)
  }

  /** Бросает соединение. Дальше оно ничего не сообщит, кроме closed. */
  finish(code: number): void {
    if (this.over) return
    this.over = true
    clearInterval(this.watch)
    clearInterval(this.keep)
    clearTimeout(this.ping)
    this.ws.close()
    this.on.closed(code)
  }

  private receive(m: ServerMsg): void {
    if (this.over) return
    this.heard = Date.now()
    switch (m.t) {
      case 'welcome':
        this.welcome = m
        break
      case 'strokes':
        for (const s of m.list) this.list.push(s)
        break
      case 'bubbles':
        this.bubbles = m.list
        break
      case 'ready':
        this.seq = this.welcome!.seq
        this.ready = true
        this.on.ready(this.welcome!, this.list, this.bubbles)
        this.list = []
        break
      case 'reject':
        this.on.reject(m)
        break
      case 'cursor':
        this.on.cursor(m)
        break
      case 'tick':
        if (m.seq !== this.seq) this.finish(1006)
        break
      case 'pong':
        // Только pong: остальное могло прийти ещё до обрыва и ждать в браузере.
        clearTimeout(this.ping)
        this.ping = 0
        this.alive()
        break
      default:
        this.seq = m.seq
        if (!this.on.event(m)) this.finish(1006)
    }
  }
}
