// Браузер пишет WebM на ходу и длительность в файл не ставит: проигрыватель
// показывает пустую шкалу. Поле Duration дописываем сами.

const SEGMENT = 0x18538067, INFO = 0x1549a966, DURATION = 0x4489, SCALE = 0x2ad7b1

interface Element {
  id: number
  /** Где начинается поле размера и где содержимое. */
  sizeAt: number
  body: number
  /** null — размер не указан: элемент тянется до конца. */
  size: number | null
}

function read(bytes: Uint8Array, at: number): Element | null {
  const idLength = Math.clz32(bytes[at] ?? 0) - 23
  if (idLength > 4) return null
  let id = 0
  for (let i = 0; i < idLength; i++) id = id * 256 + bytes[at + i]!
  const sizeAt = at + idLength
  const length = Math.clz32(bytes[sizeAt] ?? 0) - 23
  if (length > 8) return null
  let size = bytes[sizeAt]! & (0xff >> length), unknown = size === 0xff >> length
  for (let i = 1; i < length; i++) {
    const b = bytes[sizeAt + i]!
    size = size * 256 + b
    unknown &&= b === 0xff
  }
  return { id, sizeAt, body: sizeAt + length, size: unknown ? null : size }
}

/** Добавляет длительность. Незнакомый файл возвращает как есть. */
export function withDuration(bytes: Uint8Array<ArrayBuffer>, ms: number): Uint8Array<ArrayBuffer> {
  const header = read(bytes, 0)
  const segment = header && read(bytes, header.body + (header.size ?? 0))
  // Если размер записан, сдвиг испортил бы его: такие файлы не трогаем.
  if (!segment || segment.id !== SEGMENT || segment.size !== null) return bytes
  let info = read(bytes, segment.body)
  while (info && info.id !== INFO && info.size !== null) info = read(bytes, info.body + info.size)
  if (!info || info.id !== INFO || info.size === null) return bytes
  const end = info.body + info.size
  let scale = 1e6
  for (let at = info.body; at < end;) {
    const e = read(bytes, at)
    if (!e || e.size === null || e.id === DURATION) return bytes
    if (e.id === SCALE) scale = bytes.subarray(e.body, e.body + e.size).reduce((n, b) => n * 256 + b, 0)
    at = e.body + e.size
  }
  const field = new DataView(new ArrayBuffer(11 + 8))
  const size = info.size + 11
  field.setUint32(0, 0x01000000) // размер Info в восьми байтах
  field.setUint32(4, size)
  field.setUint16(8, DURATION)
  field.setUint8(10, 0x88)
  field.setFloat64(11, (ms * 1e6) / scale)
  const out = new Uint8Array(bytes.length + 19 - (info.body - info.sizeAt))
  const extra = new Uint8Array(field.buffer)
  out.set(bytes.subarray(0, info.sizeAt))
  out.set(extra.subarray(0, 8), info.sizeAt)
  out.set(extra.subarray(8), info.sizeAt + 8)
  out.set(bytes.subarray(info.body), info.sizeAt + 19)
  return out
}
