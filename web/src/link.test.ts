import assert from 'node:assert/strict'
import { beforeEach, mock, test } from 'node:test'
import { Connection } from './connection.ts'
import { Link, type LinkHandlers } from './link.ts'

// Браузера в Node нет: подставляем ровно то, чем пользуется соединение.
class Socket {
  static OPEN = 1
  static all: Socket[] = []
  readyState = 1
  sent: string[] = []
  onopen = () => {}
  onmessage = (_: { data: string }) => {}
  onclose = (_: { code: number }) => {}
  constructor() { Socket.all.push(this) }
  send(s: string) { this.sent.push((JSON.parse(s) as { t: string }).t) }
  close() { this.readyState = 3 }
  get pings() { return this.sent.filter((t) => t === 'ping').length }
}
let hidden = false
const listeners: Record<string, (() => void)[]> = {}
const listen = (name: string, f: () => void) => void (listeners[name] ??= []).push(f)
Object.assign(globalThis, {
  WebSocket: Socket,
  location: { protocol: 'https:', host: 'draw.example' },
  document: { get visibilityState() { return hidden ? 'hidden' : 'visible' }, addEventListener: listen },
  addEventListener: listen,
})
const look = (yes: boolean) => {
  hidden = !yes
  for (const f of listeners.visibilitychange ?? []) f()
}
const MINUTE = 60_000

beforeEach(() => {
  hidden = false
  Socket.all = []
  for (const k of Object.keys(listeners)) delete listeners[k]
  mock.timers.reset()
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
})

/** Подключается и дальше отвечает, как сервер: tick раз в 10 секунд и pong. */
function start(): { pass(ms: number): void; last(): Socket } {
  const nothing = () => {}
  const on = { ready: nothing, event: () => true, cursor: nothing, reject: nothing, lost: nothing, waiting: nothing, stopped: nothing } as unknown as LinkHandlers
  const link = new Link((h) => new Connection('code', 'key', 'Аня', h), on)
  link.connect()
  const last = () => Socket.all.at(-1)!
  last().onopen()
  last().onmessage({ data: '{"t":"welcome","seq":0}' })
  last().onmessage({ data: '{"t":"ready"}' })
  return {
    last,
    pass(ms) {
      for (let t = 0; t < ms; t += 1000) {
        mock.timers.tick(1000)
        const s = last()
        if (s.readyState !== 1) continue
        if (t % 10_000 === 0) s.onmessage({ data: '{"t":"tick","seq":0}' })
        if (s.sent.at(-1) === 'ping') s.onmessage({ data: '{"t":"pong"}' })
      }
    },
  }
}

test('видимая вкладка раз в 5 минут не даёт серверу уснуть', () => {
  const { pass, last } = start()
  pass(4 * MINUTE)
  assert.equal(last().pings, 0)
  pass(MINUTE)
  assert.equal(last().pings, 1)
  pass(10 * MINUTE)
  assert.equal(last().pings, 3)
  assert.equal(Socket.all.length, 1)
})

test('скрытая вкладка молчит, а открытая снова проверяет связь', () => {
  const { pass, last } = start()
  look(false)
  pass(30 * MINUTE)
  assert.equal(last().pings, 0)
  look(true)
  assert.equal(last().pings, 1)
})

test('скрытая вкладка не будит заснувший сервер, пока её не откроют', () => {
  const { pass, last } = start()
  look(false)
  last().onclose({ code: 1001 })
  for (const f of listeners.online ?? []) f()
  pass(5 * MINUTE)
  assert.equal(Socket.all.length, 1)
  look(true)
  assert.equal(Socket.all.length, 2)
})

test('обычный обрыв скрытая вкладка чинит сама, видимая — и после 1001', () => {
  for (const [visible, code] of [[false, 1006], [true, 1001]] as const) {
    Socket.all = []
    const { pass, last } = start()
    look(visible)
    last().onclose({ code })
    pass(2000)
    assert.equal(Socket.all.length, 2)
  }
})
